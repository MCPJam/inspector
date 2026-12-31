import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../src/index.js";
import type { TelemetryEvent, TelemetryOptions } from "../src/lib/telemetry.js";

const telemetryDisabled = {
  env: {
    ...process.env,
    MCPJAM_TELEMETRY_DISABLED: "1",
  },
};

async function captureProcessOutput<T>(
  fn: () => Promise<T>,
  onStderr?: (stderr: string) => void
): Promise<{
  result: T;
  stdout: string;
  stderr: string;
}> {
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  let stdout = "";
  let stderr = "";

  // Only capture string writes (the CLI's output). Binary chunks are the
  // node:test runner's child-process reporting protocol and must keep
  // flowing to the real stdout or the runner breaks.
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof chunk === "string") {
      stdout += chunk;
      return true;
    }
    return (originalStdoutWrite as (...args: unknown[]) => boolean)(
      chunk,
      ...rest
    );
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (typeof chunk === "string") {
      stderr += chunk;
      onStderr?.(stderr);
      return true;
    }
    return (originalStderrWrite as (...args: unknown[]) => boolean)(
      chunk,
      ...rest
    );
  }) as typeof process.stderr.write;

  try {
    const result = await fn();
    return { result, stdout, stderr };
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
}

const ENTERPRISE_ORG = {
  id: "org-1",
  name: "Acme",
  plan: "enterprise",
  myRole: "member",
  isCreator: false,
  logoUrl: null,
  createdAt: null,
};

/**
 * The MCPJam API, login settings and sign-in provider `login` and `whoami`
 * talk to. `status`, `body` and `delayMs` shape the `/me` answer.
 */
async function startAccountFixture(options: {
  status?: number;
  body?: unknown;
  delayMs?: number;
  organizationsStatus?: number;
  tokenStatus?: number;
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  let origin = "";
  const server: Server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://fixture").pathname;
    if (pathname === "/api/cli/auth/config") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          issuer: origin,
          clientId: "client-1",
          authStartUrl: `${origin}/api/cli/auth/start`,
          tokenEndpoint: `${origin}/oauth2/token`,
          redirectUri: `${origin}/api/cli/auth/callback`,
        })
      );
      return;
    }
    if (pathname === "/oauth2/token") {
      res.statusCode = options.tokenStatus ?? 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 3600,
        })
      );
      return;
    }
    if (pathname === "/api/v1/organizations") {
      res.statusCode = options.organizationsStatus ?? 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          res.statusCode === 200
            ? { items: [ENTERPRISE_ORG] }
            : { code: "INTERNAL_ERROR", message: "Organizations are down" }
        )
      );
      return;
    }
    if (req.url?.endsWith("/me")) {
      const reply = () => {
        if (res.destroyed) return;
        res.statusCode = options.status ?? 200;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify(
            options.body ?? {
              id: "user-1",
              email: "dev@example.com",
              name: "Dev",
              imageUrl: null,
              profilePictureUrl: null,
              // The legacy per-user field: "free" for everyone, whatever
              // the organization pays for. Neither command may report it.
              plan: "free",
              createdAt: null,
              updatedAt: null,
            }
          )
        );
      };
      if (options.delayMs) {
        setTimeout(reply, options.delayMs);
        return;
      }
      reply();
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: "NOT_FOUND", message: "no route" }));
  });

  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fixture server has no address");
  }
  origin = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl: `${origin}/api/v1`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

test("whoami reports the account behind an sk_ API key", async () => {
  const fixture = await startAccountFixture({});
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          "node",
          "mcpjam",
          "cloud",
          "whoami",
          "--api-key",
          "sk_test",
          "--api-url",
          fixture.baseUrl,
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.email, "dev@example.com");
    assert.deepEqual(payload.organizations, [
      { id: "org-1", name: "Acme", plan: "enterprise" },
    ]);
    assert.equal("plan" in payload, false);
    assert.equal(payload.credential, "api-key");
  } finally {
    await fixture.close();
  }
});

