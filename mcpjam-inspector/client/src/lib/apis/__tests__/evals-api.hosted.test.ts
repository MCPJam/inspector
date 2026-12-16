import { beforeEach, describe, expect, it, vi } from "vitest";
import { journeyRunSelection } from "@/lib/evals/journey-run-selection";
import { createFetchResponse } from "@/test";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";

const authFetchMock = vi.fn();
const listHostedToolsMock = vi.fn();
const buildServerBatchRequestMock = vi.fn();

vi.mock("@/lib/config", () => ({
  HOSTED_MODE: true,
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: (...args: unknown[]) => authFetchMock(...args),
}));

vi.mock("@/lib/apis/web/tools-api", () => ({
  listHostedTools: (...args: unknown[]) => listHostedToolsMock(...args),
}));

vi.mock("@/lib/apis/web/context", () => ({
  buildServerBatchRequest: (...args: unknown[]) =>
    buildServerBatchRequestMock(...args),
}));

import {
  generateEvalTests,
  generateNegativeEvalTests,
  listEvalTools,
  runEvals,
  runPinnedJourney,
  runEvalTestCase,
  streamEvalTestCase,
} from "../evals-api";
import { getBillingErrorMessage } from "@/lib/billing-entitlements";

describe("evals-api hosted mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildServerBatchRequestMock.mockImplementation((serverNames: string[]) => {
      const serverIds = serverNames.map((serverName) =>
        serverName === "Server A"
          ? "srv_a"
          : serverName === "Server B"
          ? "srv_b"
          : serverName
      );

      return {
        projectId: "project-1",
        serverIds,
        clientCapabilities: { sampling: true },
      };
    });
    authFetchMock.mockResolvedValue(createFetchResponse({ success: true }));
    useMCPJamLimitDialogStore.setState({
      authStatus: "guest",
      hasPendingLimit: false,
      outOfCreditsHit: false,
      outOfCreditsOrganizationId: null,
      isOpen: false,
      intent: null,
      organizationId: null,
      pendingInput: null,
    });
  });

  it("uses /api/web/evals/run and preserves original suite server names", async () => {
    await runEvals({
      projectId: "project-1",
      suiteName: "Hosted Suite",
      tests: [{ title: "Test", query: "Hello", runs: 1 }],
      serverIds: ["Server A", "Server B"],
      convexAuthToken: "convex-token",
    });

    expect(buildServerBatchRequestMock).toHaveBeenCalledWith([
      "Server A",
      "Server B",
    ]);
    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/run",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["srv_a", "srv_b"],
      storageServerIds: ["Server A", "Server B"],
    });
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it.each([
    { mockId: "mock-1", mockVersion: 4 },
    { reference: { serverId: "reference-1", version: "echo-add-v1" } },
  ])("launches the exact reviewed target and grading with the strict hosted body (%j)", async (target) => {
    const selection = journeyRunSelection("suite-1", "env-a", "case-1", "r1");
    const capability = {
      available: true,
      goalCompletion: { role: "advisory", threshold: 0.73 },
      ...target,
    } as const;
    authFetchMock.mockResolvedValue(
      createFetchResponse({ success: true, suiteId: "suite-1", runId: "run-1" }, 202),
    );

    await expect(runPinnedJourney("project-1", selection, "click-1", capability)).resolves.toBe("run-1");

    expect(authFetchMock).toHaveBeenCalledTimes(1);
    const [route, request] = authFetchMock.mock.calls[0];
    expect(route).toBe("/api/web/evals/run");
    expect(JSON.parse(request.body)).toStrictEqual({
      ...selection,
      projectId: "project-1",
      tests: [],
      suiteRerun: true,
      idempotencyKey: "click-1",
      reviewedCapability: capability,
    });
    expect(buildServerBatchRequestMock).not.toHaveBeenCalled();
  });

  it("retains the typed response to review again after capability drift", async () => {
    const selection = journeyRunSelection("suite-1", "env-a", "case-1", "r1");
    authFetchMock.mockResolvedValue(createFetchResponse({
      code: "JOURNEY_STALE_PIN",
      details: { reason: "JOURNEY_CAPABILITY_CHANGED" },
      message: "Journey target or grading changed.",
    }, 409));

    await expect(runPinnedJourney("project-1", selection, "click-1", {
      available: true,
      mockId: "mock-1",
      mockVersion: 4,
      goalCompletion: { role: "required", threshold: 0.8 },
    })).rejects.toMatchObject({
      code: "JOURNEY_STALE_PIN",
      reason: "JOURNEY_CAPABILITY_CHANGED",
    });
  });

  it("sends an ordinary one-case environment run with one iteration", async () => {
    const selection = {
      projectId: "project-1",
      suiteId: "suite-1",
      environmentId: "env-a",
      caseIds: ["case-1"],
      iterationOverride: 1,
      suiteRerun: true,
    };
    authFetchMock.mockResolvedValue(
      createFetchResponse({ success: true, runId: "run-1" }, 202),
    );

    await expect(
      runEvals({ ...selection, tests: [{ testCaseId: "case-1" }], serverIds: [] }),
    ).resolves.toMatchObject({ runId: "run-1" });

    expect(authFetchMock).toHaveBeenCalledTimes(1);
    const [route, request] = authFetchMock.mock.calls[0];
    expect(route).toBe("/api/web/evals/run");
    const body = JSON.parse(request.body);
    expect(body).toMatchObject(selection);
    expect(body).not.toHaveProperty("scenarioSelection");
  });

  it.each([
    [403, "JOURNEY_ACCESS_DENIED", "You no longer have access to this Journey."],
    [
      409,
      "JOURNEY_STALE_PIN",
      "Refresh the Benchmark and select the Journey revision again.",
    ],
    [
      409,
      "JOURNEY_REQUIRED_JUDGE_UNAVAILABLE",
      "Choose an environment with the required judge available.",
    ],
  ])("preserves a hosted launch refusal (%i %s)", async (status, code, message) => {
    authFetchMock.mockResolvedValue(
      createFetchResponse({ code, message }, status),
    );

    await expect(
      runEvals({
        projectId: "project-1",
        suiteId: "suite-1",
        environmentId: "env-a",
        caseIds: ["case-1"],
        iterationOverride: 1,
        suiteRerun: true,
        tests: [{ testCaseId: "case-1" }],
        serverIds: [],
      }),
    ).rejects.toMatchObject({ code, message });

    expect(authFetchMock).toHaveBeenCalledTimes(1);
  });

  it("posts guest full-suite runs through the unified hosted payload", async () => {
    await runEvals({
      projectId: "guest-project",
      suiteName: "Guest Suite",
      tests: [],
      serverIds: ["Guest Server"],
      convexAuthToken: "guest-convex-token",
    });

    expect(buildServerBatchRequestMock).toHaveBeenCalledWith(["Guest Server"]);
    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/run",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["Guest Server"],
      storageServerIds: ["Guest Server"],
      suiteName: "Guest Suite",
    });
    expect(body).not.toHaveProperty("serverUrl");
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it("uses /api/web/evals/generate-tests for hosted test generation", async () => {
    await generateEvalTests({
      projectId: "project-1",
      serverIds: ["Server A"],
      convexAuthToken: "convex-token",
    });

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/generate-tests",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["srv_a"],
    });
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it("uses /api/web/evals/generate-negative-tests for hosted negative generation", async () => {
    await generateNegativeEvalTests({
      projectId: "project-1",
      serverIds: ["Server A"],
      convexAuthToken: "convex-token",
    });

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/generate-negative-tests",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["srv_a"],
    });
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it("uses /api/web/evals/run-test-case for hosted quick runs", async () => {
    await runEvalTestCase({
      projectId: "project-1",
      testCaseId: "test-case-1",
      model: "openai/gpt-5-mini",
      provider: "openai",
      serverIds: ["Server A"],
      convexAuthToken: "convex-token",
    });

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/run-test-case",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["srv_a"],
      testCaseId: "test-case-1",
      model: "openai/gpt-5-mini",
      provider: "openai",
    });
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it("opens the mcpjam-limit dialog for hosted non-stream API limit failures", async () => {
    authFetchMock.mockResolvedValueOnce(
      createFetchResponse(
        {
          code: "mcpjam_rate_limit",
          error: "Daily usage limit reached.",
        },
        429
      )
    );

    await expect(
      runEvalTestCase({
        projectId: "workspace-1",
        testCaseId: "test-case-1",
        model: "openai/gpt-5-mini",
        provider: "openai",
        serverIds: ["Server A"],
        convexAuthToken: "convex-token",
      })
    ).rejects.toThrow("Daily usage limit reached.");

    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);
  });

  it("opens the topup-intent dialog for signed-in user_rate_limit failures", async () => {
    useMCPJamLimitDialogStore.setState({
      authStatus: "signedIn",
      hasPendingLimit: false,
      outOfCreditsHit: false,
      outOfCreditsOrganizationId: null,
      isOpen: false,
      intent: null,
      organizationId: null,
      pendingInput: null,
    });
    authFetchMock.mockResolvedValueOnce(
      createFetchResponse(
        {
          code: "user_rate_limit",
          error: "Daily credit limit reached.",
          limitKind: "total",
        },
        429
      )
    );

    await expect(
      runEvalTestCase({
        projectId: "workspace-1",
        testCaseId: "test-case-1",
        model: "openai/gpt-5-mini",
        provider: "openai",
        serverIds: ["Server A"],
        convexAuthToken: "convex-token",
      })
    ).rejects.toThrow("Daily credit limit reached.");

    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);
    expect(useMCPJamLimitDialogStore.getState().intent).toBe("topup");
  });

  it("opens the topup dialog when generation is refused inside a wrapped 500", async () => {
    // The generate route wraps the backend refusal in its own message —
    // `Failed to generate test cases: {…}` — under a generic code, so the
    // limit has to be read out of the JSON suffix, not the envelope.
    useMCPJamLimitDialogStore.setState({
      authStatus: "signedIn",
      hasPendingLimit: false,
      outOfCreditsHit: false,
      outOfCreditsOrganizationId: null,
      isOpen: false,
      intent: null,
      organizationId: null,
      pendingInput: null,
    });
    authFetchMock.mockResolvedValueOnce(
      createFetchResponse(
        {
          code: "INTERNAL_ERROR",
          message:
            'Failed to generate test cases: {"ok":false,"code":"user_rate_limit","limitKind":"total","error":"Daily MCPJam model limit reached. Use BYOK or try again tomorrow.","isRetryable":true,"organizationId":"org_1"}',
        },
        500
      )
    );

    await expect(
      generateEvalTests({
        projectId: "project-1",
        serverIds: ["Server A"],
        convexAuthToken: "convex-token",
      })
    ).rejects.toThrow("Failed to generate test cases");

    const state = useMCPJamLimitDialogStore.getState();
    expect(state.isOpen).toBe(true);
    expect(state.intent).toBe("topup");
    expect(state.organizationId).toBe("org_1");
  });

  it("rebuilds the eval-iteration billing error so getBillingErrorMessage renders the upgrade message", async () => {
    // The server forwards the original Convex billing payload on `details`
    // (HTTP 402). runEvals must rethrow it as a ConvexError so the shared
    // billing helpers recognize it instead of echoing the generic message.
    const resetsAt = 1782000000000;
    authFetchMock.mockResolvedValueOnce(
      createFetchResponse(
        {
          code: "BILLING_LIMIT_REACHED",
          message: 'Limit "maxEvalIterationsPerMonth" reached on the free plan.',
          details: {
            code: "billing_limit_reached",
            message:
              'Limit "maxEvalIterationsPerMonth" reached on the free plan.',
            limit: "maxEvalIterationsPerMonth",
            gateKey: "maxEvalIterationsPerMonth",
            plan: "free",
            currentValue: 31,
            allowedValue: 25,
            upgradePlan: "team",
            enforcementState: "enforcing",
            resetsAt,
            windowKind: "day",
          },
        },
        402
      )
    );

    let caught: unknown;
    try {
      await runEvals({
        projectId: "project-1",
        suiteName: "Hosted Suite",
        tests: [{ title: "Test", query: "Hello", runs: 1 }],
        serverIds: ["Server A"],
        convexAuthToken: "convex-token",
      });
    } catch (error) {
      caught = error;
    }

    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
    expect(caught).toBeInstanceOf(Error);
    const message = getBillingErrorMessage(caught, "Failed to start eval run");
    // Matches the canonical billing-entitlements message:
    // "This organization has reached its eval iteration limit (25). Resets …"
    expect(message).toContain("eval iteration limit");
    expect(message).not.toContain("Failed to start eval run");
    // Billing limits must NOT trigger the rate-limit dialog.
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  it("posts hosted guest quick runs with the project/server payload", async () => {
    await runEvalTestCase({
      projectId: "guest-project",
      testCaseId: "guest-case-1",
      model: "openai/gpt-5-mini",
      provider: "openai",
      serverIds: ["Guest Server"],
      convexAuthToken: "guest-convex-token",
    });

    expect(buildServerBatchRequestMock).toHaveBeenCalledWith(["Guest Server"]);

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["Guest Server"],
      clientCapabilities: { sampling: true },
      testCaseId: "guest-case-1",
      model: "openai/gpt-5-mini",
      provider: "openai",
    });
    expect(body).not.toHaveProperty("serverUrl");
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it("posts hosted guest generation with the project/server payload", async () => {
    await generateEvalTests({
      projectId: "guest-project",
      serverIds: ["Guest Server"],
      convexAuthToken: "guest-convex-token",
    });

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/generate-tests",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["Guest Server"],
      clientCapabilities: { sampling: true },
    });
    expect(body).not.toHaveProperty("serverUrl");
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it("posts hosted guest negative generation with the project/server payload", async () => {
    await generateNegativeEvalTests({
      projectId: "guest-project",
      serverIds: ["Guest Server"],
      convexAuthToken: "guest-convex-token",
    });

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/generate-negative-tests",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["Guest Server"],
    });
    expect(body).not.toHaveProperty("serverUrl");
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it("uses /api/web/evals/stream-test-case and parses SSE events", async () => {
    const encoder = new TextEncoder();
    authFetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                [
                  'data: {"type":"trace_snapshot","turnIndex":0,"snapshotKind":"step_finish","trace":{"traceVersion":1,"messages":[{"role":"user","content":"Hello"}],"spans":[{"id":"step-1","name":"Step 1","type":"step","startMs":0,"endMs":1,"status":"ok","stepIndex":0}]},"actualToolCalls":[],"usage":{"inputTokens":3,"outputTokens":2,"totalTokens":5}}',
                  "",
                  'data: {"type":"complete","iteration":{"_id":"iter-1"}}',
                  "",
                ].join("\n")
              )
            );
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }
      )
    );

    const events: unknown[] = [];
    await streamEvalTestCase(
      {
        projectId: "project-1",
        testCaseId: "test-case-1",
        model: "openai/gpt-5-mini",
        provider: "openai",
        serverIds: ["Server A"],
        convexAuthToken: "convex-token",
      },
      (event) => {
        events.push(event);
      }
    );

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/stream-test-case",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["srv_a"],
      testCaseId: "test-case-1",
      model: "openai/gpt-5-mini",
      provider: "openai",
    });
    expect(events).toEqual([
      expect.objectContaining({
        type: "trace_snapshot",
        snapshotKind: "step_finish",
        usage: {
          inputTokens: 3,
          outputTokens: 2,
          totalTokens: 5,
        },
      }),
      expect.objectContaining({
        type: "complete",
        iteration: { _id: "iter-1" },
      }),
    ]);
  });

  it("opens once for duplicate mid-run credit errors without dropping completed events", async () => {
    const encoder = new TextEncoder();
    const events = [
      { type: "complete", iteration: { _id: "completed" } },
      { type: "error", message: "Credits exhausted" },
      { type: "error", message: "Credits exhausted" },
    ];
    authFetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            for (const event of events)
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
              );
            controller.close();
          },
        }),
      ),
    );
    const received: unknown[] = [];
    let opened = 0;
    await streamEvalTestCase(
      {
        projectId: "project",
        testCaseId: "case",
        model: "openai/gpt-5-mini",
        provider: "openai",
        serverIds: [],
      },
      (event) => {
        received.push(event);
        if (useMCPJamLimitDialogStore.getState().isOpen) {
          opened++;
          useMCPJamLimitDialogStore.getState().close();
        }
      },
    );
    expect(opened).toBe(1);
    expect(received).toEqual(events);
  });

  it("posts hosted guest compare streams with the project/server payload", async () => {
    const encoder = new TextEncoder();
    authFetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"type":"complete"}\n\n'));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }
      )
    );

    await streamEvalTestCase(
      {
        projectId: "guest-project",
        testCaseId: "guest-case-1",
        model: "openai/gpt-5-mini",
        provider: "openai",
        serverIds: ["Guest Server"],
        convexAuthToken: "guest-convex-token",
        compareRunId: "cmp_guest",
      },
      () => {}
    );

    expect(authFetchMock).toHaveBeenCalledWith(
      "/api/web/evals/stream-test-case",
      expect.objectContaining({
        method: "POST",
      })
    );

    const body = JSON.parse(authFetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      projectId: "project-1",
      serverIds: ["Guest Server"],
      testCaseId: "guest-case-1",
      model: "openai/gpt-5-mini",
      provider: "openai",
      compareRunId: "cmp_guest",
    });
    expect(body).not.toHaveProperty("serverUrl");
    expect(body).not.toHaveProperty("convexAuthToken");
  });

  it("opens the mcpjam-limit dialog for hosted stream HTTP limit failures", async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "mcpjam_rate_limit",
          error: "Daily usage limit reached.",
        }),
        {
          status: 429,
          headers: { "Content-Type": "application/json" },
        }
      )
    );

    await expect(
      streamEvalTestCase(
        {
          projectId: "workspace-1",
          testCaseId: "test-case-1",
          model: "openai/gpt-5-mini",
          provider: "openai",
          serverIds: ["Server A"],
          convexAuthToken: "convex-token",
        },
        () => {}
      )
    ).rejects.toThrow("Daily usage limit reached.");

    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);
  });

  it("rebuilds the eval-iteration billing error on the stream path so getBillingErrorMessage renders the upgrade message", async () => {
    // Streamed single-case runs hit the same 402 billing caps as buffered runs
    // and must surface the same shared billing UX, not a generic failure.
    authFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "BILLING_LIMIT_REACHED",
          message: 'Limit "maxEvalIterationsPerMonth" reached on the free plan.',
          details: {
            code: "billing_limit_reached",
            message:
              'Limit "maxEvalIterationsPerMonth" reached on the free plan.',
            limit: "maxEvalIterationsPerMonth",
            gateKey: "maxEvalIterationsPerMonth",
            plan: "free",
            currentValue: 31,
            allowedValue: 25,
            upgradePlan: "team",
            enforcementState: "enforcing",
            resetsAt: 1782000000000,
            windowKind: "day",
          },
        }),
        { status: 402, headers: { "Content-Type": "application/json" } }
      )
    );

    let caught: unknown;
    try {
      await streamEvalTestCase(
        {
          projectId: "workspace-1",
          testCaseId: "test-case-1",
          model: "openai/gpt-5-mini",
          provider: "openai",
          serverIds: ["Server A"],
          convexAuthToken: "convex-token",
        },
        () => {}
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const message = getBillingErrorMessage(caught, "Failed to start eval run");
    expect(message).toContain("eval iteration limit");
    expect(message).not.toContain("Failed to start eval run");
    // Billing caps must NOT open the rate-limit dialog.
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  it("opens the mcpjam-limit dialog for hosted stream error events", async () => {
    const encoder = new TextEncoder();
    authFetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                [
                  'data: {"type":"error","message":"Backend stream error: 429","details":"{\\"code\\":\\"mcpjam_rate_limit\\",\\"error\\":\\"Daily usage limit reached.\\"}"}',
                  "",
                ].join("\n")
              )
            );
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }
      )
    );

    const events: unknown[] = [];
    await streamEvalTestCase(
      {
        projectId: "workspace-1",
        testCaseId: "test-case-1",
        model: "openai/gpt-5-mini",
        provider: "openai",
        serverIds: ["Server A"],
        convexAuthToken: "convex-token",
      },
      (event) => events.push(event)
    );

    expect(events).toEqual([
      expect.objectContaining({
        type: "error",
        message: "Backend stream error: 429",
      }),
    ]);
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);
  });

  it("uses hosted tool listing instead of /api/mcp/list-tools", async () => {
    listHostedToolsMock
      .mockResolvedValueOnce({
        tools: [{ name: "tool_a", description: "Tool A" }],
        toolsMetadata: {
          tool_a: {
            ui: { resourceUri: "ui://server-a/tool-a.html" },
          },
        },
      })
      .mockResolvedValueOnce({
        tools: [
          {
            name: "tool_b",
            description: "Tool B",
            _meta: { ui: { visibility: ["model", "app"] } },
          },
        ],
        toolsMetadata: {
          tool_b: {
            ui: { resourceUri: "ui://server-b/tool-b.html" },
          },
        },
      });

    const result = await listEvalTools({
      projectId: "project-1",
      serverIds: ["Server A", "Server B"],
    });

    expect(listHostedToolsMock).toHaveBeenCalledTimes(2);
    expect(listHostedToolsMock).toHaveBeenNthCalledWith(1, {
      serverNameOrId: "Server A",
    });
    expect(listHostedToolsMock).toHaveBeenNthCalledWith(2, {
      serverNameOrId: "Server B",
    });
    expect(result.tools.map((tool) => tool.name)).toEqual(["tool_a", "tool_b"]);
    expect(result.tools[0]?._meta).toEqual({
      ui: { resourceUri: "ui://server-a/tool-a.html" },
    });
    expect(result.tools[1]?._meta).toEqual({
      ui: {
        visibility: ["model", "app"],
        resourceUri: "ui://server-b/tool-b.html",
      },
    });
    expect(
      authFetchMock.mock.calls.some(
        (call) => typeof call[0] === "string" && call[0].includes("/api/mcp/")
      )
    ).toBe(false);
  });
});
