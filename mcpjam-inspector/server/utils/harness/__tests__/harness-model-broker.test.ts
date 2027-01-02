import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startHarnessModelBroker,
  startLoopbackModelBroker,
  revokeHarnessModelBroker,
} from "../harness-model-broker";
import {
  releaseHarnessBoxReservation,
  renewHarnessBoxReservation,
  reserveHarnessBox,
} from "../harness-box-reservation";
import {
  ORG_BINDING_UNCONFIRMED,
  orgLeaseUpstreamFrom,
  readHarnessLeaseRefusal,
} from "../harness-org-lease";
import { buildBrokerDummyAuth } from "../registry";
import { HARNESS_PINNED_VERSIONS } from "@/shared/harness-model-support";

// Inspector → Convex client for the E2B header-broker (start/revoke) + the dummy
// auth pointed at the proxy. The REAL lease is never handled by the inspector.

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_URL = process.env.CONVEX_HTTP_URL;

beforeEach(() => {
  process.env.CONVEX_HTTP_URL = "https://convex.example.com";
});
afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_URL === undefined) delete process.env.CONVEX_HTTP_URL;
  else process.env.CONVEX_HTTP_URL = ORIGINAL_URL;
  vi.restoreAllMocks();
});

function mockFetch(impl: (url: string, init: RequestInit) => Response) {
  globalThis.fetch = vi.fn(async (url: any, init: any) =>
    impl(String(url), init as RequestInit)
  ) as unknown as typeof fetch;
}

describe("buildBrokerDummyAuth", () => {
  // Since the @ai-sdk/harness 1.0.x stable line, HarnessAuth is the flat
  // ENVIRONMENT auth arm (an env-var map), not the canary line's structured
  // `{ anthropic }` / `{ openaiCompatible }` objects. `toEqual` pins the WHOLE
  // map: every extra key is a variable the adapter would key credential
  // forwarding off, so absence is as load-bearing as presence. (The `gateway`
  // raw-key variant is still gone since COMP-23 — no real credential here.)

  it("claude-code → dummy auth-token env pointed at the proxy (no real key)", () => {
    const auth = buildBrokerDummyAuth(
      "claude-code",
      "https://harness-model.mcpjam.com/web/harness/model-proxy/anthropic"
    );
    expect(auth).toEqual({
      ANTHROPIC_AUTH_TOKEN: "mcpjam-broker-dummy",
      ANTHROPIC_BASE_URL:
        "https://harness-model.mcpjam.com/web/harness/model-proxy/anthropic",
    });
    // ANTHROPIC_API_KEY must be ABSENT, not "": the adapter registers an
    // `x-api-key` egress rewrite for whichever credential variables are
    // PRESENT, and the CLI never sends that header on the auth-token path.
    expect("ANTHROPIC_API_KEY" in auth).toBe(false);
  });

  it("codex → dummy OpenAI-compatible env pointed at the proxy", () => {
    const auth = buildBrokerDummyAuth(
      "codex",
      "https://harness-model.mcpjam.com/web/harness/model-proxy/openai/v1"
    );
    expect(auth).toEqual({
      CODEX_API_KEY: "mcpjam-broker-dummy",
      OPENAI_BASE_URL:
        "https://harness-model.mcpjam.com/web/harness/model-proxy/openai/v1",
    });
  });

  it("opencode → dummy auth-token env with /v1 on the Anthropic lease origin", () => {
    const auth = buildBrokerDummyAuth(
      "opencode",
      "https://harness-model.mcpjam.com/web/harness/model-proxy/anthropic",
    );
    expect(auth).toEqual({
      ANTHROPIC_AUTH_TOKEN: "mcpjam-broker-dummy",
      ANTHROPIC_BASE_URL:
        "https://harness-model.mcpjam.com/web/harness/model-proxy/anthropic/v1",
    });
    expect("ANTHROPIC_API_KEY" in auth).toBe(false);
  });
});

