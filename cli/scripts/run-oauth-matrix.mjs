#!/usr/bin/env node

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

export const ALL_PROTOCOL_VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
];

export const ALL_REGISTRATION_STRATEGIES = [
  "dcr",
  "preregistered",
  "cimd",
];

const DEFAULT_REGISTRATION_STRATEGIES = ["dcr"];
const VALID_OUTPUT_FORMATS = new Set(["human", "json", "junit-xml"]);
const VALID_PROTOCOL_VERSIONS = new Set(ALL_PROTOCOL_VERSIONS);
const VALID_REGISTRATION_STRATEGIES = new Set(ALL_REGISTRATION_STRATEGIES);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CLI_ENTRYPOINT = path.resolve(__dirname, "../dist/index.js");

function fail(message) {
  throw new Error(message);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertArrayOfStrings(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    fail(`${label} must be a non-empty array of strings.`);
  }

  for (const entry of value) {
    if (typeof entry !== "string" || !entry.trim()) {
      fail(`${label} must only contain non-empty strings.`);
    }
  }
}

function assertUrl(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    fail(`${label} must be a non-empty URL string.`);
  }

  try {
    new URL(value);
  } catch {
    fail(`${label} is not a valid URL: ${value}`);
  }
}

function parseArgs(argv) {
  const parsed = {
    configPath: undefined,
    cliPath: DEFAULT_CLI_ENTRYPOINT,
    format: undefined,
    keepConfigs: false,
    dryRun: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (token === "--config") {
      parsed.configPath = argv[++index];
      continue;
    }

    if (token === "--cli") {
      parsed.cliPath = argv[++index];
      continue;
    }

    if (token === "--format") {
      parsed.format = argv[++index];
      continue;
    }

    if (token === "--keep-configs") {
      parsed.keepConfigs = true;
      continue;
    }

    if (token === "--dry-run") {
      parsed.dryRun = true;
      continue;
    }

    if (token === "--help" || token === "-h") {
      parsed.help = true;
      continue;
    }

    fail(`Unknown argument: ${token}`);
  }

  return parsed;
}

export function printHelp() {
  process.stdout.write(`Run OAuth conformance across many servers and flow combinations.

Usage:
  node cli/scripts/run-oauth-matrix.mjs --config ./servers.json

Options:
  --config <path>       Path to the matrix config JSON file.
  --cli <path>          CLI entrypoint to invoke. Default: cli/dist/index.js
  --format <format>     Output format passed to conformance-suite.
  --keep-configs        Keep generated per-server suite config files.
  --dry-run             Print the expanded flow matrix without running the CLI.
  --help                Show this help.
`);
}

function assertOutputFormat(value, label) {
  if (typeof value !== "string" || !VALID_OUTPUT_FORMATS.has(value)) {
    fail(
      `${label} must be one of: ${Array.from(VALID_OUTPUT_FORMATS).join(", ")}.`,
    );
  }
}

function parseHeaderEntry(entry, label) {
  if (typeof entry !== "string" || !entry.trim()) {
    fail(`${label} must only contain non-empty header strings.`);
  }

  const separator = entry.indexOf(":");
  if (separator <= 0) {
    fail(`${label} entry "${entry}" must use "Key: Value" format.`);
  }

  return [
    entry.slice(0, separator).trim(),
    entry.slice(separator + 1).trim(),
  ];
}

function normalizeHeaders(value, label) {
  if (value === undefined) {
    return undefined;
  }

  if (Array.isArray(value)) {
    return Object.fromEntries(value.map((entry) => parseHeaderEntry(entry, label)));
  }

  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, headerValue]) => {
        if (typeof headerValue !== "string") {
          fail(`${label}.${key} must be a string.`);
        }
        return [key, headerValue];
      }),
    );
  }

  fail(`${label} must be either an object map or an array of "Key: Value" strings.`);
}

