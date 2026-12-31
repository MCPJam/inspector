/**
 * The MCPJam-hosted rail and the no-upload guarantee, through the PRODUCTION
 * model factory: `runSuiteFile` itself, no injected model.
 *
 * Only the platform is stubbed — lease mint/revoke and the model proxy
 * answer from canned responses — while MCP traffic reaches a real loopback
 * server. What is asserted is what left the process: which endpoints were
 * called, with which credentials and headers, and that nothing ever reached
 * an eval-results or artifact-ingestion endpoint.
 */
import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSuiteFile } from "../src/suite-file-run/run-suite-file.js";
import * as telemetry from "../src/telemetry.js";
import { SuiteFileRunError } from "../src/suite-file-run/errors.js";
import {
  servePolicyTargetFixture,
  type PolicyTargetFixture,
} from "./support/policy-target-fixture.js";

const PLATFORM = "https://platform.example.com";
const PROXY = "https://proxy.example.com/web/harness/model-proxy/anthropic";

const proxy = new URL(PROXY);
function isProxyRequest(url: string): boolean {
  const target = new URL(url);
  return (
    target.origin === proxy.origin &&
    (target.pathname === proxy.pathname ||
      target.pathname.startsWith(proxy.pathname + "/"))
  );
}

let fixture: PolicyTargetFixture;
const realFetch = globalThis.fetch;

type Sent = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
};

function stubPlatform(
  options: {
    refuseMint?: { status: number; body: unknown };
    /** The model proxy's answer to every generation, instead of a reply. */
    refuseGeneration?: { status: number; body: unknown };
  } = {}
): Sent[] {
  const sent: Sent[] = [];
  let mints = 0;
  let generations = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : undefined;
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (new URL(url).origin === new URL(fixture.url).origin)
        return realFetch(input, init);
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? request?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const body =
        typeof init?.body === "string"
          ? init.body
          : request
            ? await request.clone().text()
            : "";
      sent.push({
        url,
        method: init?.method ?? request?.method ?? "GET",
        headers,
        body,
      });
      if (url.endsWith("/model-leases")) {
        if (options.refuseMint) {
          return Response.json(options.refuseMint.body, {
            status: options.refuseMint.status,
          });
        }
        mints += 1;
        return Response.json({
          lease: `lease_${mints}`,
          protocol: "anthropic",
          proxyBaseUrl: PROXY,
          expiresAt: Date.now() + 30 * 60_000,
          runId: `run_${mints}`,
        });
      }
      if (url.endsWith("/model-leases/revoke"))
        return Response.json({ ok: true, revoked: 1 });
      if (isProxyRequest(url)) {
        generations += 1;
        if (options.refuseGeneration) {
          return Response.json(options.refuseGeneration.body, {
            status: options.refuseGeneration.status,
          });
        }
        const toolTurn = !body.includes("tool_result");
        return Response.json({
          id: `msg_${generations}`,
          type: "message",
          role: "assistant",
          model: "anthropic/claude-haiku-4.5",
          content: toolTurn
            ? [
                {
                  type: "tool_use",
                  id: `toolu_${generations}`,
                  name: "read_note",
                  input: { id: "7" },
                },
              ]
            : [{ type: "text", text: "The note says buy milk." }],
          stop_reason: toolTurn ? "tool_use" : "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 3, output_tokens: 4 },
        });
      }
      return new Response("unexpected endpoint", { status: 599 });
    })
  );
  return sent;
}

const SUITE = `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_platform
  name: platform rail
target:
  servers:
    - name: notes
defaults:
  judge:
    enabled: false
  model: anthropic/claude-haiku-4.5
  iterations: 2
  passThreshold: 1
  validity: {}
cases:
  - id: c_read
    title: reads the note
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 7
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: read_note
`;

beforeEach(async () => {
  fixture = await servePolicyTargetFixture();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fixture.close();
});