describe("startHarnessModelBroker", () => {
  it.each([
    ["codex", "anthropic"],
    ["claude-code", "openai"],
  ] as const)("ignores a capture handle for %s on the wrong protocol", async (harnessId, protocol) => {
    mockFetch(() => Response.json({
      ok: true,
      runId: "run",
      expiresAt: 123,
      protocol,
      proxyBaseUrl: "https://proxy.test",
      delivery: "e2b-network-transform",
      claudeCaptureHandle: "handle",
    }));
    const bind = vi.fn(() => "proof");
    const result = await startHarnessModelBroker({
      box: { kind: "sandbox", sandboxRowId: "box" },
      harnessId,
      modelId: harnessId === "codex" ? "openai/gpt-5-mini" : "anthropic/claude-haiku-4.5",
      runId: "run",
      bearer: "fixture",
      claudeCapture: { sessionId: "session", turnId: "turn" },
      claudeEvidence: { bind, current: () => true, read: vi.fn(), finish: vi.fn(), forSave: vi.fn() },
    });
    expect(bind).toHaveBeenCalledOnce();
    expect(result.ok).toBe(true);
    expect(result).not.toHaveProperty("claudeCaptureHandle");
  });

  it("POSTs the broker start payload and returns proxy info (never a lease)", async () => {
    let seenUrl = "";
    let seenBody: any = {};
    mockFetch((url, init) => {
      seenUrl = url;
      seenBody = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        runId: "run_1",
        expiresAt: 123,
        protocol: "anthropic",
        proxyBaseUrl: "https://proxy/anthropic",
        delivery: "e2b-network-transform",
      });
    });

    const result = await startHarnessModelBroker({
      box: { kind: "computer", computerId: "c1", projectId: "p1" },
      harnessId: "claude-code",
      modelId: "anthropic/claude-haiku-4.5",
      bearer: "raw-token",
    });

    expect(seenUrl).toBe(
      "https://convex.example.com/web/harness/model-broker/start"
    );
    expect(seenBody).toEqual({
      projectId: "p1",
      computerId: "c1",
      harnessId: "claude-code",
      harnessRuntimeVersion: HARNESS_PINNED_VERSIONS["claude-code"],
      modelId: "anthropic/claude-haiku-4.5",
    });
    expect(result.ok).toBe(true);
    // No lease/jti/key anywhere in the result.
    expect(JSON.stringify(result)).not.toMatch(/lease|jti|apiKey/i);
    if (result.ok) {
      expect(result.proxyBaseUrl).toBe("https://proxy/anthropic");
      expect(result.runId).toBe("run_1");
    }
  });

  it("asks for the lane's session grant and reads only an https origin back", async () => {
    let seenBody: any = {};
    let grantOrigin: unknown = "https://inspector.example/";
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        runId: "run_1",
        expiresAt: 123,
        protocol: "anthropic",
        proxyBaseUrl: "https://proxy/anthropic",
        delivery: "e2b-network-transform",
        grantOrigin,
      });
    });
    const start = (sessionGrant?: { laneId: string; leaseId: string }) =>
      startHarnessModelBroker({
        box: { kind: "computer", computerId: "c1", projectId: "p1" },
        harnessId: "claude-code",
        modelId: "anthropic/claude-haiku-4.5",
        ...(sessionGrant ? { sessionGrant } : {}),
        bearer: "raw-token",
      });

    const asked = await start({ laneId: "lane-1", leaseId: "lease-1" });
    expect(seenBody.sessionGrant).toEqual({
      harnessSessionId: "lane-1",
      leaseId: "lease-1",
    });
    expect(asked).toMatchObject({
      ok: true,
      sessionGrantOrigin: "https://inspector.example",
    });

    // Not asked: nothing sent, nothing read.
    const unasked = await start();
    expect(seenBody.sessionGrant).toBeUndefined();
    expect(unasked).not.toHaveProperty("sessionGrantOrigin");

    // An older backend names no origin; a non-https one is not trusted.
    for (const value of [undefined, "http://inspector.example", "not a url"]) {
      grantOrigin = value;
      expect(
        await start({ laneId: "lane-1", leaseId: "lease-1" }),
      ).not.toHaveProperty("sessionGrantOrigin");
    }
  });

  it("carries the reasoning effort when the turn has one, and omits it otherwise", async () => {
    const bodies: any[] = [];
    mockFetch((_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({
        ok: true,
        runId: "run_x",
        expiresAt: 1,
        protocol: "openai",
        proxyBaseUrl: "https://proxy/openai",
        delivery: "e2b-network-transform",
      });
    });
    const base = {
      box: { kind: "computer" as const, computerId: "c1", projectId: "p1" },
      harnessId: "codex" as const,
      modelId: "openai/gpt-5",
      bearer: "t",
    };
    await startHarnessModelBroker({ ...base, reasoningEffort: "high" });
    await startHarnessModelBroker(base);
    expect(bodies[0].reasoningEffort).toBe("high");
    expect("reasoningEffort" in bodies[1]).toBe(false);
  });

  it("includes the executionScope in the body when present (guest/swarm path)", async () => {
    let seenBody: any = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        runId: "run_2",
        expiresAt: 456,
        protocol: "anthropic",
        proxyBaseUrl: "https://proxy/anthropic",
        delivery: "e2b-network-transform",
      });
    });
    const scope = {
      kind: "swarm" as const,
      swarmId: "cb_1",
      accessVersion: 3,
      projectId: "p1",
      workspaceId: "ws_1",
    };
    await startHarnessModelBroker({
      box: {
        kind: "computer",
        computerId: "c1",
        projectId: "p1",
        executionScope: scope,
      },
      harnessId: "claude-code",
      modelId: "anthropic/claude-haiku-4.5",
      runId: "run_2",
      bearer: "t",
    });
    expect(seenBody.executionScope).toEqual(scope);
    expect(seenBody.runId).toBe("run_2");
  });

  it("sends sandboxRowId — and NO computerId or projectId — for an ephemeral box", async () => {
    // The backend requires exactly one box binding and re-derives the project
    // (and the org to bill) from the sandbox row's run, so naming a project
    // here would be an input it has to ignore. Pinned because sending both
    // bindings is a 400, and sending a projectId invites someone to start
    // trusting it.
    let seenBody: any = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        runId: "run_e",
        expiresAt: 789,
        protocol: "anthropic",
        proxyBaseUrl: "https://proxy/anthropic",
        delivery: "e2b-network-transform",
      });
    });
    const result = await startHarnessModelBroker({
      box: { kind: "sandbox", sandboxRowId: "sbxrow_1" },
      harnessId: "claude-code",
      modelId: "anthropic/claude-haiku-4.5",
      runId: "run_e",
      bearer: "t",
    });
    expect(seenBody).toEqual({
      sandboxRowId: "sbxrow_1",
      harnessId: "claude-code",
      harnessRuntimeVersion: HARNESS_PINNED_VERSIONS["claude-code"],
      modelId: "anthropic/claude-haiku-4.5",
      runId: "run_e",
    });
    expect(seenBody.computerId).toBeUndefined();
    expect(result.ok).toBe(true);
    // Still no credential in the response, same as the computer path.
    expect(JSON.stringify(result)).not.toMatch(/lease|jti|apiKey/i);
  });

  it("names the pinned harness runtime version the lease is for", async () => {
    // The backend's lease rule reads the same version-keyed evidence table as
    // the inspector's pre-flight, so it has to know which CLI version runs.
    let seenBody: any = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        runId: "run_c",
        expiresAt: 1,
        protocol: "openai",
        proxyBaseUrl: "https://proxy/openai",
        delivery: "e2b-network-transform",
      });
    });
    await startHarnessModelBroker({
      box: { kind: "sandbox", sandboxRowId: "sbxrow_1" },
      harnessId: "codex",
      modelId: "openai/gpt-5.5",
      bearer: "t",
    });
    expect(seenBody.harnessRuntimeVersion).toBe("0.163.0");
    expect(seenBody.harnessRuntimeVersion).toBe(HARNESS_PINNED_VERSIONS.codex);
  });

  it("fails closed on a non-2xx response", async () => {
    mockFetch(() =>
      Response.json({ ok: false, error: "nope" }, { status: 403 })
    );
    const result = await startHarnessModelBroker({
      box: { kind: "computer", computerId: "c1", projectId: "p1" },
      harnessId: "codex",
      modelId: "openai/gpt-5",
      bearer: "t",
    });
    expect(result).toEqual({ ok: false, status: 403, error: "nope" });
  });

  it("fails closed when proxyBaseUrl is missing", async () => {
    mockFetch(() => Response.json({ ok: true, runId: "r" }));
    const result = await startHarnessModelBroker({
      box: { kind: "computer", computerId: "c1", projectId: "p1" },
      harnessId: "claude-code",
      modelId: "anthropic/claude-haiku-4.5",
      bearer: "t",
    });
    expect(result.ok).toBe(false);
  });
});