test("whoami lists each organization's plan in human output", async () => {
  const fixture = await startAccountFixture({});
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          "node",
          "mcpjam",
          "cloud",
          "whoami",
          "--api-key",
          "sk_test",
          "--api-url",
          fixture.baseUrl,
          "--format",
          "human",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 0, run.stderr);
    assert.match(run.stdout, /"name": "Acme"/);
    assert.match(run.stdout, /"plan": "enterprise"/);
    assert.doesNotMatch(run.stdout, /"free"/);
  } finally {
    await fixture.close();
  }
});

test("whoami fails when the organization lookup fails", async () => {
  const fixture = await startAccountFixture({ organizationsStatus: 500 });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          "node",
          "mcpjam",
          "cloud",
          "whoami",
          "--api-key",
          "sk_test",
          "--api-url",
          fixture.baseUrl,
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 1);
    assert.equal(run.stdout, "");
    assert.match(
      JSON.parse(run.stderr).error.message,
      /Organizations are down/
    );
  } finally {
    await fixture.close();
  }
});

test("whoami surfaces UNAUTHORIZED with login guidance", async () => {
  const fixture = await startAccountFixture({
    status: 401,
    body: { code: "UNAUTHORIZED", message: "Invalid API key" },
  });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          "node",
          "mcpjam",
          "cloud",
          "whoami",
          "--api-key",
          "sk_bad",
          "--api-url",
          fixture.baseUrl,
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 1);
    const payload = JSON.parse(run.stderr);
    assert.equal(payload.error.code, "UNAUTHORIZED");
    assert.match(payload.error.message, /mcpjam cloud login/);
  } finally {
    await fixture.close();
  }
});

test("login hard-errors on an invalid --api-url before any network call", async () => {
  const run = await captureProcessOutput(() =>
    main(["node", "mcpjam", "cloud", "login", "--api-url", "not-a-url"], {
      telemetry: telemetryDisabled,
    })
  );

  assert.equal(run.result.exitCode, 2);
  const payload = JSON.parse(run.stderr);
  assert.equal(payload.error.code, "USAGE_ERROR");
  assert.match(payload.error.message, /--api-url/);
});

/**
 * `cloud login --no-browser` against the fixture, playing the browser: the
 * sign-in page would send it back to the CLI with a code.
 */
async function runLogin(
  baseUrl: string,
  format: "json" | "human",
  telemetry: TelemetryOptions = telemetryDisabled
) {
  const authFile = join(
    await mkdtemp(join(tmpdir(), "mcpjam-auth-")),
    "auth.json"
  );
  const originalAuthFile = process.env.MCPJAM_AUTH_FILE;
  process.env.MCPJAM_AUTH_FILE = authFile;
  let callback: Promise<string> | undefined;
  try {
    const run = await captureProcessOutput(
      () =>
        main(
          [
            "node",
            "mcpjam",
            "cloud",
            "login",
            "--api-url",
            baseUrl,
            "--no-browser",
            "--format",
            format,
          ],
          { telemetry }
        ),
      (stderr) => {
        const printed =
          /Open this URL in your browser to continue:\s+(\S+)/.exec(stderr);
        if (!printed || callback) return;
        const authorize = new URL(printed[1]!);
        const redirect = new URL(
          authorize.searchParams.get("redirect_uri") ?? ""
        );
        redirect.searchParams.set("code", "code-1");
        redirect.searchParams.set(
          "state",
          authorize.searchParams.get("state") ?? ""
        );
        callback = fetch(redirect).then((response) => response.text());
      }
    );
    await callback;
    const saved = (run.result.exitCode === 0
      ? JSON.parse(await readFile(authFile, "utf8"))
      : {}) as Record<string, unknown>;
    return { ...run, saved };
  } finally {
    if (originalAuthFile === undefined) delete process.env.MCPJAM_AUTH_FILE;
    else process.env.MCPJAM_AUTH_FILE = originalAuthFile;
  }
}