describe("MCPJam-hosted inference", () => {
  it("counts one sdk_run_completed per suite file, not one per case or iteration", async () => {
    stubPlatform();
    const outcomes: string[] = [];
    const start = vi
      .spyOn(telemetry, "startSdkRunTelemetry")
      .mockImplementation(() => ({
        finish: async (outcome) => {
          outcomes.push(outcome);
        },
      }));
    const result = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "auto",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok",
        }),
      },
    });
    expect(result.verdict).toBe("passed");
    expect(fixture.calls.read_note).toBe(2);
    expect(start.mock.calls).toEqual([["suite_file"]]);
    expect(outcomes[0]).toBe("passed");
    start.mockRestore();
  });

  it("sends only the anonymous suite outcome unless opted out or counted by the CLI", async () => {
    const { saw } = await checkProperty(
      async (draw) => {
        const result = draw.pick([
          "passed",
          "failed",
          "errored",
          "aborted",
          "inconclusive",
          "notEstablished",
        ]);
        const outcome =
          result === "inconclusive" || result === "notEstablished"
            ? "failed"
            : result;
        const cli = draw.pick([false, true]);
        const [dnt, disabled] = draw.pick([
          [undefined, undefined],
          ["1", undefined],
          ["true", undefined],
          [undefined, "1"],
          [undefined, "true"],
        ] as const);
        const sent = stubPlatform({
          refuseGeneration:
            result === "inconclusive" || result === "notEstablished"
              ? {
                  status: result === "inconclusive" ? 400 : 402,
                  body: { error: "PRIVATE_SENTINEL" },
                }
              : undefined,
        });
        vi.stubEnv("DO_NOT_TRACK", dnt);
        vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", disabled);
        vi.stubEnv("MCPJAM_CI_AUTODETECT", "true");
        vi.stubEnv("GITHUB_ACTIONS", "true");
        vi.stubEnv("GITHUB_REPOSITORY", "PRIVATE_SENTINEL/repo");
        const source =
          outcome === "errored"
            ? "PRIVATE_SENTINEL: ["
            : result === "failed"
              ? SUITE.replace("toolCalledAtLeastOnce", "toolNeverCalled")
              : SUITE;
        const run = runSuiteFile(source, {
          surface: cli ? "cli" : undefined,
          signal: outcome === "aborted" ? AbortSignal.abort() : undefined,
          servers: { notes: { config: { url: fixture.url } } },
          inference: {
            resolveMcpjam: async () => ({
              baseUrl: PLATFORM,
              projectId: "proj_123",
              getAuth: async () => "PRIVATE_SENTINEL",
            }),
          },
        });
        if (outcome === "errored" || outcome === "aborted") {
          await expect(run).rejects.toMatchObject({
            code: outcome === "errored" ? "SUITE_FILE_INVALID" : "CANCELLED",
          });
        } else {
          expect((await run).verdict).toBe(result);
        }

        const external = sent.filter(
          ({ url }) => new URL(url).origin !== PLATFORM && !isProxyRequest(url)
        );
        if (cli || dnt || disabled) {
          expect(external.length).toBe(0);
          draw.saw("suppressed");
          return;
        }
        expect(external.length).toBe(1);
        const [request] = external;
        expect(request.url).toBe("https://us.i.posthog.com/batch/");
        expect(request.method).toBe("POST");
        expect(request.headers).toEqual({ "content-type": "application/json" });
        const payload = JSON.parse(request.body);
        expect(Object.keys(payload).sort()).toEqual(["api_key", "batch"]);
        expect(typeof payload.api_key).toBe("string");
        expect(payload.batch).toEqual([
          {
            event: "sdk_run_completed",
            distinct_id: "anonymous",
            timestamp: expect.stringMatching(/^\d{4}-.*Z$/),
            properties: {
              entry_point: "suite_file",
              outcome,
              duration_ms: expect.any(Number),
              is_ci: true,
              sdk_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
              sdk_language: "typescript",
              $insert_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
              $geoip_disable: true,
              $process_person_profile: false,
            },
          },
        ]);
        expect(request.body.includes("PRIVATE_SENTINEL")).toBe(false);
        draw.saw(outcome);
      },
      { everyCase: true, maxCases: 60 }
    );
    expect(saw).toEqual({
      passed: 1,
      failed: 3,
      errored: 1,
      aborted: 1,
      suppressed: 54,
    });
  }, 30_000);

  it("pre-mints one lease, sends the refreshed bearer and headers to the platform only, and revokes", async () => {
    const sent = stubPlatform();
    let reads = 0;
    const result = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "auto",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => `tok_${++reads}`,
          headers: { "x-mcpjam-client": "cli-test" },
        }),
      },
    });
    expect(result.verdict).toBe("passed");
    expect(result.cases[0]!.rail).toBe("mcpjam");
    expect(fixture.calls.read_note).toBe(2);

    const mints = sent.filter((entry) => entry.url.endsWith("/model-leases"));
    expect(mints).toHaveLength(1);
    expect(mints[0]!.url).toBe(
      `${PLATFORM}/api/v1/projects/proj_123/model-leases`
    );
    expect(mints[0]!.headers.authorization).toMatch(/^Bearer tok_\d+$/);
    expect(mints[0]!.headers["x-mcpjam-client"]).toBe("cli-test");

    const proxied = sent.filter((entry) => isProxyRequest(entry.url));
    expect(proxied.length).toBeGreaterThanOrEqual(4);
    for (const request of proxied) {
      expect(request.headers["x-mcpjam-harness-lease"]).toBe("lease_1");
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers["x-mcpjam-client"]).toBeUndefined();
      expect(JSON.stringify(request)).not.toMatch(/tok_\d/);
    }
    expect(
      sent.filter((entry) => entry.url.endsWith("/model-leases/revoke"))
    ).toHaveLength(1);
    // Only the lease API and the proxy: nothing else left the process.
    for (const entry of sent) {
      expect(
        isProxyRequest(entry.url) ||
          entry.url === `${PLATFORM}/api/v1/projects/proj_123/model-leases` ||
          entry.url ===
            `${PLATFORM}/api/v1/projects/proj_123/model-leases/revoke`
      ).toBe(true);
    }
    // Nothing secret in the result.
    expect(JSON.stringify(result)).not.toMatch(/tok_\d|lease_\d|run_\d/);
  });

  it("stops on the proxy's prose-only spend refusal (a 429) as billing, not a rate limit", async () => {
    const sent = stubPlatform({
      refuseGeneration: {
        status: 429,
        body: { ok: false, error: "Spending limit reached" },
      },
    });
    const result = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "auto",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok_1",
        }),
      },
    });
    expect(result.termination).toBe("stopped");
    expect(result.verdict).toBe("notEstablished");
    expect(result.issues.map((issue) => issue.code)).toContain(
      "BILLING_REFUSED"
    );
    const [refused, rest] = result.cases[0]!.iterations;
    expect(refused!.status).toBe("failed");
    expect(refused!.refusal).toBe("billing");
    expect(refused!.error).toContain("Spending limit reached");
    // The second iteration was never run against a proxy that keeps refusing.
    expect(rest!.status).not.toBe("failed");
    expect(
      sent.filter((entry) => isProxyRequest(entry.url)).length
    ).toBeLessThanOrEqual(1);
  });

  it("refuses a billing refusal at mint — before any model or tool call — and releases resources", async () => {
    const sent = stubPlatform({
      refuseMint: {
        status: 403,
        body: {
          code: "FORBIDDEN",
          message: "Free tier",
          details: { code: "free_tier_model_restricted" },
        },
      },
    });
    const error = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "mcpjam",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok",
        }),
      },
    }).catch((caught) => caught);
    expect(error).toBeInstanceOf(SuiteFileRunError);
    expect(error).toMatchObject({
      code: "BILLING_REFUSED",
      category: "billing",
      phase: "setup",
    });
    expect(fixture.calls.read_note).toBe(0);
    expect(sent.some((entry) => isProxyRequest(entry.url))).toBe(false);
  });

  it("refuses the organization's own-keys policy at mint as unsupported, never as credentials", async () => {
    const sent = stubPlatform({
      refuseMint: {
        status: 403,
        body: {
          ok: false,
          code: "org_keys_required",
          error:
            "This organization requires its own provider keys for AI features.",
          remediation: "choose_org_model",
        },
      },
    });
    const error = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "mcpjam",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok",
        }),
      },
    }).catch((caught) => caught);
    expect(error).toBeInstanceOf(SuiteFileRunError);
    expect(error).toMatchObject({
      code: "AI_POLICY_REFUSED",
      category: "unsupported",
      phase: "setup",
    });
    expect((error as Error).message).toMatch(
      /requires its own provider keys[\s\S]*Choose a model from an organization provider/
    );
    expect(fixture.calls.read_note).toBe(0);
    expect(sent.some((entry) => isProxyRequest(entry.url))).toBe(false);
  });

  it("stops on the proxy's 409 policy refusal as orgPolicy", async () => {
    stubPlatform({
      refuseGeneration: {
        status: 409,
        body: {
          ok: false,
          code: "org_keys_required",
          error:
            "This organization requires its own provider keys for AI features.",
        },
      },
    });
    const result = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "auto",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok_1",
        }),
      },
    });
    expect(result.termination).toBe("stopped");
    expect(result.issues.map((issue) => issue.code)).toContain(
      "AI_POLICY_REFUSED"
    );
    expect(result.issues.map((issue) => issue.code)).not.toContain(
      "CREDENTIALS_REJECTED"
    );
    const [refused] = result.cases[0]!.iterations;
    expect(refused!.status).toBe("failed");
    expect(refused!.refusal).toBe("orgPolicy");
    expect(refused!.error).toMatch(/requires its own provider keys/);
  });

  it("names the organization's provider, not MCPJam, when that provider rejected the key", async () => {
    stubPlatform({
      refuseGeneration: {
        status: 409,
        body: {
          ok: false,
          code: "provider_auth_failed",
          error: "The organization's provider rejected its API key.",
        },
      },
    });
    const result = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "auto",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok_1",
        }),
      },
    });
    expect(result.termination).toBe("stopped");
    const issue = result.issues.find(
      (entry) => entry.code === "AI_POLICY_REFUSED"
    );
    expect(issue?.message).toMatch(/rejected its API key/);
    expect(issue?.message).toMatch(/Ask an organization admin/);
    expect(issue?.message).not.toMatch(/MCPJam-provided/);
    const [refused] = result.cases[0]!.iterations;
    expect(refused!.refusal).toBe("orgPolicy");
    expect(refused!.error).toMatch(/rejected its API key/);
    expect(refused!.error).not.toMatch(/MCPJam-provided/);
  });

  it("refuses rejected platform credentials at mint as credentials", async () => {
    stubPlatform({
      refuseMint: {
        status: 401,
        body: { code: "UNAUTHORIZED", message: "bad token" },
      },
    });
    const error = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "mcpjam",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok",
        }),
      },
    }).catch((caught) => caught);
    expect(error).toMatchObject({
      code: "CREDENTIALS_REJECTED",
      category: "credentials",
    });
  });

  it("refuses an API base that already carries /api/v1, and the default project sentinel", async () => {
    stubPlatform();
    for (const connection of [
      { baseUrl: `${PLATFORM}/api/v1`, projectId: "proj_123" },
      { baseUrl: PLATFORM, projectId: "default" },
    ]) {
      const error = await runSuiteFile(SUITE, {
        servers: { notes: { config: { url: fixture.url } } },
        inference: {
          mode: "mcpjam",
          resolveMcpjam: async () => ({
            ...connection,
            getAuth: async () => "tok",
          }),
        },
      }).catch((caught) => caught);
      expect(error).toMatchObject({
        code: "OPTIONS_INVALID",
        category: "usage",
      });
    }
  });

  it("never lets a platform header's credential through a refusal that quotes it", async () => {
    stubPlatform({
      refuseMint: {
        status: 403,
        body: {
          code: "FORBIDDEN",
          message: "header value hdr_auth_value9 was rejected",
        },
      },
    });
    const error = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "mcpjam",
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok_1",
          headers: {
            "x-mcpjam-client": "cli-test",
            "x-mcpjam-auth": "hdr_auth_value9",
          },
        }),
      },
    }).catch((caught: SuiteFileRunError) => caught);
    expect(error).toBeInstanceOf(SuiteFileRunError);
    const text = `${error.message} ${JSON.stringify(error.details)}`;
    expect(text).not.toContain("hdr_auth_value9");
  });

  it("bounds the platform resolve by the setup deadline, and aborts the work in flight", async () => {
    stubPlatform();
    let seen: AbortSignal | undefined;
    const error = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "mcpjam",
        resolveMcpjam: (signal) => {
          seen = signal;
          return new Promise(() => {});
        },
      },
      setupTimeoutMs: 50,
    }).catch((caught) => caught);
    expect(error).toBeInstanceOf(SuiteFileRunError);
    expect(error).toMatchObject({ code: "SETUP_TIMEOUT", category: "setup" });
    expect(seen?.aborted).toBe(true);
  });

  it("refuses a plain-HTTP platform origin before sending the credential to it", async () => {
    const sent = stubPlatform();
    const error = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        mode: "mcpjam",
        resolveMcpjam: async () => ({
          baseUrl: "http://platform.example.com",
          projectId: "proj_123",
          getAuth: async () => "tok_1",
        }),
      },
    }).catch((caught) => caught);
    expect(error).toMatchObject({ code: "OPTIONS_INVALID", category: "usage" });
    expect((error as Error).message).toContain("https://");
    expect(sent).toEqual([]);
  });

  it("never resolves the platform on a BYOK-only run", async () => {
    stubPlatform();
    const resolveMcpjam = vi.fn();
    const error = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: { mode: "byok", providerKeys: {}, resolveMcpjam },
    }).catch((caught) => caught);
    expect(error).toMatchObject({ code: "CREDENTIALS_MISSING" });
    expect(resolveMcpjam).not.toHaveBeenCalled();
  });
});

