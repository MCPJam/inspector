import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const rootDir = process.cwd();
const expectedMcpV2PackageVersions = {
  "@modelcontextprotocol/client": "2.3.1",
  "@modelcontextprotocol/node": "2.1.2",
  "@modelcontextprotocol/server": "2.3.1",
};
const exactVersionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const packageSpecs = {
  evaluators: {
    workspace: "@mcpjam/evaluators",
    dir: "evaluators",
    publish: boolEnv("PUBLISH_EVALUATORS"),
  },
  sdk: {
    workspace: "@mcpjam/sdk",
    dir: "sdk",
    publish: boolEnv("PUBLISH_SDK"),
  },
  cli: {
    workspace: "@mcpjam/cli",
    dir: "cli",
    publish: boolEnv("PUBLISH_CLI"),
  },
  inspector: {
    workspace: "@mcpjam/inspector",
    dir: "mcpjam-inspector",
    publish: boolEnv("PUBLISH_INSPECTOR"),
  },
};

if (!packageSpecs.sdk.publish && packageSpecs.inspector.publish) {
  packageSpecs.sdk.publish = true;
}

if (packageSpecs.sdk.publish) packageSpecs.evaluators.publish = true;

const packagesToPack = Object.values(packageSpecs).filter((pkg) => pkg.publish);

if (packagesToPack.length === 0) {
  console.log("No npm packages selected for smoke testing.");
  process.exit(0);
}

const expectedRuntimeMcpV2Versions = readExpectedMcpV2Versions(packagesToPack);
const tmpRoot = mkdtempSync(path.join(tmpdir(), "mcpjam-pack-smoke-"));

try {
  const packDir = path.join(tmpRoot, "packs");
  mkdirSync(packDir, { recursive: true });

  // Install the CLI alone. Sibling packages could mask a missing dependency.
  if (packageSpecs.cli.publish) {
    const cliDir = path.join(tmpRoot, "standalone");
    mkdirSync(cliDir);
    const archive = packWorkspace(packageSpecs.cli, packDir);
    run("npm", ["init", "-y"], { cwd: cliDir });
    run("npm", [
      "install", "--offline", "--cache", path.join(tmpRoot, "cache"),
      "--ignore-scripts", "--no-audit", "--no-fund", archive,
    ], { cwd: cliDir });
    run("node", ["node_modules/@mcpjam/cli/dist/index.js", "--help"], {
      cwd: cliDir,
      env: { ...process.env, MCPJAM_TELEMETRY_DISABLED: "1" },
    });
    await smokeLocalTest(cliDir, tmpRoot);
  }
  const tarballs = packagesToPack
    .filter((pkg) => pkg !== packageSpecs.cli)
    .map((pkg) => packWorkspace(pkg, packDir));
  if (tarballs.length) smokePackages(tarballs);
  if (packageSpecs.inspector.publish) {
    const installDir = path.join(tmpRoot, "install");
    await assertPackedServerBytes(installDir);
    await smokeInspectorStartup(installDir);
    await smokeAskMcpjam(installDir);
  }
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}

function smokePackages(tarballs) {
  const installDir = path.join(tmpRoot, "install");

  mkdirSync(installDir, { recursive: true });
  run("npm", ["init", "-y"], { cwd: installDir });
  run("npm", ["install", "--legacy-peer-deps", ...tarballs], {
    cwd: installDir,
  });

  assertInstalledPackageVersions(installDir, expectedRuntimeMcpV2Versions);
  if (packageSpecs.evaluators.publish)
    run(
      "node",
      [
        "--input-type=module",
        "-e",
        "import {assertion} from '@mcpjam/evaluators'; if(assertion({type:'responseContains',needle:'ok'}).kind!=='assertion') throw new Error('evaluator import failed');",
      ],
      { cwd: installDir },
    );
}

/**
 * An account-free `mcpjam test` against the INSTALLED package: local config
 * discovery, the production model factory (through a loopback provider stub
 * reached via ANTHROPIC_BASE_URL), a real stdio MCP server, a single-case
 * rerun, and cleanup of the server process. Shared with the CLI's built-dist
 * test so the two cannot drift.
 */
