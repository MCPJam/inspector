// Only the manual, hosted workflow launches a stock binary. Startup can
// register a protocol handler and poll for updates on the disposable runner.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  stageReader,
  directorySize,
  rendererAtFailure,
  macStartupHints,
  networkHelperAtFailure,
  RendererSubscriptionTimeout,
  shouldInspectBlankStartup,
} from "./released-desktop-stages.mjs";

import { prepareKeychain } from "./released-desktop-keychain.mjs";
import { openDesktopPipe } from "./released-desktop-pipe.mjs";
import { exerciseTools } from "./released-desktop-tools.mjs";

const repo = "MCPJam/inspector";

export function assertHostedRunner(env) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch"
  )
    throw new Error(
      "Stock desktop startup requires the disposable hosted workflow",
    );
}

export function publishedAsset(release, version, platform) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(release.tag_name, "v" + version);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  const name = {
    darwin: "MCPJam.Inspector-stapled.zip",
    win32: "mcpjam-inspector-" + version + "-full.nupkg",
  }[platform];
  assert.ok(name, "Unsupported desktop platform");
  const matches = release.assets.filter((asset) => asset.name === name);
  assert.equal(matches.length, 1, "Expected exactly one published package");
  assert.match(matches[0].digest, /^sha256:[a-f0-9]{64}$/);
  return matches[0];
}

export function verifyDigest(bytes, digest) {
  const actual = "sha256:" + createHash("sha256").update(bytes).digest("hex");
  assert.equal(actual, digest, "Release digest mismatch");
}

export function extractVerified(archive, digest, platform, directory) {
  verifyDigest(readFileSync(archive), digest);
  const mac = platform === "darwin";
  if (mac) execFileSync("ditto", ["-x", "-k", archive, directory]);
  else execFileSync("tar", ["-xf", archive, "-C", directory]);
  const bundle = join(directory, "MCPJam Inspector.app");
  if (mac) execFileSync("codesign", ["--verify", "--deep", "--strict", bundle]);
  const root = mac ? join(bundle, "Contents") : join(directory, "lib", "net45");
  const resources = join(root, mac ? "Resources" : "resources");
  const binary = mac
    ? join(root, "MacOS", "mcpjam-inspector")
    : join(root, "mcpjam-inspector.exe");
  for (const file of [
    binary,
    join(resources, "app.asar"),
    join(resources, "client", "index.html"),
  ]) {
    const stat = statSync(file);
    assert.ok(
      stat.isFile() && stat.size > 0,
      "Missing packaged desktop component",
    );
  }
  return binary;
}

// Neither GitHub credentials nor version overrides belong in the application.
export function desktopEnvironment(env, home, port) {
  const inherited = Object.entries(env).filter(([name]) =>
    /^(path|systemroot|windir|comspec|pathext|lang|systemdrive)$/i.test(name),
  );
  return {
    ...Object.fromEntries(inherited),
    HOME: home,
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    LOCALAPPDATA: home,
    APPDATA: home,
    DO_NOT_TRACK: "1",
    SERVER_PORT: String(port),
    MCPJAM_SERVER_PORT_PINNED: "1",
  };
}

export function checkReadiness(body, version) {
  assert.equal(body.status, "ok", "Embedded server not healthy");
  assert.equal(body.version, version, "Unexpected embedded server version");
  // App.tsx installs the command bus subscriber. The server can answer
  // health while the window is blank or the guest is stuck starting up.
  return body.hasActiveClient === true;
}

export function startupObserver(version) {
  let healthyAt;
  let connectedAt;
  let samples = 0;
  return (body, elapsed) => {
    healthyAt ??= elapsed;
    if (!checkReadiness(body, version)) {
      connectedAt = undefined;
      samples = 0;
      return;
    }
    samples++;
    connectedAt ??= elapsed;
    if (samples >= 5 && elapsed - connectedAt >= 2000)
      return { healthyAt, connectedAt, observedMs: elapsed };
  };
}

async function freePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  listener.close();
  await once(listener, "close");
  return port;
}

export async function waitForRenderer(
  port,
  version,
  child,
  start,
  pause = sleep,
  onPending,
) {
  let seenClient = false;
  let seenServer = false;
  const observeHealth = startupObserver(version);
  const deadline = start + 90_000;
  while (performance.now() < deadline) {
    assert.ok(
      child.exitCode === null && child.signalCode === null,
      "Desktop exited early",
    );
    await pause(Math.min(500, deadline - performance.now()));
    const remaining = Math.floor(deadline - performance.now());
    // A fractional millisecond cannot fit a request. Recheck the deadline
    // instead of declaring a subscription timeout before it actually expires.
    if (remaining <= 0) continue;
    let response;
    try {
      response = await fetch("http://127.0.0.1:" + port + "/health", {
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(2500, remaining)),
      });
    } catch (error) {
      if (error.cause?.code === "ECONNREFUSED" && !seenServer) continue;
      throw error;
    }
    assert.equal(response.status, 200);
    const body = await response.json();
    // Reading the body or resuming a delayed task can outlast the budget.
    const observedAt = performance.now();
    if (observedAt >= deadline) break;
    assert.ok(
      child.exitCode === null && child.signalCode === null,
      "Desktop exited before readiness",
    );
    seenServer = true;
    const result = observeHealth(body, Math.round(observedAt - start));
    if (result) return result;
    if (body.hasActiveClient === true) {
      seenClient = true;
      onPending?.("active_too_briefly");
    } else onPending?.(seenClient ? "disconnected" : "never_active");
  }
  if (!seenServer) throw new Error("Embedded server never became healthy");
  throw new RendererSubscriptionTimeout(
    "Renderer never held an active subscription",
  );
}