describe("startLoopbackModelBroker", () => {
  it("names the pinned harness runtime version on a loopback start", async () => {
    let seenBody: any = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({ ok: false }, { status: 503 });
    });
    await startLoopbackModelBroker({
      projectId: "p1",
      harnessId: "claude-code",
      modelId: "anthropic/claude-sonnet-4.5",
      machineId: "m1",
      keyId: "k1",
      bearer: "t",
    });
    expect(seenBody.delivery).toBe("inspector-loopback-gateway");
    expect(seenBody.harnessRuntimeVersion).toBe(
      HARNESS_PINNED_VERSIONS["claude-code"]
    );
  });

  it("carries the reasoning effort on a loopback start", async () => {
    let seenBody: any = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({ ok: false }, { status: 503 });
    });
    await startLoopbackModelBroker({
      projectId: "p1",
      harnessId: "codex",
      modelId: "openai/gpt-5",
      machineId: "m1",
      keyId: "k1",
      reasoningEffort: "medium",
      bearer: "t",
    });
    expect(seenBody.reasoningEffort).toBe("medium");
  });
});

describe("revokeHarnessModelBroker", () => {
  it("POSTs runId and returns ok on success", async () => {
    let seenBody: any = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({ ok: true, revoked: 1, networkCleared: true });
    });
    const result = await revokeHarnessModelBroker({
      runId: "run_1",
      computerId: "c1",
      projectId: "p1",
      bearer: "t",
    });
    expect(seenBody).toEqual({
      projectId: "p1",
      computerId: "c1",
      runId: "run_1",
    });
    expect(result).toEqual({ ok: true, revoked: 1, networkCleared: true });
  });

  it("is best-effort: a non-2xx returns { ok: false } without throwing", async () => {
    mockFetch(() => Response.json({ ok: false }, { status: 500 }));
    const result = await revokeHarnessModelBroker({ runId: "r", bearer: "t" });
    expect(result.ok).toBe(false);
  });
});