async function smokeLocalTest(installDir, tmpRoot) {
  const { runLocalTestSmoke } = await import(
    path.join(rootDir, "cli", "tests", "support", "local-test-smoke.mjs")
  );
  // The separate target process needs the MCP SDK. Keep it out of the CLI install.
  const fixturePath = path.join(rootDir, "cli", "tests", "fixtures", "policy-target-server.mjs");
  const workDir = path.join(tmpRoot, "local-test");
  mkdirSync(workDir, { recursive: true });
  await runLocalTestSmoke({
    cliEntry: path.join(installDir, "node_modules", "@mcpjam", "cli", "dist", "index.js"),
    fixturePath,
    workDir,
  });
  console.log("mcpjam test local smoke passed against the installed package.");
}

/**
 * One signed-in Ask MCPJam turn through the INSTALLED Inspector with no
 * service token. Shared with Build and Test's run against the built checkout
 * so the two cannot drift.
 */
async function smokeAskMcpjam(installDir) {
  const { runAskMcpjamSmoke } = await import(
    path.join(rootDir, ".github", "scripts", "ask-mcpjam-smoke.mjs")
  );
  await runAskMcpjamSmoke({
    inspectorBin: path.join(
      installDir,
      "node_modules",
      "@mcpjam",
      "inspector",
      "bin",
      "start.js",
    ),
    cwd: installDir,
  });
}

function boolEnv(name) {
  return process.env[name] === "true";
}

function readExpectedMcpV2Versions(packages) {
  const runtimeVersions = new Map();

  for (const pkg of packages) {
    const packageJson = JSON.parse(
      readFileSync(path.join(rootDir, pkg.dir, "package.json"), "utf8"),
    );

    for (const [packageName, expectedMcpV2PackageVersion] of Object.entries(
      expectedMcpV2PackageVersions,
    )) {
      for (const [section, runtime] of [
        ["dependencies", true],
        ["peerDependencies", false],
        ["devDependencies", false],
      ]) {
        const spec = packageJson[section]?.[packageName];

        if (!spec) {
          continue;
        }

        if (
          !exactVersionPattern.test(spec) ||
          spec !== expectedMcpV2PackageVersion
        ) {
          throw new Error(
            `${pkg.workspace} must pin ${packageName} to ${expectedMcpV2PackageVersion}, got ${JSON.stringify(
              spec,
            )}.`,
          );
        }

        if (runtime) {
          runtimeVersions.set(packageName, spec);
        }
      }
    }
  }

  return runtimeVersions;
}

function packWorkspace(pkg, packDir) {
  const output = capture("npm", [
    "pack",
    "--json",
    "--pack-destination",
    packDir,
    "-w",
    pkg.workspace,
  ]);
  const [packed] = JSON.parse(output);
  if (pkg === packageSpecs.cli && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `cli_integrity=${packed.integrity}\n`);
  }
  const filename = packed.filename;
  const tarball = path.isAbsolute(filename)
    ? filename
    : path.join(packDir, filename);

  console.log(`Packed ${pkg.workspace}: ${tarball}`);
  return tarball;
}

function assertInstalledPackageVersions(installDir, expectedVersions) {
  for (const [packageName, expectedVersion] of expectedVersions) {
    assertInstalledPackageVersion(installDir, packageName, expectedVersion);
  }
}

function assertInstalledPackageVersion(
  installDir,
  packageName,
  expectedVersion,
) {
  const result = spawnSync("npm", ["ls", packageName, "--all", "--json"], {
    cwd: installDir,
    encoding: "utf8",
  });

  if (result.error) {
    throw new Error(
      `npm ls ${packageName} failed to start: ${result.error.message}`,
    );
  }

  if (result.status !== 0) {
    throw new Error(
      `npm ls ${packageName} failed with exit code ${result.status}:\n${
        result.stderr || result.stdout || "<no output>"
      }`,
    );
  }

  let tree;
  try {
    tree = JSON.parse(result.stdout || "{}");
  } catch (error) {
    throw new Error(
      `npm ls ${packageName} did not return valid JSON: ${error.message}`,
    );
  }

  const versions = collectDependencyVersions(tree, packageName);

  if (versions.length === 0) {
    throw new Error(
      `${packageName} was not installed in packed smoke project.`,
    );
  }

  const unexpectedVersions = [...new Set(versions)].filter(
    (version) => version !== expectedVersion,
  );

  if (unexpectedVersions.length > 0) {
    throw new Error(
      `${packageName} resolved to ${unexpectedVersions.join(
        ", ",
      )}; expected ${expectedVersion}.`,
    );
  }

  console.log(`${packageName} resolved to ${expectedVersion}.`);
}