// Chromium can append socket names to these directories. Leave extra
// headroom for the opt-in Mac probe only. mkdtemp creates a private home.
export function scratchPrefix(mac, diagnose, temporary = tmpdir()) {
  return mac && diagnose ? "/private/tmp/mj-" : join(temporary, "released-desktop-");
}

export function launchOptions(profile, mac, diagnose) {
  const args = ["--user-data-dir=" + profile];
  const stdio = ["ignore", mac ? "pipe" : "ignore", mac ? "pipe" : "ignore"];
  if (diagnose) {
    args.push("--remote-debugging-pipe");
    stdio.push("pipe", "pipe");
  }
  return { args, stdio };
}

// Chromium 150's asynchronous cookie key provider honors --use-mock-keychain.
// Check the signed package itself. Recheck that behavior before adding versions.
function frameworkVersion(binary) {
  const plist = join(
    dirname(binary),
    "../Frameworks/Electron Framework.framework/Resources/Info.plist",
  );
  return execFileSync(
    "/usr/bin/plutil",
    ["-extract", "CFBundleVersion", "raw", plist],
    {
      encoding: "utf8",
      env: {},
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2500,
    },
  ).trim();
}

// The first child has exited and released its pipes before the comparison.
// Always propagate the original error, even when the second child connects.
export async function verifyLaunch(
  { platform, env, dir, session = { inUse: false } },
  launch,
  readFrameworkVersion,
  report,
  prepare,
) {
  assertHostedRunner(env);
  const mac = platform === "darwin";
  const diagnose = env.INSPECT_RENDERER === "true";
  function options(comparison) {
    const home = join(dir, comparison ? "comparison" : "home");
    const { args, stdio } = launchOptions(join(home, "profile"), mac, diagnose);
    if (comparison) args.push("--use-mock-keychain");
    return { home, args, stdio, mac, diagnose, comparison };
  }
  const first = options(false);
  const requested = mac && env.PREPARE_MAC_KEYCHAIN === "true";
  if (
    requested &&
    (!diagnose ||
      env.RUNNER_OS !== "macOS" ||
      env.GITHUB_WORKFLOW_REF !==
        repo + "/.github/workflows/released-desktop.yml@refs/heads/main" ||
      !/^\/private\/tmp\/mj-[A-Za-z0-9]{6}$/.test(dir) ||
      !prepare)
  )
    throw new Error(
      "Keychain fixture requires the hosted Mac diagnostic workflow",
    );
  // The native keychain can replace its file. From the first setup attempt
  // only the disposable VM may remove it or its parent, even after a timeout.
  if (requested) session.runnerOwnsScratch = true;
  const fixture = requested ? prepare(first.home) : undefined;
  let blank = false;
  try {
    if (fixture)
      await report({
        event: "mac_runner_keychain",
        state: fixture.state,
        disposal: "runner",
      });
    const result = await launch(
      first,
      () => {
        blank = true;
      },
      session,
    );
    if (session.inUse) throw new Error("Desktop exit unconfirmed");
    return result;
  } catch (error) {
    // The comparison requires an exited child and the original OS defaults.
    if (session.inUse || fixture?.state === "temporary") throw error;
    if (mac && diagnose && blank) {
      let supported = false;
      let result = "unsupported";
      try {
        supported = readFrameworkVersion() === "43.8.3";
        if (supported) {
          await launch(options(true), undefined, session);
          result = "subscribed";
        }
      } catch {
        result = supported ? "not_confirmed" : "unsupported";
      }
      try {
        await report({ event: "mac_mock_keychain_comparison", result });
      } catch {
        throw error;
      }
    }
    throw error;
  }
}