describe("harness box reservation", () => {
  const box = { kind: "sandbox" as const, sandboxRowId: "sbxrow_1" };

  it("fails closed when the reservation endpoint is missing", async () => {
    mockFetch(() => Response.json({ ok: false }, { status: 404 }));
    await expect(
      reserveHarnessBox({
        box,
        harnessId: "claude-code",
        modelId: "anthropic/claude-haiku-4.5",
        runId: "run_1",
        bearer: "t",
      })
    ).resolves.toEqual({
      ok: false,
      status: 404,
      error: "Couldn't reserve the computer (404)",
    });
  });

  it("reads a 2xx whose body can't be read as unanswered: the claim may exist", async () => {
    mockFetch(() => new Response("{", { status: 200 }));
    await expect(
      reserveHarnessBox({
        box,
        harnessId: "claude-code",
        modelId: "anthropic/claude-haiku-4.5",
        runId: "run_1",
        bearer: "t",
      })
    ).resolves.toMatchObject({ ok: false, status: 502 });
  });

  it("reserve names the pinned runtime version for every baked harness", async () => {
    const bodies: any[] = [];
    mockFetch((_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, expiresAt: 5 });
    });
    await reserveHarnessBox({
      box,
      harnessId: "codex",
      modelId: "openai/gpt-5.5",
      runId: "run_1",
      bearer: "t",
    });
    await reserveHarnessBox({
      box,
      harnessId: "cursor",
      modelId: "cursor/auto",
      runId: "run_2",
      bearer: "t",
    });
    expect(bodies[0].harnessRuntimeVersion).toBe(HARNESS_PINNED_VERSIONS.codex);
    expect(bodies[1].harnessRuntimeVersion).toBe(
      HARNESS_PINNED_VERSIONS.cursor,
    );
  });

  it("renews the same box claim and returns the new expiry", async () => {
    let seenUrl = "";
    let seenBody: any = {};
    mockFetch((url, init) => {
      seenUrl = url;
      seenBody = JSON.parse(String(init.body));
      return Response.json({ ok: true, expiresAt: 999 });
    });
    await expect(
      renewHarnessBoxReservation({
        box,
        harnessId: "claude-code",
        modelId: "anthropic/claude-haiku-4.5",
        runId: "run_1",
        bearer: "t",
      })
    ).resolves.toEqual({ ok: true, expiresAt: 999 });
    expect(seenUrl).toBe(
      "https://convex.example.com/web/harness/model-broker/reserve/renew"
    );
    expect(seenBody).toEqual({
      sandboxRowId: "sbxrow_1",
      harnessId: "claude-code",
      modelId: "anthropic/claude-haiku-4.5",
      runId: "run_1",
    });
  });

  it("releases with a preparation's outcome; a turn's release sends none", async () => {
    const urls: string[] = [];
    const bodies: unknown[] = [];
    mockFetch((url, init) => {
      urls.push(url);
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    });
    const claim = {
      box,
      harnessId: "claude-code" as const,
      modelId: "anthropic/claude-haiku-4.5",
      runId: "run_1",
      bearer: "t",
    };
    await expect(
      releaseHarnessBoxReservation({ ...claim, outcome: "uncertain" }),
    ).resolves.toEqual({ ok: true });
    await releaseHarnessBoxReservation({ ...claim, outcome: "clean" });
    await releaseHarnessBoxReservation(claim);
    expect(new Set(urls)).toEqual(
      new Set([
        "https://convex.example.com/web/harness/model-broker/reserve/release",
      ]),
    );
    const sent = {
      sandboxRowId: "sbxrow_1",
      harnessId: "claude-code",
      modelId: "anthropic/claude-haiku-4.5",
      runId: "run_1",
    };
    expect(bodies).toEqual([
      { ...sent, outcome: "uncertain" },
      { ...sent, outcome: "clean" },
      sent,
    ]);
  });
});