export function normalizeMatrixConfig(parsed) {
  if (Array.isArray(parsed)) {
    return {
      defaults: {
        authMode: "interactive",
        protocolVersions: ALL_PROTOCOL_VERSIONS,
        registrationStrategies: DEFAULT_REGISTRATION_STRATEGIES,
      },
      format: "human",
      servers: parsed,
    };
  }

  if (!isObject(parsed)) {
    fail("Matrix config must be a JSON array or object.");
  }

  const defaults = isObject(parsed.defaults) ? parsed.defaults : {};
  const servers = parsed.servers;

  if (!Array.isArray(servers) || servers.length === 0) {
    fail('Matrix config object must contain a non-empty "servers" array.');
  }

  const format =
    typeof parsed.format === "string"
      ? parsed.format
      : typeof defaults.format === "string"
        ? defaults.format
        : "human";
  assertOutputFormat(format, "format");

  return {
    defaults: {
      authMode:
        typeof defaults.authMode === "string"
          ? defaults.authMode
          : "interactive",
      protocolVersions: defaults.protocolVersions ?? ALL_PROTOCOL_VERSIONS,
      registrationStrategies:
        defaults.registrationStrategies ?? DEFAULT_REGISTRATION_STRATEGIES,
      stepTimeout: defaults.stepTimeout,
      scopes: defaults.scopes,
      verifyTools: defaults.verifyTools,
      verifyCallTool: defaults.verifyCallTool,
      redirectUrl: defaults.redirectUrl,
      headers: normalizeHeaders(defaults.headers, "defaults.headers"),
    },
    format,
    servers,
  };
}

export function loadMatrixConfig(configPath) {
  const raw = readFileSync(configPath, "utf8");
  return normalizeMatrixConfig(JSON.parse(raw));
}

function validateProtocolVersions(protocolVersions, label) {
  assertArrayOfStrings(protocolVersions, label);
  for (const version of protocolVersions) {
    if (!VALID_PROTOCOL_VERSIONS.has(version)) {
      fail(`${label} contains unsupported protocol version "${version}".`);
    }
  }
}

function validateRegistrationStrategies(registrationStrategies, label) {
  assertArrayOfStrings(registrationStrategies, label);
  for (const strategy of registrationStrategies) {
    if (!VALID_REGISTRATION_STRATEGIES.has(strategy)) {
      fail(`${label} contains unsupported registration strategy "${strategy}".`);
    }
  }
}

function buildVerification(server, defaults) {
  const verifyTools = server.verifyTools ?? defaults.verifyTools;
  const verifyCallTool = server.verifyCallTool ?? defaults.verifyCallTool;

  if (!verifyTools && !verifyCallTool) {
    return undefined;
  }

  return {
    listTools: verifyTools ?? Boolean(verifyCallTool),
    ...(verifyCallTool ? { callTool: { name: verifyCallTool } } : {}),
  };
}

function buildClient(server, strategy) {
  if (strategy !== "preregistered") {
    return undefined;
  }

  if (typeof server.clientId !== "string" || !server.clientId.trim()) {
    fail(
      `Server "${server.label ?? server.url}" includes preregistered flows but is missing clientId.`,
    );
  }

  return {
    preregistered: {
      clientId: server.clientId.trim(),
      ...(typeof server.clientSecret === "string" && server.clientSecret
        ? { clientSecret: server.clientSecret }
        : {}),
    },
  };
}

function buildAuth(server, defaults, strategy) {
  const authMode = server.authMode ?? defaults.authMode ?? "interactive";

  if (authMode !== "interactive") {
    fail(
      `Matrix runner currently supports interactive auth only. "${server.label ?? server.url}" requested "${authMode}".`,
    );
  }

  if (strategy === "preregistered") {
    return {
      mode: "interactive",
    };
  }

  return {
    mode: "interactive",
  };
}

function buildCustomHeaders(server, defaults) {
  const defaultHeaders = defaults.headers ?? {};
  const serverHeaders = normalizeHeaders(
    server.headers,
    `headers for ${server.label ?? server.url}`,
  );
  const hasDefaultHeaders = Object.keys(defaultHeaders).length > 0;
  const hasServerHeaders =
    serverHeaders !== undefined && Object.keys(serverHeaders).length > 0;

  if (!hasDefaultHeaders && !hasServerHeaders) {
    return undefined;
  }

  return {
    ...defaultHeaders,
    ...serverHeaders,
  };
}