function collectDependencyVersions(node, packageName, versions = []) {
  if (!node?.dependencies) {
    return versions;
  }

  const match = node.dependencies[packageName];
  if (match?.version) {
    versions.push(match.version);
  }

  for (const dependency of Object.values(node.dependencies)) {
    collectDependencyVersions(dependency, packageName, versions);
  }

  return versions;
}

/** The tarball holds the server bytes whose maps `build:server` verified, and no maps. */
async function assertPackedServerBytes(installDir) {
  const { verifyServerSourcemaps } = await import(
    path.join(rootDir, "mcpjam-inspector", "scripts", "server-sourcemaps.mjs")
  );
  const built = path.join(rootDir, "mcpjam-inspector", "dist", "server");
  const packed = path.join(installDir, "node_modules", "@mcpjam", "inspector", "dist", "server");
  for (const { file, debugId } of verifyServerSourcemaps(built)) {
    if (!readFileSync(path.join(packed, file)).equals(readFileSync(path.join(built, file))))
      throw new Error(`packed dist/server/${file} is not the verified build`);
    if (existsSync(path.join(packed, `${file}.map`))) throw new Error(`the tarball ships ${file}.map`);
    console.log(`Packed dist/server/${file} carries debug ID ${debugId}, verified against its map.`);
  }
}

async function smokeInspectorStartup(installDir) {
  const { freePort } = await import(path.join(rootDir, ".github", "scripts", "ask-mcpjam-smoke.mjs"));
  const port = await freePort();
  const inspectorBin = path.join(
    installDir,
    "node_modules",
    "@mcpjam",
    "inspector",
    "bin",
    "start.js",
  );
  const child = spawn(process.execPath, [inspectorBin, "--port", port], {
    cwd: installDir,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      MCPJAM_INSPECTOR_DISABLE_ORPHAN_CHECK: "1",
      MCPJAM_INSPECTOR_SUPPRESS_AUTO_OPEN: "1",
      NO_COLOR: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });

  const earlyExit = await waitForEarlyExit(child, 8000);
  if (earlyExit) {
    throw new Error(
      `Inspector smoke exited early with code ${earlyExit.code}:\n${output}`,
    );
  }

  await terminateChildProcess(child, 5000);
  console.log("Inspector startup smoke stayed alive long enough to pass.");
}

function waitForEarlyExit(child, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, ms);
    const onExit = (code, signal) => {
      cleanup();
      resolve({ code, signal });
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.off("exit", onExit);
    };
    child.once("exit", onExit);
  });
}

function waitForExit(child, ms) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }

    const timer = setTimeout(() => {
      cleanup();
      resolve(false);
    }, ms);
    const onExit = () => {
      cleanup();
      resolve(true);
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.off("exit", onExit);
    };
    child.once("exit", onExit);
  });
}

async function terminateChildProcess(child, gracefulMs) {
  sendSignal(child, "SIGTERM");

  if (!(await waitForExit(child, gracefulMs))) {
    sendSignal(child, "SIGKILL");
    await waitForExit(child, 2000);
  }

  child.stdout?.destroy();
  child.stderr?.destroy();
  child.stdin?.destroy();
}

function sendSignal(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch (error) {
    if (error?.code !== "ESRCH") {
      throw error;
    }
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    env: process.env,
    stdio: "inherit",
    ...options,
  });

  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}.`,
    );
  }
}

function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    env: process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });

  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}.`,
    );
  }

  return result.stdout;
}