describe("no upload, ever", () => {
  it("sends nothing to eval-result or artifact endpoints even with MCPJAM_API_KEY set", async () => {
    vi.stubEnv("MCPJAM_API_KEY", "sk_mcpjam_should_never_be_used");
    vi.stubEnv("MCPJAM_BASE_URL", "https://platform.example.com");
    const sent = stubPlatform();
    const result = await runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok",
        }),
      },
    });
    expect(result.report.metadata.upload.requested).toBe(false);
    for (const entry of sent) {
      expect(entry.url).not.toMatch(
        /sdk-evals|eval-results|artifacts|evals\/runs|reportEval/i
      );
      expect(JSON.stringify(entry.headers)).not.toContain(
        "sk_mcpjam_should_never_be_used"
      );
    }
  });

  it("queues no upload when the run is cancelled", async () => {
    vi.stubEnv("MCPJAM_API_KEY", "sk_mcpjam_should_never_be_used");
    const sent = stubPlatform();
    const controller = new AbortController();
    const pending = runSuiteFile(SUITE, {
      servers: { notes: { config: { url: fixture.url } } },
      inference: {
        resolveMcpjam: async () => ({
          baseUrl: PLATFORM,
          projectId: "proj_123",
          getAuth: async () => "tok",
        }),
      },
      signal: controller.signal,
      onProgress: (event) => {
        if (event.type === "caseStart") controller.abort(new Error("stop"));
      },
    });
    const result = await pending;
    expect(result.termination).toBe("aborted");
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (const entry of sent) {
      expect(entry.url).not.toMatch(
        /sdk-evals|eval-results|artifacts|evals\/runs/i
      );
    }
  });
});