describe("org-key leases", () => {
  const orgSelection = {
    source: "org" as const,
    modelId: "anthropic/claude-sonnet-4.5",
    connectionRef: { kind: "orgProvider" as const, id: "conn_1" },
  };
  const orgStartResponse = {
    ok: true,
    runId: "run_org",
    expiresAt: 123,
    protocol: "anthropic",
    proxyBaseUrl: "https://proxy/anthropic",
    delivery: "e2b-network-transform",
    credentialSource: "org",
    upstreamProfile: "anthropic-native",
    upstreamModelId: "claude-sonnet-4-5",
    credentialRevision: "0123456789abcdef",
  };

  it.each([
    ["run_org", "handle", undefined],
    ["run_org", undefined, undefined],
    ["run_org", " ", undefined],
    ["other", "handle", undefined],
  ])("never opts an organization key into inventory (%s, %s)", async (runId, handle, expected) => {
    const claudeCapture = { sessionId: "session", turnId: "turn" };
    mockFetch((_url, init) => {
      expect(JSON.parse(String(init.body))).not.toHaveProperty("claudeCapture");
      expect(new Headers(init.headers).has("x-mcpjam-claude-proof")).toBe(false);
      return Response.json({ ...orgStartResponse, runId, claudeCaptureHandle: handle });
    });
    const result = await startHarnessModelBroker({
      box: { kind: "sandbox", sandboxRowId: "sbxrow_1" },
      harnessId: "claude-code",
      modelId: orgSelection.modelId,
      modelSelection: orgSelection,
      bearer: "fixture",
      runId: "run_org",
      claudeCapture,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.claudeCaptureHandle).toBe(expected);
  });

  it("carries the org selection and the prepared revision, and returns the confirmed binding", async () => {
    let seenBody: Record<string, unknown> = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json(orgStartResponse);
    });
    const result = await startHarnessModelBroker({
      box: { kind: "computer", computerId: "c1", projectId: "p1" },
      harnessId: "claude-code",
      modelId: orgSelection.modelId,
      modelSelection: orgSelection as never,
      expectedCredentialRevision: "0123456789abcdef",
      bearer: "t",
    });
    expect(seenBody.modelSelection).toEqual(orgSelection);
    expect(seenBody.expectedCredentialRevision).toBe("0123456789abcdef");
    expect(result).toMatchObject({
      ok: true,
      orgUpstream: {
        credentialSource: "org",
        profile: "anthropic-native",
        nativeModelId: "claude-sonnet-4-5",
        credentialRevision: "0123456789abcdef",
      },
    });
    // Still never a key or a lease in the result.
    expect(JSON.stringify(result)).not.toMatch(/lease|jti|apiKey/i);
  });

  it("a hosted start carries its requested choice without a credential revision", async () => {
    let seenBody: Record<string, unknown> = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({
        ...orgStartResponse,
        credentialSource: undefined,
      });
    });
    const result = await startHarnessModelBroker({
      box: { kind: "computer", computerId: "c1", projectId: "p1" },
      harnessId: "claude-code",
      modelId: "anthropic/claude-haiku-4.5",
      modelSelection: {
        source: "hosted",
        modelId: "anthropic/claude-haiku-4.5",
      } as never,
      expectedCredentialRevision: "ignored",
      bearer: "t",
    });
    expect(seenBody).toEqual({
      projectId: "p1",
      computerId: "c1",
      harnessId: "claude-code",
      harnessRuntimeVersion: HARNESS_PINNED_VERSIONS["claude-code"],
      modelId: "anthropic/claude-haiku-4.5",
      modelSelection: { source: "hosted", modelId: "anthropic/claude-haiku-4.5" },
    });
    expect(result.ok && "orgUpstream" in result).toBe(false);
  });

  it("revokes and fails when an org start comes back without confirming the binding (an older backend)", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    mockFetch((url, init) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/start")) {
        // Minted on MCPJam's key: no credentialSource in the echo.
        const {
          credentialSource,
          upstreamProfile,
          upstreamModelId,
          credentialRevision,
          ...hosted
        } = orgStartResponse;
        return Response.json(hosted);
      }
      return Response.json({ ok: true });
    });
    const result = await startHarnessModelBroker({
      box: { kind: "computer", computerId: "c1", projectId: "p1" },
      harnessId: "claude-code",
      modelId: orgSelection.modelId,
      modelSelection: orgSelection as never,
      bearer: "t",
    });
    expect(result).toMatchObject({ ok: false, code: ORG_BINDING_UNCONFIRMED });
    const revoke = calls.find((c) => c.url.endsWith("/revoke"));
    expect(revoke?.body).toMatchObject({ runId: "run_org" });
  });

  it("the loopback start carries the selection and applies the same guard", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    mockFetch((url, init) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/revoke")) return Response.json({ ok: true });
      return Response.json({
        ok: true,
        runId: "run_lb",
        expiresAt: 1,
        protocol: "openai",
        proxyBaseUrl: "https://proxy/openai",
        delivery: "inspector-loopback-gateway",
        lease: "lease-token",
      });
    });
    const result = await startLoopbackModelBroker({
      projectId: "p1",
      harnessId: "codex",
      modelId: "openai/gpt-5",
      modelSelection: {
        source: "org",
        modelId: "openai/gpt-5",
        connectionRef: { kind: "orgProvider", id: "conn_2" },
      } as never,
      machineId: "m1",
      keyId: "k1",
      bearer: "t",
    });
    expect(calls[0]!.body.modelSelection).toMatchObject({
      source: "org",
      connectionRef: { id: "conn_2" },
    });
    expect(result).toMatchObject({ ok: false, code: ORG_BINDING_UNCONFIRMED });
    expect(calls.some((c) => c.url.endsWith("/revoke"))).toBe(true);
  });

  it("reserve sends the org selection and returns the revision it prepared", async () => {
    let seenBody: Record<string, unknown> = {};
    mockFetch((_url, init) => {
      seenBody = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        expiresAt: 5,
        credentialRevision: "fedcba9876543210",
      });
    });
    const result = await reserveHarnessBox({
      box: { kind: "sandbox", sandboxRowId: "sbxrow_1" },
      harnessId: "claude-code",
      modelId: orgSelection.modelId,
      modelSelection: orgSelection as never,
      runId: "run_1",
      bearer: "t",
    });
    expect(seenBody.modelSelection).toEqual(orgSelection);
    expect(result).toMatchObject({
      ok: true,
      credentialRevision: "fedcba9876543210",
    });
  });
});