test("login telemetry reports the last phase without OAuth data", async () => {
  for (const [tokenStatus, outcome, phase] of [
    [200, "ok", "session_saved"],
    [400, "error", "exchanging_token"],
  ] as const) {
    const fixture = await startAccountFixture({ tokenStatus });
    const events: TelemetryEvent[] = [];
    try {
      await runLogin(fixture.baseUrl, "json", {
        env: {},
        statePath: join(
          await mkdtemp(join(tmpdir(), "mcpjam-telemetry-")),
          "state.json"
        ),
        createId: () => "test-install",
        createClient: () => ({
          capture: (event) => {
            events.push(event);
          },
          flush: async () => undefined,
        }),
      });

      assert.equal(events.length, 1);
      const [event] = events;
      assert.ok(event);
      assert.equal(event.event, "cli_command");
      assert.equal(event.distinctId, "test-install");
      assert.equal(event.properties.command, "cloud login");
      assert.equal(event.properties.outcome, outcome);
      assert.equal(event.properties.login_phase, phase);
      assert.equal(event.properties.login_browser, "printed");
      assert.doesNotMatch(
        JSON.stringify(event),
        /code-1|access-1|refresh-1|dev@example\.com|127\.0\.0\.1/
      );
    } finally {
      await fixture.close();
    }
  }
});

for (const { outcome, exitCode } of [
  { outcome: "interrupted", exitCode: 130 },
  { outcome: "error", exitCode: 1 },
]) {
  test(`login telemetry records ${outcome} while waiting for the browser callback`, {
    skip: outcome === "interrupted" && process.platform === "win32",
  }, async () => {
    const fixture = await startAccountFixture({});
    const home = await mkdtemp(join(tmpdir(), "mcpjam-login-wait-"));
    const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
    // Keep the real callback listener and replace only its five-minute deadline.
    const shortenDeadline = `data:text/javascript,${encodeURIComponent(`
      const realTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (fn, ms, ...args) =>
        realTimeout(fn, ms === 300000 ? 50 : ms, ...args);
    `)}`;
    const child = spawn(process.execPath, [
      ...(outcome === "error" ? ["--import", shortenDeadline] : []),
      entry, "cloud", "login", "--api-url", fixture.baseUrl, "--no-browser", "--format", "json",
    ], {
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: home,
        XDG_CACHE_HOME: home,
        LOCALAPPDATA: home,
        MCPJAM_AUTH_FILE: join(home, "auth.json"),
        MCPJAM_TELEMETRY_DEBUG: "1",
        MCPJAM_TELEMETRY_DISABLED: "0",
        DO_NOT_TRACK: "0",
      },
    });
    let stderr = "";
    let interrupted = false;
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
      if (outcome === "interrupted" && !interrupted &&
          /Open this URL in your browser to continue:\s+\S+/.test(stderr)) {
        interrupted = true;
        child.kill("SIGINT");
      }
    });
    try {
      assert.deepEqual(await once(child, "close", { signal: AbortSignal.timeout(10_000) }), [exitCode, null], stderr);
      if (outcome === "error") assert.match(stderr, /authorization timed out/i);
      const captures = [...stderr.matchAll(/^MCPJam telemetry debug: (.+)$/gm)];
      assert.equal(captures.length, 1, stderr);
      const capture = captures[0]![1]!;
      const { event, properties } = JSON.parse(capture);
      assert.equal(event, "cli_command");
      assert.equal(properties.command, "cloud login");
      assert.equal(properties.outcome, outcome);
      assert.equal(properties.login_phase, "waiting_for_callback");
      assert.equal(properties.login_browser, "printed");
      assert.doesNotMatch(capture, /127\.0\.0\.1|code_challenge|redirect_uri|authorization timed out/i);
    } finally {
      child.kill();
      await fixture.close();
    }
  });
}

test("login reports each organization's plan and no account plan", async () => {
  const fixture = await startAccountFixture({});
  try {
    const run = await runLogin(fixture.baseUrl, "json");

    assert.equal(run.result.exitCode, 0, run.stderr);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.status, "logged_in");
    assert.equal(payload.email, "dev@example.com");
    assert.deepEqual(payload.organizations, [
      { id: "org-1", name: "Acme", plan: "enterprise" },
    ]);
    assert.equal("plan" in payload, false);
    assert.equal(run.saved.email, "dev@example.com");
    assert.equal("plan" in run.saved, false);
  } finally {
    await fixture.close();
  }
});

test("login lists each organization's plan in human output", async () => {
  const fixture = await startAccountFixture({});
  try {
    const run = await runLogin(fixture.baseUrl, "human");

    assert.equal(run.result.exitCode, 0, run.stderr);
    assert.match(run.stdout, /"name": "Acme"/);
    assert.match(run.stdout, /"plan": "enterprise"/);
    assert.doesNotMatch(run.stdout, /"free"/);
  } finally {
    await fixture.close();
  }
});

