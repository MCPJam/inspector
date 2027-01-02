import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const botToken = "ab".repeat(32);
let app;
let origin;
let provider;
let providerRequests = 0;
let output = "";

function appEnv(port) {
  return {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    WORKOS_API_KEY: "sk_test_synthetic_not_a_real_key",
    WORKOS_CLIENT_ID: "client_synthetic",
    WORKOS_COOKIE_PASSWORD: "synthetic-cookie-password-at-least-32-characters",
    NEXT_PUBLIC_WORKOS_REDIRECT_URI: `http://127.0.0.1:${port}/callback`,
    WORKOS_API_HOSTNAME: "127.0.0.1",
    WORKOS_API_PORT: String(provider.address().port),
    WORKOS_API_HTTPS: "false",
    MCPJAM_NONPROD_LOCKDOWN: "true",
    MCPJAM_EMPLOYEE_EMAIL_DOMAINS: "example.invalid",
  };
}

before(async () => {
  provider = createServer((_request, response) => {
    providerRequests++;
    response.writeHead(503).end();
  }).listen(0, "127.0.0.1");
  await once(provider, "listening");
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  origin = `http://127.0.0.1:${port}`;
  // Production build + `next start`, not `next dev`: the dev server marks every
  // response no-store on its own, which would make the cache assertions pass
  // whatever the middleware does. `NEXT_PUBLIC_*` values are inlined at build
  // time, so the port is chosen before the build.
  const next = require.resolve("next/dist/bin/next");
  const build = spawnSync(process.execPath, [next, "build"], { cwd: appDirectory, env: appEnv(port), encoding: "utf8" });
  assert.equal(build.status, 0, `next build failed:\n${build.stdout}\n${build.stderr}`);
  app = spawn(process.execPath, ["--import", new URL("./release-bot-upstreams.mjs", import.meta.url).href, next, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: appDirectory,
    env: {
      ...appEnv(port),
      GITHUB_PAT: "synthetic-dispatch-token",
      RELEASE_BOT_TOKEN_SHA256: createHash("sha256").update(botToken).digest("hex"),
      RELEASE_BOT_SLACK_CHANNEL: "fixture-channel",
      RELEASE_BOT_SLACK_USER: "fixture-bot",
      RELEASE_BOT_SLACK_OPERATORS: "fixture-operator",
      RELEASE_BOT_SLACK_VERIFIED_ONLY: "T123:U789",
      RELEASE_BOT_SLACK_VERIFIER_TOKEN: "fixture-verifier"
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Next startup timed out: ${output}`)), 30000);
    for (const stream of [app.stdout, app.stderr]) stream.on("data", (data) => {
      output += data.toString();
      if (output.includes("Ready in")) { clearTimeout(timer); resolve(); }
    });
    app.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Next exited ${code}: ${output}`)); });
  });
  await ready;
});

after(async () => {
  if (app && app.exitCode === null) { const exited = once(app, "exit"); app.kill("SIGTERM"); await exited; }
  if (provider) await new Promise((resolve) => provider.close(resolve));
});

function assertPrivate(response) {
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
}

for (const [path, method] of [["/", "GET"], ["/api/release/dispatch", "POST"]]) {
  test(`anonymous ${method} ${path} requires sign-in`, async () => {
    const response = await fetch(`${origin}${path}`, { method, redirect: "manual", headers: { accept: "text/html" } });
    assert.equal(response.status, method === "POST" ? 303 : 307, output);
    const location = new URL(response.headers.get("location"));
    assert.equal(location.pathname, "/user_management/authorize");
    assert.equal(location.searchParams.get("client_id"), "client_synthetic");
    assert.equal(location.searchParams.get("redirect_uri"), `${origin}/callback`);
    assert.ok(location.searchParams.get("state"));
    assert.match(response.headers.get("set-cookie") ?? "", /wos-auth-verifier/);
    assertPrivate(response);
    assert.equal(providerRequests, 0);
  });
}

test("GET /health is available without a WorkOS session", async () => {
  const response = await fetch(`${origin}/health`, { redirect: "manual" });
  assert.equal(response.status, 200, output);
  assert.equal(await response.text(), "ok");
  assert.equal(providerRequests, 0);
});

test("callback without matching sign-in state is rejected locally", async () => {
  const response = await fetch(`${origin}/callback?code=synthetic&state=unmatched`, { redirect: "manual" });
  assert.ok(response.status >= 400 && response.status < 600, output);
  assertPrivate(response);
  assert.equal(providerRequests, 0);
  assert.doesNotMatch(response.headers.get("set-cookie") ?? "", /wos-session=[^;]/);
});