export function buildSuiteConfigForServer(server, defaults = {}) {
  if (!isObject(server)) {
    fail("Each server entry must be an object.");
  }

  assertUrl(server.url, "server.url");

  const protocolVersions =
    server.protocolVersions ?? defaults.protocolVersions ?? ALL_PROTOCOL_VERSIONS;
  const registrationStrategies =
    server.registrationStrategies ??
    defaults.registrationStrategies ??
    DEFAULT_REGISTRATION_STRATEGIES;

  validateProtocolVersions(protocolVersions, `protocolVersions for ${server.url}`);
  validateRegistrationStrategies(
    registrationStrategies,
    `registrationStrategies for ${server.url}`,
  );

  if (server.redirectUrl ?? defaults.redirectUrl) {
    assertUrl(
      server.redirectUrl ?? defaults.redirectUrl,
      `redirectUrl for ${server.url}`,
    );
  }

  const flows = [];

  for (const protocolVersion of protocolVersions) {
    for (const registrationStrategy of registrationStrategies) {
      if (
        registrationStrategy === "cimd" &&
        protocolVersion !== "2025-11-25"
      ) {
        continue;
      }

      const client = buildClient(server, registrationStrategy);

      flows.push({
        label: `${protocolVersion}/${registrationStrategy}/interactive`,
        protocolVersion,
        registrationStrategy,
        auth: buildAuth(server, defaults, registrationStrategy),
        ...(client ? { client } : {}),
      });
    }
  }

  if (flows.length === 0) {
    fail(`Server "${server.label ?? server.url}" produced no valid flows.`);
  }

  const verification = buildVerification(server, defaults);
  const customHeaders = buildCustomHeaders(server, defaults);

  return {
    name: `${server.label ?? server.url} OAuth Conformance Matrix`,
    serverUrl: server.url,
    defaults: {
      ...(typeof defaults.stepTimeout === "number"
        ? { stepTimeout: defaults.stepTimeout }
        : {}),
      ...(typeof server.stepTimeout === "number"
        ? { stepTimeout: server.stepTimeout }
        : {}),
      ...(typeof defaults.scopes === "string" && defaults.scopes
        ? { scopes: defaults.scopes }
        : {}),
      ...(typeof server.scopes === "string" && server.scopes
        ? { scopes: server.scopes }
        : {}),
      ...(verification ? { verification } : {}),
      ...(server.redirectUrl ?? defaults.redirectUrl
        ? { redirectUrl: server.redirectUrl ?? defaults.redirectUrl }
        : {}),
      ...(customHeaders
        ? {
            customHeaders,
          }
        : {}),
    },
    flows,
  };
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
    });

    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

export async function runMatrix({
  configPath,
  cliPath = DEFAULT_CLI_ENTRYPOINT,
  format,
  keepConfigs = false,
  dryRun = false,
}) {
  if (!configPath) {
    fail("Missing required --config <path>.");
  }

  const resolvedConfigPath = path.resolve(configPath);
  const { defaults, format: configFormat, servers } = loadMatrixConfig(resolvedConfigPath);
  const resolvedCliPath = path.resolve(cliPath);
  const resolvedFormat = format ?? configFormat ?? "human";
  assertOutputFormat(resolvedFormat, "--format");
  const tempDir = mkdtempSync(path.join(tmpdir(), "oauth-matrix-"));

  let overallExitCode = 0;
  let passedSuites = 0;
  let failedSuites = 0;

  try {
    if (!dryRun && !existsSync(resolvedCliPath)) {
      fail(
        `CLI entrypoint not found at ${resolvedCliPath}. Build the CLI first with "cd cli && npm run build" or pass --cli <path>.`,
      );
    }

    for (const server of servers) {
      const suiteConfig = buildSuiteConfigForServer(server, defaults);
      const safeLabel = (server.label ?? new URL(server.url).host)
        .replace(/[^a-z0-9.-]+/gi, "-")
        .replace(/^-+|-+$/g, "")
        .toLowerCase();
      const suiteConfigPath = path.join(tempDir, `${safeLabel}.suite.json`);

      writeFileSync(
        suiteConfigPath,
        `${JSON.stringify(suiteConfig, null, 2)}\n`,
        "utf8",
      );

      process.stdout.write(
        `\n=== ${suiteConfig.name} (${suiteConfig.flows.length} flows) ===\n`,
      );

      if (dryRun) {
        process.stdout.write(
          `${suiteConfig.flows.map((flow) => flow.label).join("\n")}\n`,
        );
        continue;
      }

      const exitCode = await runCommand(process.execPath, [
        resolvedCliPath,
        "oauth",
        "conformance-suite",
        "--config",
        suiteConfigPath,
        "--format",
        resolvedFormat,
      ]);

      if (exitCode !== 0) {
        overallExitCode = exitCode;
        failedSuites += 1;
      } else {
        passedSuites += 1;
      }
    }
  } finally {
    if (!keepConfigs) {
      rmSync(tempDir, { recursive: true, force: true });
    } else {
      process.stdout.write(`\nGenerated suite configs kept in ${tempDir}\n`);
    }
  }

  if (!dryRun) {
    process.stdout.write(
      `\nMatrix complete: ${passedSuites} suite${passedSuites === 1 ? "" : "s"} passed, ${failedSuites} suite${failedSuites === 1 ? "" : "s"} failed.\n`,
    );
  }

  return overallExitCode;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    return;
  }

  const exitCode = await runMatrix(args);
  process.exitCode = exitCode;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