describe("orgLeaseUpstreamFrom", () => {
  it("accepts only a complete org echo", () => {
    expect(
      orgLeaseUpstreamFrom({
        credentialSource: "org",
        upstreamProfile: "openai-native",
        upstreamModelId: "gpt-5",
        credentialRevision: "abc",
      }),
    ).toEqual({
      credentialSource: "org",
      profile: "openai-native",
      nativeModelId: "gpt-5",
      credentialRevision: "abc",
    });
    const complete = {
      credentialSource: "org",
      upstreamProfile: "anthropic-native",
      upstreamModelId: "claude-sonnet-4-5",
      credentialRevision: "a",
    };
    for (const partial of [
      null,
      {},
      { credentialSource: "platform" },
      { ...complete, upstreamProfile: "gateway" },
      { ...complete, credentialRevision: undefined },
      { ...complete, credentialRevision: "" },
      { ...complete, upstreamModelId: undefined },
      // A Gateway spelling is not a native id.
      { ...complete, upstreamModelId: "anthropic/claude-sonnet-4.5" },
    ]) {
      expect(orgLeaseUpstreamFrom(partial)).toBeNull();
    }
  });

  it("accepts a gateway lease's own model name, slash included, on org-gateway only", () => {
    // The backend's echo for a gateway lease: the protocol as the provider
    // key, the gateway's model name, a 16-hex revision.
    const gateway = {
      credentialSource: "org",
      upstreamProfile: "org-gateway",
      upstreamProviderKey: "anthropic",
      upstreamModelId: "anthropic/claude-haiku-4-5",
      credentialRevision: "0123456789abcdef",
    };
    expect(orgLeaseUpstreamFrom(gateway)).toEqual({
      credentialSource: "org",
      profile: "org-gateway",
      nativeModelId: "anthropic/claude-haiku-4-5",
      credentialRevision: "0123456789abcdef",
    });
    expect(
      orgLeaseUpstreamFrom({ ...gateway, upstreamModelId: "house-model" }),
    ).toMatchObject({ profile: "org-gateway", nativeModelId: "house-model" });
    for (const upstreamProfile of ["anthropic-native", "openai-native"]) {
      expect(orgLeaseUpstreamFrom({ ...gateway, upstreamProfile })).toBeNull();
    }
  });
});

