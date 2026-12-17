import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import {
  OAuthConformanceTest,
  RENAMED_MCP_TASKS_CHECK_IDS,
  RETIRED_MCP_CHECK_IDS,
  RETIRED_MCP_READINESS_IDS,
  type RunConformanceOAuthConfig,
} from "@mcpjam/sdk";
import { Command } from "commander";
import {
  buildConformanceRunInput,
  buildOAuthConfig,
  normalizeConformanceRunSuites,
  registerConformanceRunCommand,
  serverTargetOptions,
  type CompositeConformanceOptions,
  type ConformanceRunInput,
} from "../src/commands/conformance-run.js";
import {
  buildConfig,
  registerProtocolCommands,
  type ProtocolConformanceOptions,
} from "../src/commands/conformance.js";
import {
  buildTasksConformanceConfig,
  registerTasksCommands,
  type TasksConformanceOptions,
} from "../src/commands/tasks.js";
import { CliError } from "../src/lib/output.js";
import { parseServerConfig } from "../src/lib/server-config.js";
import { main } from "../src/index.js";
import { runCli } from "./support/cli-run.js";

function parseConformanceRun(argv: string[]): Record<string, unknown> {
  const program = new Command();
  program.exitOverride();
  registerConformanceRunCommand(program);
  const conformance = program.commands.find((c) => c.name() === "conformance");
  assert.ok(conformance);
  const run = conformance.commands.find((c) => c.name() === "run");
  assert.ok(run);
  let captured: Record<string, unknown> | undefined;
  run.action((options) => {
    captured = options as Record<string, unknown>;
  });
  program.parse(["conformance", "run", ...argv], {
    from: "user",
  });
  assert.ok(captured);
  return captured;
}

test("conformance run defaults suites to protocol, apps, tasks", () => {
  assert.deepEqual(normalizeConformanceRunSuites(undefined), [
    "protocol",
    "apps",
    "tasks",
  ]);
  assert.deepEqual(normalizeConformanceRunSuites([]), [
    "protocol",
    "apps",
    "tasks",
  ]);
  const options = parseConformanceRun(["--url", "https://example.com/mcp"]);
  assert.deepEqual(options.suite, []);
});

test("conformance run accepts repeatable --suite", () => {
  const options = parseConformanceRun([
    "--url",
    "https://example.com/mcp",
    "--suite",
    "protocol",
    "--suite",
    "oauth",
  ]);
  assert.deepEqual(options.suite, ["protocol", "oauth"]);
  assert.deepEqual(normalizeConformanceRunSuites(["protocol", "oauth"]), [
    "protocol",
    "oauth",
  ]);
});

test("conformance run rejects an unknown suite", () => {
  assert.throws(
    () => normalizeConformanceRunSuites(["directory"]),
    (error) =>
      error instanceof CliError && error.message.includes("Unknown suite"),
  );
});

test("conformance run --suite oauth runs the OAuth negative checks", () => {
  const config = buildOAuthConfig(
    { url: "https://example.com/mcp" },
    {
      oauthStrategy: "client_credentials",
      registration: "preregistered",
      clientId: "client",
      clientSecret: "secret",
    },
  );

  assert.equal(config.oauthConformanceChecks, true);
  assert.equal(config.allowPrivateNetwork, true);
  const { registrationStrategy } = config;
  assert.ok(registrationStrategy !== "auto");
  // The SDK validates in the constructor: a config it rejects never reaches
  // a single check, and the run reports no OAuth result at all.
  assert.doesNotThrow(
    () => new OAuthConformanceTest({ ...config, registrationStrategy }),
  );
});

test("conformance run --suite oauth hands auto the client_credentials client", () => {
  const config = buildOAuthConfig(
    { url: "https://example.com/mcp" },
    {
      oauthStrategy: "client_credentials",
      clientId: "client",
      clientSecret: "secret",
    },
  );

  // The SDK's plan picks pre-registered credentials when they are here.
  assert.equal(config.registrationStrategy, "auto");
  assert.equal(config.auth?.mode, "client_credentials");
  assert.deepEqual(config.client?.preregistered, {
    clientId: "client",
    clientSecret: "secret",
  });
});