async function observe(binary, version, options, onBlank, session) {
  const { home, args, stdio, mac, diagnose, comparison } = options;
  if (comparison) mkdirSync(home, { mode: 0o700 });
  const port = await freePort();
  const start = performance.now();
  const child = spawn(binary, args, {
    env: desktopEnvironment(process.env, home, port),
    cwd: home,
    stdio,
  });
  session.inUse = true;
  const probe = diagnose ? openDesktopPipe(child, port) : null;
  const output = mac ? stageReader(child.stdout) : null;
  const errors = mac ? stageReader(child.stderr) : null;
  await once(child, "spawn");
  // An early child error can arrive before we await teardown.
  const exited = once(child, "exit").then(
    () => true,
    () => false,
  );
  let started = false;
  let subscription = "no_valid_health_sample";
  async function run() {
    const timings = await waitForRenderer(
      port,
      version,
      child,
      start,
      sleep,
      (stage) => {
        subscription = stage;
      },
    );
    started = true;
    if (comparison || !probe) return timings;
    return { ...timings, ...(await exerciseTools(probe)) };
  }
  async function diagnoseFailure(error) {
    if (comparison) return false;
    const stage = await probe?.stage();
    const blank =
      mac &&
      !started &&
      shouldInspectBlankStartup(stage, subscription, child, error);
    if (probe)
      writeSync(
        2,
        JSON.stringify({
          event: "renderer_probe_failed",
          stage,
        }) + "\n",
      );
    if (mac && !started)
      writeSync(
        2,
        JSON.stringify({
          event: "mac_startup_failed",
          subscription,
          rendererAtFailure: rendererAtFailure(child),
          tempPathBytes: directorySize(home),
          profilePathBytes: directorySize(join(home, "profile")),
          stdoutHints: output(),
          stderrHints: errors(),
          ...(blank
            ? {
                networkHelper: networkHelperAtFailure(child),
                ...(await macStartupHints(port, home)),
              }
            : {}),
        }) + "\n",
      );
    return blank;
  }
  return watchLaunch({ child, probe, exited, session }, run, diagnoseFailure, onBlank);
}

async function closeDesktop({ child, probe, exited }) {
  let timer;
  try {
    probe?.close();
    if (child.exitCode === null && child.signalCode === null && !child.kill())
      throw new Error("Desktop termination failed");
    const forceQuit = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try {
          if (!child.kill("SIGKILL")) throw new Error("Desktop termination failed");
          timer = setTimeout(
            () => reject(new Error("Desktop exit unconfirmed")),
            5000,
          );
        } catch (error) {
          reject(error);
        }
      }, 5000);
    });
    if (!(await Promise.race([exited, forceQuit])))
      throw new Error("Desktop exit unconfirmed");
  } finally {
    clearTimeout(timer);
    // A surviving helper may still own the other end of an inherited pipe.
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.stdio[3]?.destroy();
    child.stdio[4]?.destroy();
  }
}

// A blank document alone never permits another launch. The first child must
// have exited and released every pipe, even if writing its diagnostics failed.
export async function watchLaunch(desktop, run, diagnose, onBlank) {
  let timings;
  let failure;
  try {
    timings = await run();
  } catch (error) {
    failure = { error, blank: false };
    try {
      failure.blank = await diagnose(error);
    } catch {
      // Preserve the startup error and skip the comparison on incomplete evidence.
      failure.blank = false;
    }
  }
  try {
    await closeDesktop(desktop);
    if (desktop.session) desktop.session.inUse = false;
  } catch (error) {
    throw failure ? failure.error : error;
  }
  if (failure) {
    if (failure.blank) onBlank();
    throw failure.error;
  }
  return timings;
}

export async function withScratch(prefix, create, remove, run) {
  const dir = create(prefix);
  const session = { inUse: false, runnerOwnsScratch: false };
  try {
    return await run(dir, session);
  } finally {
    if (!session.inUse && !session.runnerOwnsScratch)
      remove(dir, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 250,
      });
  }
}

if (import.meta.main) {
  assertHostedRunner(process.env);
  const version = process.env.RELEASE_VERSION;
  const platform = process.platform;
  const release = JSON.parse(
    execFileSync("gh", ["api", "repos/" + repo + "/releases/latest"], {
      encoding: "utf8",
    }),
  );
  const asset = publishedAsset(release, version, platform);
  const prefix = scratchPrefix(
    platform === "darwin",
    process.env.INSPECT_RENDERER === "true",
  );
  await withScratch(prefix, mkdtempSync, rmSync, async (dir, session) => {
    execFileSync("gh", [
      "release",
      "download",
      release.tag_name,
      "-R",
      repo,
      "--pattern",
      asset.name,
      "--dir",
      dir,
    ]);
    const binary = extractVerified(
      join(dir, asset.name),
      asset.digest,
      platform,
      dir,
    );
    // Exclusive creation prevents an archive from choosing the profile path.
    mkdirSync(join(dir, "home"), { mode: 0o700 });
    const timings = await verifyLaunch(
      { platform, env: process.env, dir, session },
      (options, onBlank, state) => observe(binary, version, options, onBlank, state),
      () => frameworkVersion(binary),
      (report) => writeSync(2, JSON.stringify(report) + "\n"),
      (home) => prepareKeychain(home, spawnSync, lstatSync, mkdirSync),
    );
    process.stdout.write(
      JSON.stringify({
        platform,
        version,
        package: asset.name,
        digest: asset.digest,
        ...timings,
      }) + "\n",
    );
  });
}