describe("readHarnessLeaseRefusal", () => {
  it("POSTs the run id and returns the proxy's recorded refusal", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    mockFetch((url, init) => {
      seenUrl = url;
      seenBody = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        refusal: { reason: "byok_credential_rejected", at: 123 },
      });
    });
    await expect(
      readHarnessLeaseRefusal({ runId: "run_1", bearer: "t" }),
    ).resolves.toEqual({ reason: "byok_credential_rejected", at: 123 });
    expect(seenUrl).toBe(
      "https://convex.example.com/web/harness/model-broker/refusal",
    );
    expect(seenBody).toEqual({ runId: "run_1" });
  });

  it("is undefined when nothing was refused, the endpoint fails, or the network does", async () => {
    mockFetch(() => Response.json({ ok: true }));
    await expect(
      readHarnessLeaseRefusal({ runId: "r", bearer: "t" }),
    ).resolves.toBeUndefined();
    mockFetch(() => Response.json({ ok: false }, { status: 404 }));
    await expect(
      readHarnessLeaseRefusal({ runId: "r", bearer: "t" }),
    ).resolves.toBeUndefined();
    mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    await expect(
      readHarnessLeaseRefusal({ runId: "r", bearer: "t" }),
    ).resolves.toBeUndefined();
  });
});
