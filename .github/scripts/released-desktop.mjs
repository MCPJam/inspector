// Only the manual, hosted workflow launches a stock binary. Startup can
// register a protocol handler and poll for updates on the disposable runner.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  stageReader,
  directorySize,
  rendererAtFailure,
  macStartupHints,
  networkHelperAtFailure,
  shouldInspectBlankStartup,
} from "./released-desktop-stages.mjs";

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
    if (remaining <= 0) break;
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
  throw new Error(
    !seenServer
      ? "Embedded server never became healthy"
      : "Renderer never held an active subscription",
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

async function observe(binary, home, version) {
  const port = await freePort();
  const mac = process.platform === "darwin";
  const diagnose = process.env.INSPECT_RENDERER === "true";
  const { args, stdio } = launchOptions(join(home, "profile"), mac, diagnose);
  const start = performance.now();
  const child = spawn(binary, args, {
    env: desktopEnvironment(process.env, home, port),
    cwd: home,
    stdio,
  });
  const probe = diagnose ? openDesktopPipe(child, port) : null;
  const output = mac ? stageReader(child.stdout) : null;
  const errors = mac ? stageReader(child.stderr) : null;
  await once(child, "spawn");
  const exited = once(child, "exit");
  let started = false;
  let subscription = "no_valid_health_sample";
  try {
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
    if (!probe) return timings;
    return { ...timings, ...(await exerciseTools(probe)) };
  } catch (error) {
    const stage = await probe?.stage();
    if (probe)
      process.stderr.write(
        JSON.stringify({
          event: "renderer_probe_failed",
          stage,
        }) + "\n",
      );
    if (mac && !started)
      process.stderr.write(
        JSON.stringify({
          event: "mac_startup_failed",
          subscription,
          rendererAtFailure: rendererAtFailure(child),
          tempPathBytes: directorySize(home),
          profilePathBytes: directorySize(join(home, "profile")),
          stdoutHints: output(),
          stderrHints: errors(),
          ...(shouldInspectBlankStartup(stage, subscription, child)
            ? {
                networkHelper: networkHelperAtFailure(child),
                ...(await macStartupHints(port, home)),
              }
            : {}),
        }) + "\n",
      );
    throw error;
  } finally {
    probe?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
      // A surviving helper may still own the other end of an inherited pipe.
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.stdio[3]?.destroy();
      child.stdio[4]?.destroy();
    }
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
  const dir = mkdtempSync(
    scratchPrefix(platform === "darwin", process.env.INSPECT_RENDERER === "true"),
  );
  try {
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
    const home = join(dir, "home");
    mkdirSync(home);
    const timings = await observe(binary, home, version);
    process.stdout.write(
      JSON.stringify({
        platform,
        version,
        package: asset.name,
        digest: asset.digest,
        ...timings,
      }) + "\n",
    );
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 250,
    });
  }
}
