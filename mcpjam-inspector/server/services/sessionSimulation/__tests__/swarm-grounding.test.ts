import { describe, expect, it, vi } from "vitest";
vi.mock("../runner", () => ({ drainAssistantTurn: vi.fn() }));
vi.mock("../../../utils/chat-v2-orchestration", () => ({
  prepareChatV2: vi.fn(),
}));
import { computeSetupExcludedToolNames } from "../swarm-setup-policy";
import {
  deriveCreatedEntities,
  judgeReadiness,
  parseSetupReport,
} from "../swarm-setup-evidence";
import { drainAssistantTurn } from "../runner";
import { prepareChatV2 } from "../../../utils/chat-v2-orchestration";
import {
  createSetupToolGate,
  runSwarmSetupTurn,
  SETUP_PLATFORM_STOPPED_MESSAGE,
  setupFailureMessage,
  SwarmSetupError,
} from "../swarm-setup-turn";
import {
  isZeroArgSchema,
  probeReadOnlyTools,
  selectDiscoveryTools,
} from "../target-discovery";
import type { SetupRecord } from "../../../../shared/swarm-grounding";
import type { MCPClientManager } from "@mcpjam/sdk";
import { UnauthorizedError } from "@modelcontextprotocol/client";
import { McpAdmissionError } from "../../../utils/mcp-backpressure";
import {
  notifyQueueWaitEnter,
  notifyQueueWaitExit,
} from "../../../utils/run-supervisor/pausable-deadline";
const tool = (name: string, annotations?: Record<string, unknown>) => ({
  serverId: "s",
  name,
  annotations,
  inputSchema: { type: "object" },
});
const write = { readOnlyHint: false, destructiveHint: false };
function setup(): SetupRecord {
  return {
    status: "completed",
    readiness: "unavailable",
    prefix: "swarm-test-",
    createdEntities: [],
    observedCreatedEntityCount: 0,
    unsupportedClaims: 0,
    missing: [],
    toolCalls: [],
    writeCallsDispatched: 0,
    retried: false,
    admittedWriteTools: ["create_project"],
    excludedToolCount: 0,
    startedAt: 0,
    durationMs: 0,
    chatSessionId: "setup",
  };
}
const result = (name: string, id: string) => ({
  structuredContent: { name, id },
});
describe("setup catalog policy", () => {
  it("admits reads and creation-like writes, never upserts or paid executions", () => {
    const policy = computeSetupExcludedToolNames([
      tool("list_projects", { readOnlyHint: true }),
      tool("create_project", write),
      ...[
        "upsert_record",
        "run_eval_suite",
        "send_chat_message",
        "create_secret",
      ].map((name) => tool(name, write)),
      tool("create_unknown"),
      tool("create_bad", { readOnlyHint: true, destructiveHint: true }),
      tool("call_server_tool"),
    ]);
    expect(policy.admittedWriteTools).toEqual(["create_project"]);
    expect(policy.admittedReadTools).toEqual(["list_projects"]);
    expect(policy.excluded).toHaveLength(7);
  });
  it("denies flattened name collisions", () =>
    expect(
      computeSetupExcludedToolNames([
        tool("create_project", write),
        { ...tool("create_project", write), serverId: "other" },
      ]).admittedWriteTools,
    ).toEqual([]));
});
describe("setup evidence and readiness", () => {
  it("retains creations omitted by the model and rejects mismatched IDs", () => {
    const s = setup();
    s.toolCalls = [0, 1].map(() => ({
      serverId: "s",
      toolName: "create_project",
      ok: true,
      isWrite: true,
      dispatched: true,
    }));
    s.writeCallsDispatched = 2;
    const report = parseSetupReport(
      '{"ready":true,"created":[{"name":"swarm-test-A","id":"a"}],"missing":[]}',
    );
    const evidence = deriveCreatedEntities({
      setup: s,
      modelReport: report,
      toolResults: new Map([
        [0, result("swarm-test-A", "a")],
        [1, result("B", "b")],
      ]),
    });
    expect(evidence.createdEntities.map((e) => e.id)).toEqual(["a", "b"]);
    expect(evidence.createdEntities[1].unprefixed).toBe(true);
    Object.assign(s, evidence);
    expect(judgeReadiness(s, report).readiness).toBe("ready");
    const bad = parseSetupReport(
      '{"ready":true,"created":[{"name":"swarm-test-A","id":"invented"}],"missing":[]}',
    );
    expect(
      deriveCreatedEntities({
        setup: s,
        modelReport: bad,
        toolResults: new Map([[0, result("swarm-test-A", "a")]]),
      }).unsupportedClaims,
    ).toBe(1);
  });
  it("judges setup's own evidence and keeps the model's report only as the reason", () => {
    const writeCall = (ok: boolean) => ({
      serverId: "s",
      toolName: "create_project",
      ok,
      isWrite: true,
      dispatched: ok,
    });
    const missing = parseSetupReport(
      '{"ready":false,"created":[],"missing":[{"kind":"file","why":"not found"}]}',
    );
    const wrote = {
      ...setup(),
      toolCalls: [writeCall(true)],
      writeCallsDispatched: 1,
    };
    const writeFailed = {
      ...wrote,
      toolCalls: [writeCall(true), writeCall(false)],
    };
    expect(
      judgeReadiness(
        setup(),
        parseSetupReport('{"ready":true,"created":[],"missing":[]}'),
      ),
    ).toEqual({ readiness: "not_needed" });
    expect(judgeReadiness(setup(), parseSetupReport("nope"))).toEqual({
      readiness: "not_needed",
      reason: "invalid_model_report",
    });
    expect(judgeReadiness(setup(), missing)).toEqual({
      readiness: "not_needed",
      reason: "model_reported_missing",
    });
    expect(
      judgeReadiness(
        { ...setup(), unsupportedClaims: 1 },
        parseSetupReport(
          '{"ready":true,"created":[{"name":"swarm-test-A"}],"missing":[]}',
        ),
      ),
    ).toEqual({ readiness: "not_needed", reason: "unsupported_claim" });
    expect(judgeReadiness(wrote, parseSetupReport("nope"))).toEqual({
      readiness: "ready",
      reason: "invalid_model_report",
    });
    // A refused write (budget or cancel) is not dispatched and not ok.
    expect(judgeReadiness(writeFailed, missing)).toEqual({
      readiness: "unavailable",
      reason: "write_errored",
    });
    // Calls past the record limit are dropped, so a write among them is unknown.
    expect(
      judgeReadiness({ ...wrote, toolCallsTruncated: true }, missing),
    ).toEqual({ readiness: "unavailable", reason: "call_record_limit" });
    expect(
      judgeReadiness(
        { ...writeFailed, createdEntitiesTruncated: true },
        missing,
      ),
    ).toEqual({ readiness: "unavailable", reason: "entity_record_limit" });
    expect(
      judgeReadiness(
        { ...setup(), status: "skipped", reason: "no_eligible_write_tools" },
        undefined,
      ).readiness,
    ).toBe("not_assessed");
  });
  it("stores a sentence that names what stopped setup", () => {
    const stopped = (reason: string) =>
      setupFailureMessage({ ...setup(), reason });
    expect(stopped("write_errored")).toBe(
      "Setup couldn't create this target's test data, so its conversations didn't run. Run it again.",
    );
    expect(stopped("entity_record_limit")).toBe(
      "Setup created more test data than it can track, so this target's conversations didn't run.",
    );
    expect(stopped("call_record_limit")).toBe(
      "Setup made more tool calls than it can track, so this target's conversations didn't run.",
    );
    expect(stopped("timeout")).toMatch(/^Setup ran out of time/);
    expect(stopped("transport_failed")).toMatch(/^Setup couldn't reach/);
    // Not the server's fault, so the sentence does not send anyone to it.
    expect(stopped("model_failed")).toBe(
      "Setup couldn't get a reply from the model, so this target's conversations didn't run. Run it again later.",
    );
    expect(
      setupFailureMessage(
        { ...setup(), status: "failed", reason: "transport_failed" },
        { code: "platform_capacity", message: "capacity" },
      ),
    ).toBe(SETUP_PLATFORM_STOPPED_MESSAGE);
  });
  it("does not count errors or echoed arguments as creations", () => {
    const s = setup();
    s.toolCalls = [
      {
        serverId: "s",
        toolName: "create_project",
        ok: true,
        isWrite: true,
        dispatched: true,
      },
    ];
    for (const output of [
      { isError: true, ...result("QA", "x") },
      { arguments: { name: "QA", id: "x" } },
    ])
      expect(
        deriveCreatedEntities({
          setup: s,
          modelReport: undefined,
          toolResults: new Map([[0, output]]),
        }).createdEntities,
      ).toEqual([]);
  });
});
describe("setup execution budget", () => {
  it("reserves eight calls synchronously, refuses the ninth in the same step", async () => {
    const s = setup();
    const execute = vi.fn(async () => result("QA", "x"));
    const gate = createSetupToolGate({
      tools: { create_project: { inputSchema: {} as never, execute } },
      catalog: [tool("create_project", write)],
      setup: s,
      results: new Map(),
      signal: new AbortController().signal,
    });
    await Promise.all(
      Array.from({ length: 9 }, () =>
        gate.create_project.execute!(
          {},
          { toolCallId: "c", messages: [], context: {} },
        ),
      ),
    );
    expect(execute).toHaveBeenCalledTimes(8);
    expect(s.writeCallsDispatched).toBe(8);
    expect(s.toolCalls[8]).toMatchObject({ ok: false, dispatched: false });
  });
  it("records dispatch before a transport exception", async () => {
    const s = setup();
    const gate = createSetupToolGate({
      tools: {
        create_project: {
          inputSchema: {} as never,
          execute: async () => {
            throw new Error("lost response");
          },
        },
      },
      catalog: [tool("create_project", write)],
      setup: s,
      results: new Map(),
      signal: new AbortController().signal,
    });
    await expect(
      gate.create_project.execute!(
        {},
        { toolCallId: "c", messages: [], context: {} },
      ),
    ).rejects.toThrow();
    expect(s.writeCallsDispatched).toBe(1);
  });
});
describe("read-only discovery", () => {
  it("requires read-only annotations and zero required arguments", () => {
    expect(isZeroArgSchema({ type: "object", required: ["id"] })).toBe(false);
    expect(isZeroArgSchema({ type: "object", allOf: [{}] })).toBe(false);
    expect(
      selectDiscoveryTools([
        tool("create_project", write),
        tool("list_unknown"),
        tool("list_projects", { readOnlyHint: true }),
      ]).map((t) => t.name),
    ).toEqual(["list_projects"]);
  });
  it("bounds output and drops tool errors", async () => {
    const manager = {
      listTools: vi.fn(async () => ({
        tools: [
          tool("list_a", { readOnlyHint: true }),
          tool("list_b", { readOnlyHint: true }),
        ],
      })),
      executeTool: vi
        .fn()
        .mockResolvedValueOnce({
          content: [{ type: "text", text: "x".repeat(20000) }],
        })
        .mockResolvedValueOnce({
          isError: true,
          content: [{ type: "text", text: "bad" }],
        }),
    };
    const out = await probeReadOnlyTools({
      manager: manager as unknown as MCPClientManager,
      serverIds: ["s"],
    });
    expect(out.probes).toHaveLength(1);
    expect(new TextEncoder().encode(out.probes[0].text).length).toBe(16384);
    expect(out.probedTools).toHaveLength(2);
  });
  it("aborts a parked read", async () => {
    const controller = new AbortController();
    const manager = { listTools: vi.fn(() => new Promise(() => {})) };
    const pending = probeReadOnlyTools({
      manager: manager as unknown as MCPClientManager,
      serverIds: ["s"],
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
  });
});

describe("setup turn integration", () => {
  it("uses the shared billed turn without a session writer, retains partial creations, and disposes", async () => {
    const dispose = vi.fn(async () => {});
    const manager = {
      listTools: vi.fn(async () => ({
        tools: [tool("create_project", write)],
      })),
    };
    vi.mocked(prepareChatV2).mockResolvedValue({
      allTools: {
        create_project: {
          inputSchema: {},
          execute: async () => result("Created", "real-id"),
        },
        call_server_tool: { inputSchema: {}, execute: vi.fn() },
      },
      enhancedSystemPrompt: "setup",
      resolvedTemperature: 0,
    } as never);
    vi.mocked(drainAssistantTurn).mockImplementation(async (args) => {
      expect(args).toMatchObject({
        sourceType: "swarm",
        journeyRunId: "r",
        hostId: "h",
        projectId: "p",
        authHeader: "Bearer test",
        maxSteps: 6,
        // The same per-step ceiling as the persona conversation's host turns.
        maxOutputTokens: 16_384,
        chatSessionId: "swarm-setup:r:t",
      });
      expect(Object.keys(args.tools!)).toEqual(["create_project"]);
      await args.tools!.create_project.execute!(
        {},
        { toolCallId: "c", messages: [], context: {} },
      );
      throw new Error("connection lost after write");
    });
    const error = await runSwarmSetupTurn({
      runId: "r",
      projectId: "p",
      target: { hostId: "h", targetId: "t" } as never,
      persona: { name: "Tester" } as never,
      modelDefinition: { id: "model" } as never,
      authHeader: "Bearer test",
      managerFactory: async () => ({
        manager: manager as never,
        connectedServerIds: ["s"],
        dispose,
      }),
    }).catch((e) => e);
    expect(error).toBeInstanceOf(SwarmSetupError);
    expect(error.partial).toMatchObject({
      readiness: "unavailable",
      writeCallsDispatched: 1,
      createdEntities: [{ id: "real-id", name: "Created" }],
    });
    expect(error.partial.reason).toBe("transport_failed");
    expect(dispose).toHaveBeenCalledOnce();
    expect(prepareChatV2).toHaveBeenCalledWith(
      expect.objectContaining({
        progressiveToolDiscovery: { enabled: false },
        requireToolApproval: false,
      }),
    );
    // No skills: a setup turn gets none, not even its servers' own.
    expect(vi.mocked(prepareChatV2).mock.calls[0]![0]).not.toHaveProperty(
      "skills",
    );
    // Setup only creates test data, so it gets no resource tools either.
    expect(vi.mocked(prepareChatV2).mock.calls[0]![0]).not.toHaveProperty(
      "mcpResourceTools",
    );
  });
  it("keeps the record-limit reason when setup throws after overflowing it", async () => {
    vi.mocked(prepareChatV2).mockResolvedValue({
      allTools: {
        create_project: {
          inputSchema: {},
          execute: async () => ({
            structuredContent: {
              projects: Array.from({ length: 26 }, (_, i) => ({
                id: `id-${i}`,
                name: `Project ${i}`,
              })),
            },
          }),
        },
      },
      enhancedSystemPrompt: "setup",
      resolvedTemperature: 0,
    } as never);
    vi.mocked(drainAssistantTurn).mockImplementation(async (args) => {
      await args.tools!.create_project.execute!(
        {},
        { toolCallId: "c", messages: [], context: {} },
      );
      throw new Error("connection lost after write");
    });
    const error = await runSwarmSetupTurn({
      runId: "r",
      projectId: "p",
      target: { hostId: "h", targetId: "t" } as never,
      persona: { name: "Tester" } as never,
      modelDefinition: { id: "model" } as never,
      authHeader: "Bearer test",
      managerFactory: async () => ({
        manager: {
          listTools: vi.fn(async () => ({
            tools: [tool("create_project", write)],
          })),
        } as never,
        connectedServerIds: ["s"],
        dispose: async () => {},
      }),
    }).catch((e) => e);
    expect(error.partial).toMatchObject({
      createdEntitiesTruncated: true,
      reason: "entity_record_limit",
    });
  });
  it("does not label a sibling parent reference as a newly created entity", () => {
    const s = setup();
    s.toolCalls = [
      {
        serverId: "s",
        toolName: "create_project",
        ok: true,
        isWrite: true,
        dispatched: true,
      },
    ];
    const derive = (output: unknown) =>
      deriveCreatedEntities({
        setup: s,
        modelReport: undefined,
        toolResults: new Map([[0, { structuredContent: output }]]),
      });
    expect(
      derive({ project: { id: "parent" }, suite: { id: "child" } })
        .createdEntities,
    ).toEqual([]);
    expect(
      derive({
        project: { id: "parent" },
        created: { id: "child" },
      }).createdEntities.map((e) => e.id),
    ).toEqual(["child"]);
  });
});

describe("sponsored setup turn", () => {
  const connection = () => ({
    manager: { listTools: vi.fn(async () => ({ tools: [{ ...tool("create_project", write) }] })) },
    connectedServerIds: ["s"],
    dispose: vi.fn(async () => {}),
  });
  const setupArgs = (sponsored: boolean) =>
    ({
      runId: "run-1",
      projectId: "p",
      target: { hostId: "h", targetId: "target-1" },
      persona: {},
      modelDefinition: { id: "m" },
      managerFactory: vi.fn(async () => connection()),
      authHeader: "Bearer t",
      sponsored,
    }) as unknown as Parameters<typeof runSwarmSetupTurn>[0];
  const prepared = () => {
    vi.mocked(prepareChatV2).mockResolvedValue({
      allTools: {},
      enhancedSystemPrompt: "sys",
      resolvedTemperature: undefined,
    } as never);
  };

  it("carries the target-level claim (no sessionIdx) only when the target is sponsored", async () => {
    prepared();
    vi.mocked(drainAssistantTurn).mockResolvedValue({
      history: [{ role: "assistant", content: '{"ready":true,"created":[],"missing":[]}' }],
    } as never);

    await runSwarmSetupTurn(setupArgs(true));
    expect(vi.mocked(drainAssistantTurn).mock.calls.at(-1)![0]).toMatchObject({
      sponsorship: { targetId: "target-1" },
    });
    expect(
      vi.mocked(drainAssistantTurn).mock.calls.at(-1)![0].sponsorship,
    ).not.toHaveProperty("sessionIdx");

    await runSwarmSetupTurn(setupArgs(false));
    expect(
      vi.mocked(drainAssistantTurn).mock.calls.at(-1)![0],
    ).not.toHaveProperty("sponsorship");
  });

  it("records a platform refusal of a sponsored setup turn instead of reporting missing prerequisites", async () => {
    prepared();
    vi.mocked(drainAssistantTurn).mockRejectedValue(
      new Error("Platform is at capacity (platform_capacity, HTTP 429)"),
    );

    const error = await runSwarmSetupTurn(setupArgs(true)).catch((e) => e);

    expect(error).toBeInstanceOf(SwarmSetupError);
    expect(error.platformFailure).toMatchObject({ code: "platform_capacity" });
  });

  it("does not attribute a credit-funded setup failure to the platform", async () => {
    prepared();
    vi.mocked(drainAssistantTurn).mockRejectedValue(
      new Error("Platform is at capacity (platform_capacity, HTTP 429)"),
    );

    const error = await runSwarmSetupTurn(setupArgs(false)).catch((e) => e);

    expect(error).toBeInstanceOf(SwarmSetupError);
    expect(error.platformFailure).toBeUndefined();
  });
});

describe("which setup step failed", () => {
  const refused = () =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), {
        code: "ECONNREFUSED",
      }),
    });
  const run = (
    managerFactory: Parameters<typeof runSwarmSetupTurn>[0]["managerFactory"],
  ) =>
    runSwarmSetupTurn({
      runId: "r",
      projectId: "p",
      target: { hostId: "h", targetId: "t" } as never,
      persona: { name: "Tester" } as never,
      modelDefinition: { id: "model" } as never,
      authHeader: "Bearer test",
      managerFactory,
    }).catch((e) => e);
  const connected =
    (
      listTools = vi.fn(async () => ({
        tools: [tool("create_project", write)],
      })),
    ) =>
    async () => ({
      manager: { listTools } as never,
      connectedServerIds: ["s"],
      dispose: async () => {},
    });

  it("does not blame the target for a Convex lookup the factory made before connecting", async () => {
    const error = await run(async () => {
      throw refused();
    });

    expect(error).toBeInstanceOf(SwarmSetupError);
    expect(error.fromTargetServer).toBe(false);
  });

  it("blames the target once the factory is waiting on its servers", async () => {
    const error = await run(async (_host, hooks) => {
      hooks?.onConnecting?.();
      throw refused();
    });

    expect(error.fromTargetServer).toBe(true);
  });

  it("blames the target for a tools/list or chat preparation failure", async () => {
    const listFailure = await run(
      connected(
        vi.fn(async () => {
          throw new UnauthorizedError();
        }),
      ),
    );
    expect(listFailure.fromTargetServer).toBe(true);

    vi.mocked(prepareChatV2).mockRejectedValueOnce(new UnauthorizedError());
    const prepareFailure = await run(connected());
    expect(prepareFailure.fromTargetServer).toBe(true);
  });

  it("does not blame the target for the model call", async () => {
    vi.mocked(prepareChatV2).mockResolvedValue({
      allTools: {},
      enhancedSystemPrompt: "sys",
      resolvedTemperature: undefined,
    } as never);
    vi.mocked(drainAssistantTurn).mockRejectedValueOnce(
      new UnauthorizedError(),
    );

    const error = await run(connected());

    expect(error.cause).toBeInstanceOf(UnauthorizedError);
    expect(error.fromTargetServer).toBe(false);
  });

  it("names a failed model turn instead of a server it never reached", async () => {
    vi.mocked(prepareChatV2).mockResolvedValue({
      allTools: {},
      enhancedSystemPrompt: "sys",
      resolvedTemperature: undefined,
    } as never);
    // What the engine throws when the model call itself fails.
    vi.mocked(drainAssistantTurn).mockRejectedValueOnce(
      Object.assign(new Error("Model provider refused the request"), {
        name: "RecordedAssistantTurnError",
      }),
    );

    const error = await run(connected());

    expect(error).toBeInstanceOf(SwarmSetupError);
    expect(error.partial.reason).toBe("model_failed");
    expect(error.fromTargetServer).toBe(false);
    expect(setupFailureMessage(error.partial)).not.toMatch(/MCP server/);
  });

  it("classifies queue errors without blaming the user's MCP server, sets fromTargetServer=false, warns on partial writes, and preserves real server errors", async () => {
    const queueFullErr = await run(async (_host, hooks) => {
      hooks?.onConnecting?.();
      throw new McpAdmissionError("mcp_admission_queue_full");
    });
    expect(queueFullErr.partial.reason).toBe("queue_full");
    expect(queueFullErr.fromTargetServer).toBe(false);
    const fullWithRpm = setupFailureMessage(queueFullErr.partial, undefined, 30);
    expect(fullWithRpm).toContain("30 requests/min limit");
    expect(fullWithRpm).not.toContain("Check the server's connection");
    expect(fullWithRpm).not.toContain("didn't reach your MCP server");
    expect(setupFailureMessage(queueFullErr.partial)).toContain(
      "request queue was full",
    );
    expect(
      setupFailureMessage(
        { ...queueFullErr.partial, writeCallsDispatched: 1 },
        undefined,
        30,
      ),
    ).toContain("Some test data may already have been created");

    const wrappedWaitErr = await run(async (_host, hooks) => {
      hooks?.onConnecting?.();
      throw new Error(
        "Streamable HTTP error: The request was not sent because the MCP server wait exceeded the request budget.",
      );
    });
    expect(wrappedWaitErr.partial.reason).toBe("queue_wait_exhausted");
    expect(wrappedWaitErr.fromTargetServer).toBe(false);
    const waitWithRpm = setupFailureMessage(
      wrappedWaitErr.partial,
      undefined,
      30,
    );
    expect(waitWithRpm).toContain("30 requests/min limit");
    expect(waitWithRpm).not.toContain("Check the server's connection");
    expect(waitWithRpm).not.toContain("before reaching your MCP server");
    expect(
      setupFailureMessage(
        { ...wrappedWaitErr.partial, writeCallsDispatched: 2 },
        undefined,
        30,
      ),
    ).toContain("Some test data may already have been created");

    const unavailableErr = await run(async (_host, hooks) => {
      hooks?.onConnecting?.();
      throw new McpAdmissionError("mcp_admission_unavailable");
    });
    expect(unavailableErr.partial.reason).toBe("queue_unavailable");
    expect(unavailableErr.fromTargetServer).toBe(false);
    const unavailMsg = setupFailureMessage(unavailableErr.partial);
    expect(unavailMsg).toContain("request-queuing service didn't respond");
    expect(unavailMsg).not.toContain("wasn't contacted");
    expect(
      setupFailureMessage({
        ...unavailableErr.partial,
        writeCallsDispatched: 1,
      }),
    ).toContain("Some test data may already have been created");

    const realServerErr = await run(async (_host, hooks) => {
      hooks?.onConnecting?.();
      throw new Error("connect ECONNREFUSED 127.0.0.1:19999");
    });
    expect(realServerErr.partial.reason).toBe("transport_failed");
    expect(realServerErr.fromTargetServer).toBe(true);
    expect(setupFailureMessage(realServerErr.partial)).toBe(
      "Setup couldn't reach the MCP server, so this target's conversations didn't run. Check the server's connection, then run it again.",
    );
  });

  it("classifies a queue error during a setup write tool call as a queue error, not write_errored", async () => {
    const createItemExecute = vi
      .fn()
      .mockResolvedValueOnce(result("swarm-r-one", "id-1"))
      .mockRejectedValueOnce(
        new McpAdmissionError("mcp_admission_wait_exhausted"),
      );
    vi.mocked(prepareChatV2).mockResolvedValue({
      allTools: {
        create_item: {
          inputSchema: {} as never,
          execute: createItemExecute,
        },
      },
      enhancedSystemPrompt: "sys",
      resolvedTemperature: undefined,
    } as never);
    // Simulate AI SDK catching a thrown tool error and letting the LLM finish its turn.
    vi.mocked(drainAssistantTurn).mockImplementationOnce(async (opts) => {
      await opts.tools.create_item.execute!(
        { name: "one" },
        { toolCallId: "c1", messages: [], context: {} },
      );
      await opts.tools.create_item
        .execute!(
          { name: "two" },
          { toolCallId: "c2", messages: [], context: {} },
        )
        .catch(() => ({ isError: true }));
      return {
        history: [
          {
            role: "assistant",
            content: '{"ready":false,"created":[],"missing":[]}',
          },
        ],
      } as never;
    });

    const err = await run(async () => ({
      manager: {
        listTools: async () => ({
          tools: [
            {
              name: "create_item",
              inputSchema: { type: "object" },
              annotations: write,
            },
          ],
        }),
      } as never,
      connectedServerIds: ["s"],
      dispose: async () => {},
    }));

    expect(err).toBeInstanceOf(SwarmSetupError);
    expect(err.partial.reason).toBe("queue_wait_exhausted");
    expect(err.fromTargetServer).toBe(false);
    // First write succeeded (1), second write was stopped by MCPJam's queue before sending (not counted).
    expect(err.partial.writeCallsDispatched).toBe(1);
    expect(setupFailureMessage(err.partial, undefined, 30)).toContain(
      "Some test data may already have been created",
    );

    // mcp_admission_unavailable can occur after the request was sent (report failure), so it keeps writeCallsDispatched counted.
    const unavailSetup = setup();
    const unavailGate = createSetupToolGate({
      tools: {
        create_project: {
          inputSchema: {} as never,
          execute: vi.fn(async () => {
            throw new McpAdmissionError("mcp_admission_unavailable");
          }),
        },
        list_projects: {
          inputSchema: {} as never,
          execute: vi.fn(async () => {
            throw new McpAdmissionError("mcp_admission_wait_exhausted");
          }),
        },
      },
      catalog: [
        tool("create_project", write),
        tool("list_projects", { readOnlyHint: true }),
      ],
      setup: unavailSetup,
      results: new Map(),
      signal: new AbortController().signal,
      onQueueError: vi.fn(),
    });
    await expect(
      unavailGate.create_project.execute!(
        {},
        { toolCallId: "u1", messages: [], context: {} },
      ),
    ).rejects.toThrow();
    expect(unavailSetup.writeCallsDispatched).toBe(1);
    expect(unavailSetup.toolCalls[0]?.dispatched).toBe(true);

    // A queue error on a read tool call does not trigger onQueueError (matches judgeReadiness).
    const readQueueErrors: unknown[] = [];
    const readGate = createSetupToolGate({
      tools: {
        list_projects: {
          inputSchema: {} as never,
          execute: vi.fn(async () => {
            throw new McpAdmissionError("mcp_admission_wait_exhausted");
          }),
        },
      },
      catalog: [tool("list_projects", { readOnlyHint: true })],
      setup: setup(),
      results: new Map(),
      signal: new AbortController().signal,
      onQueueError: (e) => readQueueErrors.push(e),
    });
    await expect(
      readGate.list_projects.execute!(
        {},
        { toolCallId: "r1", messages: [], context: {} },
      ),
    ).rejects.toThrow();
    expect(readQueueErrors).toHaveLength(0);
  });

  it("succeeds after a long queue wait (>90s), still times out a slow server at 90s, and stops at 15 min total", async () => {
    vi.useFakeTimers();
    try {
      // 1. Long wait in queue (3 min > 90s), then normal setup completes.
      vi.mocked(prepareChatV2).mockResolvedValue({
        allTools: {},
        enhancedSystemPrompt: "sys",
        resolvedTemperature: undefined,
      } as never);
      vi.mocked(drainAssistantTurn).mockResolvedValueOnce({
        history: [
          {
            role: "assistant",
            content: '{"ready":true,"created":[],"missing":[]}',
          },
        ],
      } as never);
      const longQueuePromise = runSwarmSetupTurn({
        runId: "r",
        projectId: "p",
        target: { hostId: "h", targetId: "t" } as never,
        persona: {} as never,
        modelDefinition: {} as never,
        managerFactory: async () => {
          notifyQueueWaitEnter();
          await new Promise((r) => setTimeout(r, 3 * 60_000));
          notifyQueueWaitExit();
          return {
            manager: {
              listTools: async () => ({
                tools: [{ name: "create_item", inputSchema: { type: "object" }, annotations: write }],
              }),
            } as never,
            connectedServerIds: ["s"],
            dispose: async () => {},
          };
        },
        convexHttpUrl: "https://test",
        authHeader: "Bearer token",
        signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(3 * 60_000 + 50);
      const ok = await longQueuePromise;
      expect(ok.status).toBe("completed");

      // 2. Truly slow server (not in queue) still stops at 90s with reason "timeout".
      const slowServerPromise = run(
        async () => new Promise(() => {}),
      );
      await vi.advanceTimersByTimeAsync(90_000);
      const slowErr = await slowServerPromise;
      expect(slowErr.partial.reason).toBe("timeout");

      // 3. Queue wait exceeding 15 minutes stops with reason "queue_wait_exhausted".
      const totalCapPromise = run(async () => {
        notifyQueueWaitEnter();
        try {
          return await new Promise(() => {});
        } finally {
          notifyQueueWaitExit();
        }
      });
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      const capErr = await totalCapPromise;
      expect(capErr.partial.reason).toBe("queue_wait_exhausted");
    } finally {
      vi.useRealTimers();
    }
  });
});