for (const method of ["GET", "POST"]) {
  test(`bot ${method} requires a bot credential without redirecting to WorkOS`, async () => {
    const response = await fetch(origin + "/api/release/bot", { method, redirect: "manual" });
    assert.equal(response.status, 401);
    assert.equal(providerRequests, 0);
  });
}

test("verified promotion reaches the fixed workflow once", async () => {
  const ts = (Math.floor(Date.now() / 1000) - 1) + ".000001";
  const submit = (action) => fetch(origin + "/api/release/bot", { method: "POST",
    headers: { authorization: "Bearer " + botToken, "content-type": "application/json" },
    body: JSON.stringify({ ts, action })
  });
  assert.equal((await submit()).status, 400);
  const first = await submit("promote");
  assert.equal(first.status, 200, output);
  assert.match((await first.json()).message, /deploy-mcp-prod.yml dispatched/);
  assert.equal((await submit("promote")).status, 409);
});

test("recovery verifies each target and consumes each operator message once", async () => {
  const endpoint = origin + "/api/release/bot";
  const headers = {
    authorization: "Bearer " + botToken,
    "content-type": "application/json"
  };
  const get = async (query) => fetch(endpoint + "?" + query, { headers });
  const post = async (body) =>
    (
      await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      })
    ).status;
  const ts = Math.floor(Date.now() / 1000) - 2 + ".000002";
  const cancel = {
    action: "cancel",
    workflow: "main_tests",
    runId: 124,
    attempt: 1,
    ts
  };
  assert.equal(
    (await get("action=timings&workflow=webapp&unknown=1")).status,
    400
  );
  assert.equal(
    (await (await get("action=timings&workflow=webapp")).json()).status,
    "insufficient_data"
  );
  assert.equal(
    (await (await get("action=blockers&workflow=main_tests&runId=123")).json())
      .run.canRerun,
    true
  );
  assert.equal(await post({ ...cancel, ts: undefined }), 400);
  assert.equal(await post({ ...cancel, ts: "1000000000.000000" }), 403);
  assert.equal(await post({ ...cancel, attempt: 2 }), 409);
  assert.equal(await post(cancel), 200);
  assert.equal(await post(cancel), 409);
  const deploy = {
    action: "deploy",
    workflow: "webapp",
    expectedSha: "a".repeat(40),
    ts: ts.slice(0, -1) + "3"
  };
  assert.equal(await post({ ...deploy, expectedSha: "b".repeat(40) }), 409);
  assert.equal(await post(deploy), 200);
  assert.equal(await post(deploy), 409);
  const restrictedTs = ts.slice(0, -1) + "4";
  assert.equal(await post({ ...cancel, ts: restrictedTs }), 403);
  assert.equal(await post({ action: "promote", ts: restrictedTs }), 403);
  assert.equal(
    await post({ action: "retry", ts: restrictedTs, skipVerification: true }),
    403
  );
  assert.equal(await post({ ...deploy, ts: restrictedTs }), 200);
  assert.equal(await post({ ...deploy, ts: restrictedTs }), 409);
  const rerun = {
    action: "rerun",
    workflow: "main_tests",
    runId: 123,
    attempt: 1
  };
  assert.equal(await post(rerun), 200);
  assert.equal(await post(rerun), 409);
});

test("resume requires exact operator intent and rechecks before failed jobs only", async () => {
  const submit = async (scenario, overrides = {}) => {
    const response = await fetch(origin + "/api/release/bot", {
      method: "POST",
      headers: {
        authorization: "Bearer " + botToken,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        confirmedReply:
          scenario === 2 ? "Retry the failed release" : "Go ahead",
        action: "resume",
        workflow: "release",
        runId: 501,
        attempt: 1,
        proposalTimestamp: seconds + ".7" + String(scenario).padStart(5, "0"),
        expectedSha: "a".repeat(40),
        ts: seconds + ".8" + String(scenario).padStart(5, "0"),
        ...overrides
      })
    });
    return response.status;
  };
  const seconds = Math.floor(Date.now() / 1000) - 5;
  assert.equal(await submit(4, { skipVerification: true }), 400);
  assert.equal(await submit(4, { ts: "1000000000.000000" }), 403);
  assert.equal(await submit(4, { workflow: "backend" }), 400);
  assert.equal(await submit(4, { expectedSha: "main" }), 400);
  assert.equal(await submit(4, { ts: undefined }), 400);
  assert.equal(await submit(1), 409, "backend dispatch outcome unknown");
  assert.equal(
    await submit(2),
    409,
    "unreviewed backend recovery stays read-only"
  );
  assert.equal(await submit(4), 409, "unreviewed npm recovery stays read-only");
});