test("conformance run reserves client credentials for login with and without the OAuth suite", () => {
  const options = {
    url: "https://example.com/mcp",
    oauthStrategy: "client_credentials",
    clientId: "client",
    clientSecret: "secret",
  };

  for (const suites of [["oauth"], ["protocol"]] as const) {
    const target = serverTargetOptions(options, [...suites]);
    const server = parseServerConfig(target);
    assert.equal("clientSecret" in server, false);
    assert.equal("clientId" in server, false);
    assert.deepEqual(buildOAuthConfig(server, options).client?.preregistered, {
      clientId: "client",
      clientSecret: "secret",
    });
  }
  const refreshOptions = { ...options, refreshToken: "refresh" };
  assert.equal(
    serverTargetOptions(refreshOptions, ["protocol"]).clientId,
    "client",
  );
});

test("a single-suite command does not publish just because a key is exported", async () => {
  // These commands were local-only before conformance history existed, and an
  // exported MCPJAM_API_KEY is not a decision to publish a staging result into
  // a project's shared history. Only an explicit flag is.
  const { maybeUploadSingleSuite } = await import(
    "../src/lib/conformance-upload.js"
  );
  const originalKey = process.env.MCPJAM_API_KEY;
  const originalFetch = globalThis.fetch;
  let called = false;
  process.env.MCPJAM_API_KEY = "sk_test";
  globalThis.fetch = (async () => {
    called = true;
    return new Response("{}", { status: 200 });
  }) as typeof globalThis.fetch;
  try {
    await maybeUploadSingleSuite({
      suiteKind: "protocol",
      result: { passed: true, outcome: "passed", checks: [] },
      serverUrl: "https://mcp.example/mcp",
      command: new Command(),
    });
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.MCPJAM_API_KEY;
    else process.env.MCPJAM_API_KEY = originalKey;
  }
});

