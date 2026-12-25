/**
 * Verifies MCPJam-hosted (`mcpjam/*`) credential resolution inside
 * `EvalSuite` / `EvalTest` vs standalone `HostRunner`:
 *
 *   1. Inside a suite/test: explicit `mcpjamAuth`/`apiKey` on the runner,
 *      then explicit `mcpjam.apiKey`/`mcpjamAuth` on the run, then
 *      `MCPJAM_API_KEY`, then the saved `mcpjam cloud login`.
 *   2. Standalone `HostRunner`: stays key-only (never reads the saved CLI login)
 *      and keeps today's missing-key error message.
 *   3. Inside a suite with no credential at all: missing-key error mentions
 *      `mcpjam cloud login`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.unmock("../src/eval-run-start.js");
import { EvalSuite } from "../src/EvalSuite.js";
import { EvalTest } from "../src/EvalTest.js";
import { HostRunner } from "../src/HostRunner.js";
import { Host } from "../src/host-config/host.js";
import { HostRuntime } from "../src/host-config/host-runtime.js";
import { releaseMcpjamModelLeases } from "../src/mcpjam-model-lease.js";
import { createModelFromString } from "../src/model-factory.js";

const PLATFORM_BASE = "https://platform.example.test";
const PROXY_BASE = "https://proxy.example.test/web/harness/model-proxy/anthropic";

type Sent = { url: string; headers: Record<string, string>; body: string };

const tempDirs: string[] = [];

function writeSavedCliLogin(accessToken: string): string {
  const dir = mkdtempSync(join(tmpdir(), "mcpjam-cli-login-test-"));
  tempDirs.push(dir);
  const authFile = join(dir, "auth.json");
  writeFileSync(
    authFile,
    JSON.stringify({
      version: 1,
      issuer: "https://auth.example.test",
      clientId: "mcpjam-cli",
      tokenEndpoint: "https://auth.example.test/oauth/token",
      apiUrl: `${PLATFORM_BASE}/api/v1`,
      accessToken,
      refreshToken: "cli_refresh_token",
      expiresAt: Date.now() + 3_600_000,
    })
  );
  return authFile;
}

function stubPlatformAndProxy(): Sent[] {
  const sent: Sent[] = [];
  let mints = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const body = String(init?.body ?? "");
      sent.push({ url, headers, body });

      if (url.includes("/start")) {
        const parsed = body ? JSON.parse(body) : {};
        return Response.json({
          ok: true,
          runStartId: parsed.runStartId,
          organizationId: "org_test",
          projectId: "proj_test",
        });
      }
      if (url.includes("/pay")) {
        const parsed = body ? JSON.parse(body) : {};
        return Response.json({
          ok: true,
          runStartId: parsed.runStartId,
          iterationKey: parsed.iterationKey,
          paymentId: "pay_test_1",
          billableSteps: 1,
        });
      }
      if (url.endsWith("/model-leases")) {
        mints += 1;
        return Response.json({
          lease: `lease_${mints}`,
          protocol: "anthropic",
          proxyBaseUrl: PROXY_BASE,
          expiresAt: Date.now() + 30 * 60_000,
          runId: `run_${mints}`,
        });
      }
      if (url.endsWith("/model-leases/revoke")) {
        return Response.json({ ok: true, revoked: 1 });
      }
      if (url.startsWith(PROXY_BASE)) {
        return Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "anthropic/claude-haiku-4.5",
          content: [{ type: "text", text: "Note 7 says hello." }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 4, output_tokens: 5 },
        });
      }
      return Response.json({ ok: true, suiteId: "s_1", runId: "r_1" });
    })
  );
  return sent;
}

afterEach(async () => {
  await releaseMcpjamModelLeases();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("SDK eval CLI login fallback for mcpjam/* models", () => {
  it("runs an mcpjam/* model inside EvalSuite using only a saved CLI login", async () => {
    const authFile = writeSavedCliLogin("cli_oauth_token");
    vi.stubEnv("MCPJAM_AUTH_FILE", authFile);
    vi.stubEnv("MCPJAM_API_KEY", "");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const suite = new EvalSuite({ name: "cli-login-suite" });
    suite.add(
      new EvalTest({
        id: "c_cli_login",
        name: "runs with cli login",
        test: async (a) => {
          const r = await a.run("What does note 7 say?");
          expect(r.getError()).toBeUndefined();
          return r.text.includes("hello");
        },
      })
    );

    const res = await suite.run(runner, {
      iterations: 1,
      mcpjam: { baseUrl: PLATFORM_BASE, enabled: false },
    });

    const it = res.tests.get("runs with cli login")?.iterationDetails[0];
    expect(it?.error).toBeUndefined();
    expect(it?.passed).toBe(true);
    const mint = sent.find((req) => req.url.endsWith("/model-leases"));
    expect(mint?.headers.authorization).toBe("Bearer cli_oauth_token");
  });

  it("keeps standalone HostRunner key-only even when a saved CLI login exists", async () => {
    const authFile = writeSavedCliLogin("cli_oauth_token");
    vi.stubEnv("MCPJAM_AUTH_FILE", authFile);
    vi.stubEnv("MCPJAM_API_KEY", "");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const prompt = await runner.run("What does note 7 say?");

    expect(prompt.getError()).toBe(
      'An MCPJam API key is required for "mcpjam/anthropic/claude-haiku-4.5". ' +
        "Set MCPJAM_API_KEY, or pass it as the runner's apiKey."
    );
    expect(sent.find((req) => req.url.endsWith("/model-leases"))).toBeUndefined();
  });

  it("prefers MCPJAM_API_KEY over a saved CLI login inside EvalSuite", async () => {
    const authFile = writeSavedCliLogin("cli_oauth_token");
    vi.stubEnv("MCPJAM_AUTH_FILE", authFile);
    vi.stubEnv("MCPJAM_API_KEY", "sk_env_wins");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const suite = new EvalSuite({ name: "env-wins-suite" });
    suite.add(
      new EvalTest({
        id: "c_env_wins",
        name: "env wins over cli login",
        test: async (a) => {
          const r = await a.run("What does note 7 say?");
          return r.getError() === undefined;
        },
      })
    );

    const res = await suite.run(runner, {
      iterations: 1,
      mcpjam: { baseUrl: PLATFORM_BASE, enabled: false },
    });

    expect(
      res.tests.get("env wins over cli login")?.iterationDetails[0]?.passed
    ).toBe(true);
    const mint = sent.find((req) => req.url.endsWith("/model-leases"));
    expect(mint?.headers.authorization).toBe("Bearer sk_env_wins");
  });

  it("prefers explicit runner apiKey over MCPJAM_API_KEY and saved CLI login", async () => {
    const authFile = writeSavedCliLogin("cli_oauth_token");
    vi.stubEnv("MCPJAM_AUTH_FILE", authFile);
    vi.stubEnv("MCPJAM_API_KEY", "sk_env_key");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "sk_runner_explicit",
    });
    const suite = new EvalSuite({ name: "explicit-wins-suite" });
    suite.add(
      new EvalTest({
        id: "c_explicit_wins",
        name: "explicit apiKey wins",
        test: async (a) => {
          const r = await a.run("What does note 7 say?");
          return r.getError() === undefined;
        },
      })
    );

    const res = await suite.run(runner, {
      iterations: 1,
      mcpjam: { baseUrl: PLATFORM_BASE, enabled: false },
    });

    expect(
      res.tests.get("explicit apiKey wins")?.iterationDetails[0]?.passed
    ).toBe(true);
    const mint = sent.find((req) => req.url.endsWith("/model-leases"));
    expect(mint?.headers.authorization).toBe("Bearer sk_runner_explicit");
  });

  it("mentions mcpjam cloud login in missing-key error inside a suite, but not standalone", () => {
    vi.stubEnv("MCPJAM_API_KEY", "");

    expect(() =>
      createModelFromString("mcpjam/anthropic/claude-haiku-4.5", {
        apiKey: "",
        mcpjamBaseUrl: PLATFORM_BASE,
      })
    ).toThrow(
      'An MCPJam API key is required for "mcpjam/anthropic/claude-haiku-4.5". ' +
        "Run `mcpjam cloud login`, set MCPJAM_API_KEY, or pass it as the runner's apiKey."
    );

    expect(() =>
      createModelFromString("mcpjam/anthropic/claude-haiku-4.5", {
        apiKey: "",
      })
    ).toThrow(
      'An MCPJam API key is required for "mcpjam/anthropic/claude-haiku-4.5". ' +
        "Set MCPJAM_API_KEY, or pass it as the runner's apiKey."
    );
  });

  it("threads saved CLI login through HostRuntime inside EvalSuite", async () => {
    const authFile = writeSavedCliLogin("cli_oauth_token");
    vi.stubEnv("MCPJAM_AUTH_FILE", authFile);
    vi.stubEnv("MCPJAM_API_KEY", "");
    const sent = stubPlatformAndProxy();

    const host = new Host({
      name: "live-host",
      style: "claude",
      model: "mcpjam/anthropic/claude-haiku-4.5",
    });
    const fakeManager = {
      listServers: () => [],
      getToolsForAiSdk: async () => ({}),
    };
    const runtime = new HostRuntime(host, fakeManager, { apiKey: "" });
    const suite = new EvalSuite({ name: "cli-login-host-runtime" });
    suite.add(
      new EvalTest({
        id: "c_host_runtime",
        name: "runs via HostRuntime",
        test: async (a) => {
          const r = await a.run("What does note 7 say?");
          expect(r.getError()).toBeUndefined();
          return r.text.includes("hello");
        },
      })
    );

    const res = await suite.run(runtime, {
      iterations: 1,
      mcpjam: { baseUrl: PLATFORM_BASE, enabled: false },
    });

    expect(
      res.tests.get("runs via HostRuntime")?.iterationDetails[0]?.passed
    ).toBe(true);
    const mint = sent.find((req) => req.url.endsWith("/model-leases"));
    expect(mint?.headers.authorization).toBe("Bearer cli_oauth_token");
  });

  it("targets mcpjam.project for fallback CLI-login inference", async () => {
    const authFile = writeSavedCliLogin("cli_oauth_token");
    vi.stubEnv("MCPJAM_AUTH_FILE", authFile);
    vi.stubEnv("MCPJAM_API_KEY", "");
    vi.stubEnv("MCPJAM_PROJECT_ID", "");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const suite = new EvalSuite({ name: "cli-login-project" });
    suite.add(
      new EvalTest({
        id: "c_project",
        name: "targets run project",
        test: async (a) => {
          const r = await a.run("What does note 7 say?");
          expect(r.getError()).toBeUndefined();
          return r.text.includes("hello");
        },
      })
    );

    const res = await suite.run(runner, {
      iterations: 1,
      mcpjam: {
        baseUrl: PLATFORM_BASE,
        project: "proj_custom",
        enabled: false,
      },
    });

    expect(
      res.tests.get("targets run project")?.iterationDetails[0]?.passed
    ).toBe(true);
    const mint = sent.find((req) => req.url.endsWith("/model-leases"));
    expect(mint?.url).toBe(
      `${PLATFORM_BASE}/api/v1/projects/proj_custom/model-leases`
    );
    expect(mint?.headers.authorization).toBe("Bearer cli_oauth_token");
  });

  it("reuses a single model lease across multiple iterations and tests in a saved-login suite", async () => {
    const authFile = writeSavedCliLogin("cli_oauth_token");
    vi.stubEnv("MCPJAM_AUTH_FILE", authFile);
    vi.stubEnv("MCPJAM_API_KEY", "");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const suite = new EvalSuite({ name: "cli-login-multi-iteration" });
    suite.add(
      new EvalTest({
        id: "c_multi_1",
        name: "first case",
        test: async (a) => {
          const r = await a.run("What does note 7 say?");
          expect(r.getError()).toBeUndefined();
          return r.text.includes("hello");
        },
      })
    );
    suite.add(
      new EvalTest({
        id: "c_multi_2",
        name: "second case",
        test: async (a) => {
          const r = await a.run("What does note 7 say?");
          expect(r.getError()).toBeUndefined();
          return r.text.includes("hello");
        },
      })
    );

    const res = await suite.run(runner, {
      iterations: 3,
      concurrency: 1,
      mcpjam: { baseUrl: PLATFORM_BASE, enabled: false },
    });

    expect(
      res.tests.get("first case")?.iterationDetails.every((it) => it.passed)
    ).toBe(true);
    expect(
      res.tests.get("second case")?.iterationDetails.every((it) => it.passed)
    ).toBe(true);

    const mints = sent.filter((req) => req.url.endsWith("/model-leases"));
    expect(mints).toHaveLength(1);
    expect(mints[0]?.headers.authorization).toBe("Bearer cli_oauth_token");
    const revokes = sent.filter((req) =>
      req.url.endsWith("/model-leases/revoke")
    );
    expect(revokes).toHaveLength(1);
  });

  it("stops a logged-out EvalSuite in startEvalRun with mcpjam cloud login guidance", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcpjam-cli-login-empty-"));
    tempDirs.push(dir);
    vi.stubEnv("MCPJAM_AUTH_FILE", join(dir, "missing-auth.json"));
    vi.stubEnv("MCPJAM_API_KEY", "");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const suite = new EvalSuite({ name: "logged-out-suite" });
    suite.add(
      new EvalTest({
        id: "c_logged_out",
        name: "logged out case",
        test: async (a) => {
          const r = await a.run("What does note 7 say?");
          return r.text.includes("hello");
        },
      })
    );

    await expect(
      suite.run(runner, {
        iterations: 1,
        mcpjam: { baseUrl: PLATFORM_BASE, enabled: false },
      })
    ).rejects.toThrow(/mcpjam cloud login/);
    expect(sent).toHaveLength(0);
  });

  it("lets explicit mcpjam.apiKey on the run win over MCPJAM_API_KEY so run start and inference bill the same key", async () => {
    vi.stubEnv("MCPJAM_API_KEY", "sk_env_key_a");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const suite = new EvalSuite({ name: "explicit-run-key-suite" });
    suite.add(
      new EvalTest({
        id: "c_run_key_wins",
        name: "run key wins over env",
        test: async (a) => {
          const r = await a.run("Say hello.");
          return r.text.includes("hello");
        },
      })
    );

    await suite.run(runner, {
      iterations: 1,
      mcpjam: {
        apiKey: "sk_run_key_b",
        project: "proj-b",
        baseUrl: PLATFORM_BASE,
        enabled: false,
      },
    });

    expect(suite.accuracy()).toBe(1);
    const startReq = sent.find((r) => r.url.includes("/start"));
    expect(startReq?.headers.authorization).toBe("Bearer sk_run_key_b");
    const mintReq = sent.find((r) => r.url.endsWith("/model-leases"));
    expect(mintReq?.headers.authorization).toBe("Bearer sk_run_key_b");
    expect(mintReq?.url).toBe(
      `${PLATFORM_BASE}/api/v1/projects/proj-b/model-leases`
    );
  });

  it("lets explicit mcpjamAuth on the run win over MCPJAM_API_KEY for inference", async () => {
    vi.stubEnv("MCPJAM_API_KEY", "sk_env_key_a");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const evalTest = new EvalTest({
      id: "c_run_auth_wins",
      name: "run mcpjamAuth wins over env",
      test: async (a) => {
        const r = await a.run("Say hello.");
        return r.text.includes("hello");
      },
    });

    await evalTest.run(runner, {
      iterations: 1,
      mcpjamAuth: { getAuth: async () => "run-callback-token" },
      mcpjam: { baseUrl: PLATFORM_BASE, enabled: false },
    });

    expect(evalTest.accuracy()).toBe(1);
    const startReq = sent.find((r) => r.url.includes("/start"));
    expect(startReq?.headers.authorization).toBe("Bearer run-callback-token");
    const mintReq = sent.find((r) => r.url.endsWith("/model-leases"));
    expect(mintReq?.headers.authorization).toBe("Bearer run-callback-token");
  });

  it("still lets the runner's explicit apiKey win over explicit mcpjam.apiKey on the run", async () => {
    vi.stubEnv("MCPJAM_API_KEY", "sk_env_key_a");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "sk_runner_key",
    });
    const suite = new EvalSuite({ name: "runner-key-wins-suite" });
    suite.add(
      new EvalTest({
        id: "c_runner_key_wins",
        name: "runner key wins over run key",
        test: async (a) => {
          const r = await a.run("Say hello.");
          return r.text.includes("hello");
        },
      })
    );

    await suite.run(runner, {
      iterations: 1,
      mcpjam: {
        apiKey: "sk_run_key_b",
        baseUrl: PLATFORM_BASE,
        enabled: false,
      },
    });

    expect(suite.accuracy()).toBe(1);
    const startReq = sent.find((r) => r.url.includes("/start"));
    expect(startReq?.headers.authorization).toBe("Bearer sk_run_key_b");
    const mintReq = sent.find((r) => r.url.endsWith("/model-leases"));
    expect(mintReq?.headers.authorization).toBe("Bearer sk_runner_key");
  });

  it("treats explicit mcpjam.apiKey as a fixed key for lease caching and non-loopback HTTP", async () => {
    vi.stubEnv("MCPJAM_API_KEY", "sk_env_key_a");
    const sent = stubPlatformAndProxy();

    const runner = new HostRunner({
      tools: {},
      model: "mcpjam/anthropic/claude-haiku-4.5",
      apiKey: "",
    });
    const evalTest = new EvalTest({
      id: "c_fixed_run_key",
      name: "fixed run key lease reuse",
      test: async (a) => {
        const r = await a.run("Say hello.");
        return r.text.includes("hello");
      },
    });

    await evalTest.run(runner, {
      iterations: 1,
      mcpjam: {
        apiKey: "sk_run_key_fixed",
        baseUrl: "http://internal-staging.test:8000",
        enabled: false,
      },
    });
    await evalTest.run(runner, {
      iterations: 1,
      mcpjam: {
        apiKey: "sk_run_key_fixed",
        baseUrl: "http://internal-staging.test:8000",
        enabled: false,
      },
    });

    expect(evalTest.accuracy()).toBe(1);
    const mints = sent.filter((r) => r.url.endsWith("/model-leases"));
    expect(mints).toHaveLength(1);
    expect(mints[0]?.headers.authorization).toBe("Bearer sk_run_key_fixed");
  });
});