test("login still succeeds when the organization lookup fails", async () => {
  const fixture = await startAccountFixture({ organizationsStatus: 500 });
  try {
    const run = await runLogin(fixture.baseUrl, "json");

    assert.equal(run.result.exitCode, 0, run.stderr);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.status, "logged_in");
    assert.equal(payload.email, "dev@example.com");
    assert.equal("organizations" in payload, false);
    assert.equal(run.saved.accessToken, "access-1");
    assert.match(run.stderr, /Could not load organizations after login/);
  } finally {
    await fixture.close();
  }
});

test("whoami honors the global timeout option", async () => {
  const fixture = await startAccountFixture({ delayMs: 100 });
  try {
    const run = await captureProcessOutput(() =>
      main(
        [
          "node",
          "mcpjam",
          "cloud",
          "whoami",
          "--api-key",
          "sk_test",
          "--api-url",
          fixture.baseUrl,
          "--timeout",
          "20",
          "--format",
          "json",
        ],
        { telemetry: telemetryDisabled }
      )
    );

    assert.equal(run.result.exitCode, 1);
    const payload = JSON.parse(run.stderr);
    assert.equal(payload.error.code, "TIMEOUT");
    assert.match(payload.error.message, /20ms/);
  } finally {
    await fixture.close();
  }
});

test("whoami hard-errors on an explicit legacy key", async () => {
  const run = await captureProcessOutput(() =>
    main(["node", "mcpjam", "cloud", "whoami", "--api-key", "mcpjam_legacy"], {
      telemetry: telemetryDisabled,
    })
  );

  assert.equal(run.result.exitCode, 2);
  const payload = JSON.parse(run.stderr);
  assert.equal(payload.error.code, "USAGE_ERROR");
});

test("logout without a stored login reports not_logged_in", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-auth-"));
  const originalAuthFile = process.env.MCPJAM_AUTH_FILE;
  process.env.MCPJAM_AUTH_FILE = path.join(directory, "auth.json");

  try {
    const run = await captureProcessOutput(() =>
      main(["node", "mcpjam", "cloud", "logout", "--format", "json"], {
        telemetry: telemetryDisabled,
      })
    );

    assert.equal(run.result.exitCode, 0);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.status, "not_logged_in");
    assert.ok(payload.authFile.endsWith("auth.json"));
  } finally {
    if (originalAuthFile === undefined) delete process.env.MCPJAM_AUTH_FILE;
    else process.env.MCPJAM_AUTH_FILE = originalAuthFile;
  }
});

test("logout warns on human stderr when MCPJAM_API_KEY remains active", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-auth-"));
  const originalAuthFile = process.env.MCPJAM_AUTH_FILE;
  const originalApiKey = process.env.MCPJAM_API_KEY;
  process.env.MCPJAM_AUTH_FILE = path.join(directory, "auth.json");
  process.env.MCPJAM_API_KEY = "sk_still_active";

  try {
    const human = await captureProcessOutput(() =>
      main(["node", "mcpjam", "cloud", "logout", "--format", "human"], {
        telemetry: telemetryDisabled,
      })
    );
    assert.equal(human.result.exitCode, 0);
    assert.match(human.stderr, /MCPJAM_API_KEY is still set/);

    const json = await captureProcessOutput(() =>
      main(["node", "mcpjam", "cloud", "logout", "--format", "json"], {
        telemetry: telemetryDisabled,
      })
    );
    assert.equal(json.result.exitCode, 0);
    assert.doesNotMatch(json.stderr, /MCPJAM_API_KEY is still set/);
    assert.equal(JSON.parse(json.stdout).status, "not_logged_in");
  } finally {
    if (originalAuthFile === undefined) delete process.env.MCPJAM_AUTH_FILE;
    else process.env.MCPJAM_AUTH_FILE = originalAuthFile;
    if (originalApiKey === undefined) delete process.env.MCPJAM_API_KEY;
    else process.env.MCPJAM_API_KEY = originalApiKey;
  }
});