// `--reporter html` is invalid for `conformance run` regardless of what the
// suite would find — so it must be rejected before the suite runs, not
// after. A version of this check placed after `runConformance` would let an
// option the command ultimately refuses still issue real requests first.
test("conformance run rejects --reporter html before making any request", async () => {
  let requestCount = 0;
  const server: Server = createServer((_req, res) => {
    requestCount += 1;
    res.statusCode = 404;
    res.end("not used");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fixture server has no address");
  }

  const originalWrite = process.stderr.write.bind(process.stderr);
  let stderr = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;

  try {
    const result = await main(
      [
        "node",
        "mcpjam",
        "conformance",
        "run",
        "--url",
        `http://127.0.0.1:${address.port}/mcp`,
        "--reporter",
        "html",
      ],
      { telemetry: { env: { ...process.env, MCPJAM_TELEMETRY_DISABLED: "1" } } },
    );

    assert.equal(result.exitCode, 2);
    assert.match(stderr, /html\\?" reporter is not available/);
    assert.equal(requestCount, 0);
  } finally {
    process.stderr.write = originalWrite;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// CI is never a TTY, so the output format defaults to json there. The
// reporter must still win, and several suites must make one JUnit document.
test("conformance run --reporter junit-xml writes one JUnit document off a TTY", async () => {
  const server: Server = createServer((_req, res) => {
    res.statusCode = 404;
    res.end("not an MCP endpoint");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fixture server has no address");
  }
  const originalKey = process.env.MCPJAM_API_KEY;
  delete process.env.MCPJAM_API_KEY;

  try {
    const { exitCode, stdout, stderr } = await runCli([
      "conformance",
      "run",
      "--url",
      `http://127.0.0.1:${address.port}/mcp`,
      "--reporter",
      "junit-xml",
    ]);

    assert.equal(exitCode, 3);
    assert.ok(stdout.startsWith('<?xml version="1.0"'), stdout.slice(0, 80));
    assert.equal(stdout.split("<?xml").length - 1, 1);
    assert.equal(stdout.split("<testsuites ").length - 1, 1);
    assert.match(stdout, /<testsuites name="MCPJam Conformance" tests="3"/);
    assert.match(stderr, /Run incomplete/);
  } finally {
    // The command reports exit 3 through process.exitCode, which would
    // otherwise fail this whole file.
    process.exitCode = 0;
    if (originalKey !== undefined) process.env.MCPJAM_API_KEY = originalKey;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const TARGET = "https://example.com/mcp";

/** Parse `path` (e.g. `tasks conformance`) without running its action. */
function parseCommand(
  register: (program: Command) => void,
  path: string[],
  argv: string[],
): { options: Record<string, unknown>; command: Command } {
  const program = new Command();
  program.exitOverride();
  register(program);
  let leaf: Command | undefined = program;
  for (const name of path) {
    leaf = leaf?.commands.find((c) => c.name() === name);
  }
  assert.ok(leaf);
  let captured: { options: Record<string, unknown>; command: Command } | undefined;
  leaf.action((options: Record<string, unknown>, command: Command) => {
    captured = { options, command };
  });
  program.parse([...path, ...argv], { from: "user" });
  assert.ok(captured);
  return captured;
}

/** What `conformance run` hands `runConformance` for these flags. */
function runInput(argv: string[]): ConformanceRunInput {
  const { options, command } = parseCommand(
    registerConformanceRunCommand,
    ["conformance", "run"],
    ["--url", TARGET, ...argv],
  );
  const runOptions = options as CompositeConformanceOptions;
  const suites = normalizeConformanceRunSuites(runOptions.suite);
  return buildConformanceRunInput(
    parseServerConfig(serverTargetOptions(runOptions, suites)),
    suites,
    runOptions,
    command,
  );
}

function isUsageError(message: string) {
  return (error: unknown) =>
    error instanceof CliError &&
    error.exitCode === 2 &&
    error.message.includes(message);
}

test("conformance run sends each --check-id and --advice-id to the suite that owns it", () => {
  const input = runInput([
    ...["--suite", "protocol", "--suite", "apps"],
    ...["--suite", "tasks", "--suite", "oauth"],
    ...["--check-id", "ping", "--check-id", "ui-tool-metadata-valid"],
    ...["--check-id", "tasks-ttl-shape"],
    ...["--advice-id", "readiness-session-termination"],
    ...["--advice-id", "tasks-readiness-failed-status-message"],
    ...["--advice-id", "readiness-oauth-iss-advertised"],
  ]);

  assert.deepEqual(input.protocol?.checkIds, ["ping"]);
  assert.deepEqual(input.protocol?.readinessIds, [
    "readiness-session-termination",
  ]);
  assert.deepEqual(input.apps, { checkIds: ["ui-tool-metadata-valid"] });
  assert.deepEqual(input.tasks?.checkIds, ["tasks-ttl-shape"]);
  assert.deepEqual(input.tasks?.readinessIds, [
    "tasks-readiness-failed-status-message",
  ]);
  assert.deepEqual(input.oauthReadinessIds, ["readiness-oauth-iss-advertised"]);
});

test("conformance run runs every check of a suite no --check-id names", () => {
  const input = runInput(["--check-id", "ping"]);

  assert.deepEqual(input.protocol?.checkIds, ["ping"]);
  assert.equal(input.apps, undefined);
  assert.equal(input.tasks?.checkIds, undefined);
  assert.equal(input.tasks?.readinessIds, undefined);
});

test("conformance run routes a removed tasks id to the tasks suite, which drops it or refuses it alone", () => {
  const input = runInput([
    ...["--check-id", "tasks-declaration-hygiene"],
    ...["--check-id", "tasks-ttl-shape"],
  ]);
  assert.deepEqual(input.tasks?.checkIds, ["tasks-ttl-shape"]);

  assert.throws(
    () => runInput(["--check-id", "tasks-wire-resolvable"]),
    isUsageError("Tasks check tasks-wire-resolvable was removed"),
  );
});

test("conformance run sends retired and renamed ids to their suite", () => {
  const [retired] = Object.keys(RETIRED_MCP_CHECK_IDS);
  const [renamed] = Object.entries(RENAMED_MCP_TASKS_CHECK_IDS);
  assert.ok(retired && renamed);

  const input = runInput(["--check-id", retired, "--check-id", renamed[0]]);

  assert.deepEqual(input.protocol?.checkIds, [retired]);
  assert.deepEqual(input.tasks?.checkIds, [renamed[1]]);
});

test("conformance run sends a retired advice id to the protocol suite", () => {
  const [retired] = Object.keys(RETIRED_MCP_READINESS_IDS);
  assert.ok(retired);

  const input = runInput(["--advice-id", retired]);

  assert.deepEqual(input.protocol?.readinessIds, [retired]);
});

test("conformance run drops a removed id next to other protocol checks", () => {
  const input = runInput([
    ...["--suite", "protocol", "--suite", "apps"],
    ...["--check-id", "ping"],
    ...["--check-id", "server-accepts-multiple-post-streams"],
    ...["--check-id", "ui-tool-metadata-valid"],
  ]);

  // The SDK drops the removed id and runs ping; apps runs as asked.
  assert.deepEqual(input.protocol?.checkIds, [
    "ping",
    "server-accepts-multiple-post-streams",
  ]);
  assert.deepEqual(input.apps?.checkIds, ["ui-tool-metadata-valid"]);
});

test("conformance run refuses a protocol selection of removed ids only, before any suite runs", () => {
  // Without this the apps check would run while the protocol suite reported a
  // failure for a check that no longer exists.
  assert.throws(
    () =>
      runInput([
        ...["--suite", "protocol", "--suite", "apps"],
        ...["--check-id", "server-accepts-multiple-post-streams"],
        ...["--check-id", "ui-tool-metadata-valid"],
      ]),
    isUsageError(
      "Check server-accepts-multiple-post-streams was removed and nothing runs in its place.",
    ),
  );
});

test("conformance run rejects an unknown or blank id", () => {
  assert.throws(
    () => runInput(["--check-id", "not-a-check"]),
    isUsageError("Unknown check id: not-a-check"),
  );
  assert.throws(
    () => runInput(["--advice-id", "not-advice"]),
    isUsageError("Unknown advice id: not-advice. Valid advice ids:"),
  );
  assert.throws(
    () => runInput(["--advice-id", " "]),
    isUsageError("--advice-id needs an advice id."),
  );
});

test("conformance run rejects an id or flag for a suite it leaves out", () => {
  const cases: Array<[string[], string]> = [
    [
      ["--suite", "protocol", "--check-id", "tasks-ttl-shape"],
      "--check-id tasks-ttl-shape is for the tasks suite",
    ],
    [
      ["--advice-id", "readiness-oauth-iss-advertised"],
      "is for the oauth suite, which this run leaves out. Add it with --suite oauth.",
    ],
    [
      ["--suite", "apps", "--fixture-tool", "echo"],
      "--fixture-tool is for the protocol suite",
    ],
    [
      ["--suite", "apps", "--check-timeout", "5000"],
      "--check-timeout is for the protocol suite",
    ],
    [
      ["--suite", "protocol", "--tool-name", "slow_job", "--poll-timeout", "1000"],
      "--tool-name, --poll-timeout are for the tasks suite",
    ],
  ];
  for (const [argv, message] of cases) {
    assert.throws(() => runInput(argv), isUsageError(message), argv.join(" "));
  }

  // A default is not a typed flag: --poll-timeout, --fixture-tool and
  // --step-timeout have one.
  assert.doesNotThrow(() => runInput(["--suite", "apps"]));
});

test("login settings also work when only MCP suites are selected", () => {
  assert.doesNotThrow(() =>
    runInput(["--suite", "protocol", "--registration", "dcr", "--print-url"]),
  );
  assert.doesNotThrow(() =>
    runInput([
      "--oauth-strategy",
      "client_credentials",
      "--client-id",
      "client",
      "--client-secret",
      "secret",
    ]),
  );
});

/** What `conformance run --suite oauth` hands the OAuth suite for these flags. */
function oauthConfig(argv: string[]): RunConformanceOAuthConfig {
  const { options } = parseCommand(
    registerConformanceRunCommand,
    ["conformance", "run"],
    ["--url", TARGET, "--suite", "oauth", ...argv],
  );
  return buildOAuthConfig(
    { url: TARGET },
    options as CompositeConformanceOptions,
  );
}

test("conformance run --suite oauth signs in through the browser and auto-registers by default", () => {
  const config = oauthConfig([]);

  assert.equal(config.auth?.mode, "interactive");
  assert.equal(config.registrationStrategy, "auto");
  assert.equal(config.protocolVersion, "2025-11-25");
  assert.equal(config.stepTimeout, 30_000);
});

test("conformance run --suite oauth takes the OAuth command's flow flags", () => {
  const config = oauthConfig([
    ...["--registration", "cimd", "--print-url"],
    ...["--scopes", "openid email", "--step-timeout", "300000"],
    ...["--redirect-url", "http://127.0.0.1:6274/callback"],
  ]);

  assert.equal(config.registrationStrategy, "cimd");
  assert.equal(typeof (config.auth as { openUrl?: unknown }).openUrl, "function");
  assert.equal(config.scopes, "openid email");
  assert.equal(config.stepTimeout, 300_000);
  assert.equal(config.redirectUrl, "http://127.0.0.1:6274/callback");
});

test("conformance run --suite oauth checks a sign-up method against a pinned version", () => {
  assert.throws(
    () => oauthConfig(["--protocol-version", "2025-06-18", "--registration", "cimd"]),
    isUsageError("CIMD registration is not supported for protocol version 2025-06-18."),
  );
});

test("conformance run --suite oauth rejects an unknown strategy or registration", () => {
  assert.throws(
    () => oauthConfig(["--oauth-strategy", "browser"]),
    isUsageError('Unknown --oauth-strategy "browser".'),
  );
  assert.throws(
    () => oauthConfig(["--registration", "magic"]),
    isUsageError('Unknown --registration "magic".'),
  );
  assert.throws(
    () => oauthConfig(["--oauth-strategy", "headless", "--print-url"]),
    isUsageError("--print-url only applies to --oauth-strategy interactive."),
  );
});

test("conformance run --suite oauth leaves a --refresh-token login's client to that login", () => {
  const config = oauthConfig([
    ...["--refresh-token", "refresh", "--client-id", "login-client"],
  ]);

  assert.equal(config.registrationStrategy, "auto");
  assert.equal(config.client?.preregistered, undefined);
});

test("conformance run gives the protocol suite the same tools as protocol conformance", () => {
  const flags = [
    ...["--check-timeout", "5000", "--fixture-tool", "echo"],
    ...["--log-probe-tool", "write_log"],
    ...["--log-filter-tool", "filter_log", "--log-filter-level", "error"],
    ...["--input-required-tool", "ask_name"],
    ...["--input-required-args", '{"field":"name"}'],
  ];
  const { options } = parseCommand(
    registerProtocolCommands,
    ["protocol", "conformance"],
    ["--url", TARGET, ...flags],
  );
  const expected: Record<string, unknown> = {
    ...buildConfig(options as unknown as ProtocolConformanceOptions),
  };
  delete expected.serverUrl;
  delete expected.accessToken;
  delete expected.customHeaders;

  assert.deepEqual(runInput(flags).protocol, expected);
});

test("conformance run gives the tasks suite the same tools as tasks conformance", () => {
  const flags = [
    ...["--tool-name", "slow_job", "--tool-args", '{"seconds":1}'],
    "--check-overrides",
    '{"tasks-cancel-ack-shape":{"toolName":"cancel_me","toolArguments":{"seconds":5}}}',
    "--input-responses",
    '{"name":{"result":{"action":"accept","content":{"name":"Ada"}}}}',
    ...["--poll-timeout", "1000"],
  ];
  const { options } = parseCommand(
    registerTasksCommands,
    ["tasks", "conformance"],
    ["--url", TARGET, ...flags],
  );

  assert.deepEqual(
    runInput(flags).tasks,
    buildTasksConformanceConfig(options as TasksConformanceOptions, { url: TARGET }),
  );
});

test("the Tasks suite takes credentials from the run after login", () => {
  const input = runInput(["--access-token", "original"]);
  assert.ok(input.tasks);
  assert.equal("accessToken" in input.tasks, false);
});

test("conformance run pins --protocol-version for the whole run", () => {
  const input = runInput(["--protocol-version", "2026-07-28"]);

  assert.equal(input.protocolVersion, "2026-07-28");
  // `runConformance` applies the run's pin to every suite itself.
  assert.equal(input.protocol?.protocolVersion, undefined);
  assert.equal(
    (input.tasks as Record<string, unknown> | undefined)?.mcpProtocolVersion,
    undefined,
  );
  assert.throws(
    () => runInput(["--protocol-version", "1999-01-01"]),
    isUsageError("Unknown protocol version: 1999-01-01"),
  );
});

test("conformance run without the new flags sends what it sent before", () => {
  const input = runInput([]);

  assert.equal(input.protocolVersion, undefined);
  // Nothing for the protocol suite, so it keeps the SDK's check timeout.
  assert.deepEqual(input.protocol, {});
  assert.equal(input.apps, undefined);
  assert.equal(input.oauthReadinessIds, undefined);
  assert.deepEqual(input.tasks, {
    url: TARGET,
    pollTimeoutMs: 30_000,
  });
});
