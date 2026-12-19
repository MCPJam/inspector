import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { MCP_TASKS_CHECK_IDS } from "@mcpjam/sdk/browser";
import {
  LOG_LEVEL_ADVICE,
  dropStoredTasksOverrides,
  readStoredProbes,
  probeInputStatus,
  probeKeyFor,
  probesAfterRun,
  probesApply,
  probesForRun,
  protocolProbesFor,
  protocolRunOptions,
  tasksProbeRuns,
  tasksRunOptions,
  useConformanceProbeStore,
} from "../use-conformance-probes";

const logProbe = { toolName: "echo", arguments: { message: "hi" } };
const inputRequiredProbe = { toolName: "ask" };
const loggingCapabilityProbe = { toolName: "capability-log" };
const streamNotificationsProbe = { toolName: "stream-log" };
const S494 = "modern-stream-notifications-relate-to-request";
const missingNameHeaderErrorCodeProbe = { toolName: "hello" };
const S128 = "modern-missing-name-header-error-code";
const missingNameHeaderStatusProbe = { toolName: "hello" };
const S129 = "modern-missing-name-header-status";
const paramHeaderMismatchRejectedProbe = {
  toolName: "hello-region",
  arguments: { region: "eu" },
};
const S124 = "modern-param-header-mismatch-rejected";
const OUTPUT_SCHEMA_CHECK = "modern-tool-output-schema-conformant";
const tasksProbe = {
  toolName: "long-job",
  arguments: { seconds: 2 },
  inputResponses: { confirm: { action: "accept" } },
};
const toolCallProbe = { toolName: "weather", arguments: { city: "Lima" } };

describe("probesForRun", () => {
  it("sends every probe when every check runs", () => {
    expect(
      probesForRun({ logProbe, inputRequiredProbe }, undefined, "2026-07-28"),
    ).toEqual({ logProbe, inputRequiredProbe });
  });

  it("sends the logging tool but not modern-only tools on legacy runs", () => {
    // Auto never reaches 2026-07-28. S005 runs in both eras; the input check
    // does not.
    for (const pin of ["auto", "2025-03-26", "2025-11-25"] as const) {
      expect(
        probesForRun({ logProbe, inputRequiredProbe }, undefined, pin),
      ).toEqual({ logProbe });
    }
  });

  it("sends the output tool wherever the output schema rule exists", () => {
    // 2025-06-18 and 2025-11-25 state the rule too. Auto negotiates a 2025
    // revision, so the check runs there as well.
    for (const pin of ["auto", "2025-06-18", "2025-11-25", "2026-07-28"] as const) {
      expect(probesApply(pin)).toBe(true);
      expect(probesForRun({ logProbe, toolCallProbe }, undefined, pin)).toEqual(
        { logProbe, toolCallProbe },
      );
    }
  });

  it("asks for no output tool on 2025-03-26, which has no outputSchema", () => {
    expect(probesApply("2025-03-26")).toBe(true);
    expect(
      probesForRun({ logProbe, toolCallProbe }, undefined, "2025-03-26"),
    ).toEqual({ logProbe });
  });

  it("drops a probe whose checks are all left out", () => {
    expect(
      probesForRun(
        { logProbe, inputRequiredProbe },
        ["modern-logs-require-log-level"],
        "2026-07-28",
      ),
    ).toEqual({ logProbe });
  });

  it("keeps the log tool for the log level advice alone", () => {
    // The logging check is left out, but the advice still calls the tool.
    expect(
      probesForRun({ logProbe }, ["ping"], "2026-07-28", [
        "readiness-log-level-filtering",
      ]),
    ).toEqual({ logProbe });
    // With the advice left out too, it is not sent.
    expect(probesForRun({ logProbe }, ["ping"], "2026-07-28", [])).toEqual({});
  });

  it("routes the capability check's tool separately from modern logging", () => {
    const probes = { logProbe, loggingCapabilityProbe };
    // With its own tool, the check does not call the shared one.
    expect(
      probesForRun(probes, ["logging-capability-declared"], "2025-03-26"),
    ).toEqual({ loggingCapabilityProbe });
    expect(
      probesForRun(probes, ["modern-logs-require-log-level"], "2026-07-28"),
    ).toEqual({ logProbe });
  });

  it("routes the stream notifications check's tool separately", () => {
    const probes = { logProbe, streamNotificationsProbe };
    expect(probesForRun(probes, [S494], "2026-07-28")).toEqual(probes);
    expect(probesForRun(probes, [S494], "2025-11-25")).toEqual({});
    expect(
      probesForRun(probes, ["modern-logs-require-log-level"], "2026-07-28"),
    ).toEqual({ logProbe });
  });

  it("routes the missing Mcp-Name error code check's tool separately", () => {
    const toolCallProbe = { toolName: "weather" };
    const probes = { toolCallProbe, missingNameHeaderErrorCodeProbe };
    // With its own tool the check does not call the output check's tool.
    expect(probesForRun(probes, [S128], "2026-07-28")).toEqual({
      missingNameHeaderErrorCodeProbe,
    });
    expect(probesForRun({ toolCallProbe }, [S128], "2026-07-28")).toEqual({
      toolCallProbe,
    });
    expect(probesForRun(probes, [S128], "2025-11-25")).toEqual({});
    expect(
      probesForRun(
        probes,
        ["modern-tool-output-schema-conformant"],
        "2026-07-28",
      ),
    ).toEqual({ toolCallProbe });
  });

  it("routes the missing Mcp-Name header check's tool separately", () => {
    const toolCallProbe = { toolName: "weather" };
    const probes = { toolCallProbe, missingNameHeaderStatusProbe };
    // With its own tool, S129 alone does not call the shared one.
    expect(probesForRun(probes, [S129], "2026-07-28")).toEqual({
      missingNameHeaderStatusProbe,
    });
    expect(probesForRun({ toolCallProbe }, [S129], "2026-07-28")).toEqual({
      toolCallProbe,
    });
    expect(
      probesForRun(probes, [S129, OUTPUT_SCHEMA_CHECK], "2026-07-28"),
    ).toEqual(probes);
    expect(probesForRun(probes, [OUTPUT_SCHEMA_CHECK], "2026-07-28")).toEqual({
      toolCallProbe,
    });
    expect(probesForRun(probes, [S129], "2025-11-25")).toEqual({});
  });

  it("routes the mismatched Mcp-Param header check's tool separately", () => {
    const toolCallProbe = { toolName: "weather" };
    const probes = { toolCallProbe, paramHeaderMismatchRejectedProbe };
    // With its own tool, S124 alone does not call the shared one.
    expect(probesForRun(probes, [S124], "2026-07-28")).toEqual({
      paramHeaderMismatchRejectedProbe,
    });
    expect(probesForRun({ toolCallProbe }, [S124], "2026-07-28")).toEqual({
      toolCallProbe,
    });
    expect(
      probesForRun(probes, [S124, OUTPUT_SCHEMA_CHECK], "2026-07-28"),
    ).toEqual(probes);
    expect(probesForRun(probes, [OUTPUT_SCHEMA_CHECK], "2026-07-28")).toEqual({
      toolCallProbe,
    });
    expect(probesForRun(probes, [S124], "2025-11-25")).toEqual({});
  });

  it("keeps the saved mismatched Mcp-Param header tool unless that check ran", () => {
    const saved = { paramHeaderMismatchRejectedProbe };
    const draft = {
      paramHeaderMismatchRejectedProbe: { toolName: "other-region" },
    };
    expect(
      probesAfterRun(saved, draft, { protocol: [S494] }, "2026-07-28"),
    ).toEqual(saved);
    expect(
      probesAfterRun(saved, draft, { protocol: [S124] }, "2025-11-25"),
    ).toEqual(saved);
    expect(
      probesAfterRun(saved, draft, { protocol: [S124] }, "2026-07-28"),
    ).toEqual(draft);
    // Cleared in the draft and run: the saved tool goes too.
    expect(
      probesAfterRun(saved, {}, { protocol: [S124] }, "2026-07-28"),
    ).toEqual({});
  });

  it("maps each check to the tool it calls", () => {
    expect(probeKeyFor(S128)).toBe("toolCallProbe");
    expect(probeKeyFor(S129)).toBe("toolCallProbe");
    expect(probeKeyFor(S124)).toBe("toolCallProbe");
    expect(probeKeyFor(S494)).toBe("logProbe");
    expect(probeKeyFor("logging-capability-declared")).toBe("logProbe");
    expect(probeKeyFor("modern-logs-require-log-level")).toBe("logProbe");
    expect(probeKeyFor("readiness-log-level-filtering")).toBe("logProbe");
    expect(probeKeyFor("modern-undeclared-capability-error")).toBe(
      "inputRequiredProbe",
    );
    expect(probeKeyFor("tasks-update-ack-shape")).toBe("tasksProbe");
    expect(probeKeyFor("modern-tool-output-schema-conformant")).toBe(
      "toolCallProbe",
    );
    expect(probeKeyFor("ping")).toBeUndefined();
  });

  it("sends the output-check tool only when that check runs", () => {
    expect(
      probesForRun(
        { logProbe, toolCallProbe },
        ["modern-tool-output-schema-conformant"],
        "2026-07-28",
        [],
      ),
    ).toEqual({ toolCallProbe });
    expect(
      probesForRun(
        { toolCallProbe },
        ["modern-logs-require-log-level"],
        "2026-07-28",
        [],
      ),
    ).toEqual({});
  });
});

describe("probesAfterRun", () => {
  const saved = { inputRequiredProbe };

  it("keeps the draft's tool only for checks that ran", () => {
    const draft = { logProbe, inputRequiredProbe: { toolName: "other" } };
    // Only a logging check ran: the new input tool, picked for a check left
    // out, is not saved; the saved one stays.
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["modern-logs-require-log-level"] },
        "2026-07-28",
      ),
    ).toEqual({ logProbe, inputRequiredProbe });
  });

  it("drops a tool cleared for a check that ran", () => {
    expect(probesAfterRun(saved, {}, {}, "2026-07-28")).toEqual({});
  });

  it("updates only a prompt override whose check ran and preserves siblings", () => {
    const savedPrompts = {
      "prompt-embedded-resource-uri-valid": { promptName: "saved-prompt" },
      "future-prompt-check": { promptName: "sibling-prompt" },
      "another-saved-sibling": { promptName: "other-prompt" },
    };
    const draftPrompts = {
      "prompt-embedded-resource-uri-valid": {
        promptName: "draft-prompt",
        arguments: { name: "Ada" },
      },
    };
    const expectedAfterPromptRun = {
      promptOverrides: {
        ...savedPrompts,
        "prompt-embedded-resource-uri-valid": draftPrompts["prompt-embedded-resource-uri-valid"],
      },
    };
    expect(
      probesAfterRun(
        { promptOverrides: savedPrompts },
        { promptOverrides: draftPrompts },
        { protocol: ["prompt-embedded-resource-uri-valid"] },
        "auto",
      ),
    ).toEqual(expectedAfterPromptRun);
    expect(
      probesAfterRun(
        { promptOverrides: savedPrompts },
        { promptOverrides: draftPrompts },
        { protocol: ["prompts-list"] },
        "auto",
      ),
    ).toEqual({ promptOverrides: savedPrompts });
    expect(
      probesAfterRun(
        { promptOverrides: savedPrompts },
        {},
        { protocol: ["prompt-embedded-resource-uri-valid"] },
        "auto",
      ),
    ).toEqual({
      promptOverrides: {
        "future-prompt-check": savedPrompts["future-prompt-check"],
        "another-saved-sibling": savedPrompts["another-saved-sibling"],
      },
    });
  });

  it("keeps the Tasks tool by the Tasks picks, on any pin", () => {
    const other = { toolName: "other-job" };
    // Tasks left out: the saved tool stays, the draft's is not saved.
    expect(
      probesAfterRun(
        { tasksProbe },
        { tasksProbe: other },
        { tasks: [] },
        "auto",
      ),
    ).toEqual({ tasksProbe });
    // Tasks ran: the draft's tool is saved.
    expect(
      probesAfterRun({ tasksProbe }, { tasksProbe: other }, {}, "auto"),
    ).toEqual({ tasksProbe: other });
  });

  it("keeps S501's own tool unless S501 ran", () => {
    const saved = { serverRequestsProbe: { toolName: "s501-ask" } };
    const draft = { serverRequestsProbe: { toolName: "new-s501-ask" } };
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["modern-input-requests-known-kinds"] },
        "2026-07-28",
      ),
    ).toEqual(saved);
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["modern-server-requests-use-mrtr"] },
        "2026-07-28",
      ),
    ).toEqual(draft);
  });

  it("keeps S500's own tool unless S500 ran", () => {
    const saved = { inputRequestKeysProbe: { toolName: "s500-ask" } };
    const draft = { inputRequestKeysProbe: { toolName: "new-s500-ask" } };
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["modern-server-requests-use-mrtr"] },
        "2026-07-28",
      ),
    ).toEqual(saved);
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["modern-input-request-keys-unique"] },
        "2026-07-28",
      ),
    ).toEqual(draft);
  });

  it("keeps the capability override unless that check ran", () => {
    const saved = { loggingCapabilityProbe };
    const draft = { loggingCapabilityProbe: { toolName: "new-capability-log" } };
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["modern-logs-require-log-level"] },
        "2026-07-28",
      ),
    ).toEqual(saved);
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["logging-capability-declared"] },
        "2025-03-26",
      ),
    ).toEqual(draft);
  });

  it("keeps the stream notifications override unless that check ran", () => {
    const saved = { streamNotificationsProbe };
    const draft = { streamNotificationsProbe: { toolName: "new-stream-log" } };
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["modern-logs-require-log-level"] },
        "2026-07-28",
      ),
    ).toEqual(saved);
    expect(
      probesAfterRun(saved, draft, { protocol: [S494] }, "2025-11-25"),
    ).toEqual(saved);
    expect(
      probesAfterRun(saved, draft, { protocol: [S494] }, "2026-07-28"),
    ).toEqual(draft);
  });

  it("keeps the missing Mcp-Name error code override unless that check ran", () => {
    const saved = { missingNameHeaderErrorCodeProbe };
    const draft = { missingNameHeaderErrorCodeProbe: { toolName: "new-hello" } };
    expect(
      probesAfterRun(
        saved,
        draft,
        { protocol: ["modern-logs-require-log-level"] },
        "2026-07-28",
      ),
    ).toEqual(saved);
    expect(
      probesAfterRun(saved, draft, { protocol: [S128] }, "2025-11-25"),
    ).toEqual(saved);
    expect(
      probesAfterRun(saved, draft, { protocol: [S128] }, "2026-07-28"),
    ).toEqual(draft);
  });
});

describe("useConformanceProbeStore", () => {
  beforeEach(() => window.localStorage.clear());
  it("keeps protocol drafts in session and persists Tasks settings", () => {
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:alpha",
      JSON.stringify({ logProbe }),
    );
    const { result, unmount } = renderHook(() => useConformanceProbeStore());
    expect(result.current.probesFor("alpha")).toEqual({});
    act(() => result.current.setProbes("alpha", { tasksProbe }));
    expect(result.current.probesFor("alpha")).toEqual({ tasksProbe });
    expect(result.current.probesFor("beta")).toEqual({});
    expect(
      JSON.parse(
        window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha")!,
      ),
    ).toEqual({ tasksProbe });
    unmount();
    const next = renderHook(() => useConformanceProbeStore());
    expect(next.result.current.probesFor("alpha")).toEqual({ tasksProbe });
  });
  it("persists the capability check's separate logging tool", () => {
    const { result, unmount } = renderHook(() => useConformanceProbeStore());
    act(() =>
      result.current.setProbes("alpha", { loggingCapabilityProbe }),
    );
    expect(readStoredProbes("alpha")).toEqual({ loggingCapabilityProbe });
    unmount();
    const next = renderHook(() => useConformanceProbeStore());
    expect(next.result.current.probesFor("alpha")).toEqual({
      loggingCapabilityProbe,
    });
  });
  it("keeps the stream notifications check's tool out of browser storage", () => {
    // The server's saved inputs in the backend are the only copy.
    const { result } = renderHook(() => useConformanceProbeStore());
    act(() => result.current.setProbes("alpha", { streamNotificationsProbe }));
    expect(result.current.probesFor("alpha")).toEqual({
      streamNotificationsProbe,
    });
    expect(
      window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha"),
    ).toBeNull();
  });
  it("keeps the missing Mcp-Name error code check's tool out of browser storage", () => {
    // The server's saved inputs in the backend are the only copy.
    const { result } = renderHook(() => useConformanceProbeStore());
    act(() =>
      result.current.setProbes("alpha", { missingNameHeaderErrorCodeProbe }),
    );
    expect(result.current.probesFor("alpha")).toEqual({
      missingNameHeaderErrorCodeProbe,
    });
    expect(
      window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha"),
    ).toBeNull();
  });
  it("keeps the OAuth insufficient-scope tool and scope out of browser storage", () => {
    // The server's saved inputs in the backend are the only copy.
    const insufficientScopeProbe = {
      toolName: "cancel_order",
      arguments: { order_id: "ord_1" },
      scope: "orders:write",
    };
    const { result, unmount } = renderHook(() => useConformanceProbeStore());
    act(() => result.current.setProbes("alpha", { insufficientScopeProbe }));
    expect(result.current.probesFor("alpha")).toEqual({
      insufficientScopeProbe,
    });
    expect(
      window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha"),
    ).toBeNull();
    unmount();
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:alpha",
      JSON.stringify({ insufficientScopeProbe }),
    );
    const next = renderHook(() => useConformanceProbeStore());
    expect(next.result.current.probesFor("alpha")).toEqual({});
  });
  it("keeps the Apps UI tool out of browser storage", () => {
    // The server's saved inputs in the backend are the only copy.
    const uiToolResultProbe = { toolName: "show_chart" };
    const { result, unmount } = renderHook(() => useConformanceProbeStore());
    act(() => result.current.setProbes("alpha", { uiToolResultProbe }));
    expect(result.current.probesFor("alpha")).toEqual({ uiToolResultProbe });
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    unmount();
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:alpha",
      JSON.stringify({ uiToolResultProbe }),
    );
    const next = renderHook(() => useConformanceProbeStore());
    expect(next.result.current.probesFor("alpha")).toEqual({});
  });
  it("keeps prompt picks out of browser storage", () => {
    // Convex holds the only saved copy; the browser keeps picks in memory.
    const promptOverrides = {
      "prompt-embedded-resource-uri-valid": {
        promptName: "hello-prompt",
        arguments: { name: "Ada" },
      },
    };
    const { result, unmount } = renderHook(() => useConformanceProbeStore());
    act(() => result.current.setProbes("alpha", { promptOverrides }));
    expect(result.current.probesFor("alpha")).toEqual({ promptOverrides });
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    unmount();
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:alpha",
      JSON.stringify({ promptOverrides }),
    );
    const next = renderHook(() => useConformanceProbeStore());
    expect(next.result.current.probesFor("alpha")).toEqual({});
  });
  it("keeps the insufficient-scope probe after a run", () => {
    const insufficientScopeProbe = { toolName: "cancel_order", scope: "x" };
    expect(
      probesAfterRun({}, { insufficientScopeProbe }, undefined, "2025-11-25"),
    ).toEqual({ insufficientScopeProbe });
  });
  it("isolates names inherited from Object", () => {
    const { result } = renderHook(() => useConformanceProbeStore());
    act(() => result.current.setProbes("constructor", { logProbe }));
    expect(result.current.probesFor("constructor")).toEqual({ logProbe });
    expect(result.current.probesFor("__proto__")).toEqual({});
  });
});

describe("Tasks probe", () => {
  beforeEach(() => window.localStorage.clear());

  it("is called only for the Tasks checks that need a task", () => {
    expect(probeKeyFor("tasks-update-ack-shape")).toBe("tasksProbe");
    // Probes a fabricated task id; never calls the tool.
    expect(probeKeyFor("tasks-invalid-task-id-rejected")).toBeUndefined();
    expect(tasksProbeRuns(undefined)).toBe(true);
    expect(tasksProbeRuns(["tasks-invalid-task-id-rejected"])).toBe(false);
  });

  it("classifies every Tasks check as calling the tool or not", () => {
    // Mirrors the SDK runner. A new check fails here until it is placed.
    const callsTool = [
      "tasks-result-type-discipline",
      "tasks-undeclared-creation-refused",
      "tasks-undeclared-capability-rejected",
      "tasks-ttl-shape",
      "tasks-inline-result",
      "tasks-mcp-name-routing",
      "tasks-status-payload-shape",
      "tasks-cancel-ack-shape",
      "tasks-update-ack-shape",
      "tasks-ttl-integer-shape",
      "tasks-undeclared-capability-names-requirements",
      "tasks-created-task-readable",
      "tasks-get-status-valid",
      "tasks-input-request-key-not-reused",
      "tasks-input-request-key-one-request",
      "tasks-input-request-keys-unique",
      "tasks-input-requests-complete",
      "tasks-listen-no-progress-or-log",
      "tasks-partial-update-keeps-unanswered",
    ];
    // Probe an unknown task id.
    const noTool = [
      "tasks-invalid-task-id-rejected",
      "tasks-undeclared-unknown-task-rejected",
    ];
    expect([...callsTool, ...noTool].sort()).toEqual(
      [...MCP_TASKS_CHECK_IDS].sort(),
    );
    for (const id of callsTool) expect(probeKeyFor(id)).toBe("tasksProbe");
    for (const id of noTool) expect(probeKeyFor(id)).toBeUndefined();
  });

  it("sends shared answers to polling checks and skips them for cancellation", () => {
    expect(
      tasksRunOptions({ tasksProbe }, { tasks: ["tasks-cancel-ack-shape"] }),
    ).toEqual({
      checkIds: ["tasks-cancel-ack-shape"],
      toolName: "long-job",
      toolArguments: { seconds: 2 },
    });
    expect(
      tasksRunOptions({ tasksProbe }, { tasks: ["tasks-update-ack-shape"] })
        .inputResponses,
    ).toEqual({ confirm: { action: "accept" } });
  });

  it("stays out of the protocol run", () => {
    expect(
      probesForRun({ logProbe, tasksProbe }, undefined, "2026-07-28"),
    ).toEqual({ logProbe });
  });

  it("sends the tool, its arguments and the answers with the Tasks run", () => {
    expect(tasksRunOptions({ tasksProbe }, undefined)).toEqual({
      toolName: "long-job",
      toolArguments: { seconds: 2 },
      inputResponses: { confirm: { action: "accept" } },
    });
    // No picked check calls it: only the picks go.
    expect(
      tasksRunOptions({ tasksProbe }, { tasks: ["tasks-invalid-task-id-rejected"] }),
    ).toEqual({ checkIds: ["tasks-invalid-task-id-rejected"] });
  });

});

describe("Tasks per-check settings", () => {
  beforeEach(() => window.localStorage.clear());
  it("sends only selected overrides and uses the update override answers", () => {
    const probes = {
      tasksProbe,
      tasksOverrides: {
        "tasks-inline-result": {
          toolName: "finish",
          arguments: { fast: true },
        },
        "tasks-update-ack-shape": {
          toolName: "ask",
          inputResponses: { name: "Ada" },
        },
      },
    };
    expect(tasksRunOptions(probes, { tasks: ["tasks-inline-result"] })).toEqual(
      {
        checkIds: ["tasks-inline-result"],
        toolName: tasksProbe.toolName,
        toolArguments: tasksProbe.arguments,
        checkOverrides: {
          "tasks-inline-result": {
            toolName: "finish",
            toolArguments: { fast: true },
          },
        },
      },
    );
    expect(
      tasksRunOptions(probes, { tasks: ["tasks-update-ack-shape"] })
        .checkOverrides?.["tasks-update-ack-shape"]?.inputResponses,
    ).toEqual({ name: "Ada" });
    expect(
      tasksRunOptions(
        {
          tasksProbe,
          tasksOverrides: { "tasks-update-ack-shape": { toolName: "ask" } },
        },
        { tasks: ["tasks-update-ack-shape"] },
      ).inputResponses,
    ).toBeUndefined();
  });
  it("keeps unselected overrides for this session, never writes them to storage, and reads old defaults with their answers", () => {
    const probes = {
      tasksProbe,
      tasksOverrides: {
        "tasks-inline-result": { toolName: "finish" },
        "tasks-update-ack-shape": { toolName: "" },
      },
    };
    const store = renderHook(() => useConformanceProbeStore());
    act(() =>
      store.result.current.setProbes(
        "overrides-test",
        probesAfterRun(
          {},
          probes,
          { tasks: ["tasks-invalid-task-id-rejected"] },
          "auto",
        ),
      ),
    );
    expect(
      store.result.current.probesFor("overrides-test").tasksOverrides,
    ).toEqual(probes.tasksOverrides);
    expect(
      window.localStorage.getItem(
        "mcpjam.conformance.probes.v1:overrides-test",
      ),
    ).toBeNull();
    // With a suite default, the entry holds the default and no overrides.
    act(() => store.result.current.setProbes("default-test", probes));
    expect(
      window.localStorage.getItem("mcpjam.conformance.probes.v1:default-test"),
    ).toBe(JSON.stringify({ tasksProbe }));
    // An entry an older build wrote is still read, to move it to the server.
    // A blank pick means no tool of its own: the check calls the suite tool.
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:legacy-test",
      JSON.stringify({ tasksProbe, tasksOverrides: probes.tasksOverrides }),
    );
    expect(readStoredProbes("legacy-test").tasksOverrides).toEqual({
      "tasks-inline-result": { toolName: "finish" },
    });
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:old-test",
      JSON.stringify({ tasksProbe }),
    );
    expect(readStoredProbes("old-test")).toEqual({ tasksProbe });
  });
  it("keeps the picks an older build stored when it rewrites the entry, so a failed save loses none", () => {
    const key = "mcpjam.conformance.probes.v1:legacy-test";
    const old = { "tasks-inline-result": { toolName: "old" } };
    const changed = { "tasks-ttl-shape": { toolName: "new" } };
    window.localStorage.setItem(
      key,
      JSON.stringify({ tasksProbe, tasksOverrides: old }),
    );
    const store = renderHook(() => useConformanceProbeStore());
    // No suite default is left, but the old picks keep the entry.
    act(() =>
      store.result.current.setProbes("legacy-test", {
        tasksOverrides: changed,
      }),
    );
    expect(JSON.parse(window.localStorage.getItem(key)!)).toEqual({
      tasksOverrides: old,
    });
    expect(
      store.result.current.probesFor("legacy-test").tasksOverrides,
    ).toEqual(changed);
    // A reload still finds the old picks, to move them on the next save.
    store.unmount();
    const reloaded = renderHook(() => useConformanceProbeStore());
    expect(
      reloaded.result.current.probesFor("legacy-test").tasksOverrides,
    ).toEqual(old);
  });
  it("drops the old picks once a save has moved them, and the entry when nothing else is left", () => {
    const old = { "tasks-inline-result": { toolName: "old" } };
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:with-default",
      JSON.stringify({ tasksProbe, tasksOverrides: old }),
    );
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:only-picks",
      JSON.stringify({ tasksOverrides: old }),
    );
    dropStoredTasksOverrides("with-default");
    dropStoredTasksOverrides("only-picks");
    dropStoredTasksOverrides("never-saved");
    expect(
      JSON.parse(
        window.localStorage.getItem(
          "mcpjam.conformance.probes.v1:with-default",
        )!,
      ),
    ).toEqual({ tasksProbe });
    expect(readStoredProbes("with-default")).toEqual({ tasksProbe });
    expect(
      window.localStorage.getItem("mcpjam.conformance.probes.v1:only-picks"),
    ).toBeNull();
    expect(window.localStorage.length).toBe(1);
  });
});

describe("the log level filtering advice's own tool", () => {
  const logLevelOverride = { toolName: "loud", level: "error" as const };
  const pick = (protocol?: string[], protocolAdvice?: string[]) =>
    ({ protocol, protocolAdvice }) as Parameters<typeof protocolRunOptions>[1];

  it("is sent with the run while the logging check and the advice run", () => {
    expect(
      protocolRunOptions(
        { logProbe, logLevelOverride },
        undefined,
        "2026-07-28",
      ).probes,
    ).toEqual({ logProbe, logLevelOverride });
  });

  it("is not sent when the advice is left out", () => {
    expect(
      protocolRunOptions(
        { logProbe, logLevelOverride },
        pick(undefined, []),
        "2026-07-28",
      ).probes,
    ).toEqual({ logProbe });
  });

  it("is used while the logging checks are left out, and the shared tool is not sent", () => {
    const probes = { logProbe, logLevelOverride };
    expect(
      protocolRunOptions(probes, pick(["tools-list"]), "2026-07-28").probes,
    ).toEqual({ logLevelOverride });
    expect(protocolProbesFor(probes, ["tools-list"])).toEqual(probes);
    expect(
      probeInputStatus(
        LOG_LEVEL_ADVICE,
        protocolProbesFor({ logLevelOverride }, ["tools-list"]),
      ),
    ).toBe("set");
  });

  it("sends Not set as null, so the advice asks for its tool instead of using the shared one", () => {
    const probes = { logProbe, logLevelOverride: null };
    const options = protocolRunOptions(probes, undefined, "2026-07-28");
    expect(options.probes).toEqual({ logProbe, logLevelOverride: null });
    expect(options.readinessIds).toBeUndefined();
    expect(probeInputStatus(LOG_LEVEL_ADVICE, probes)).toBe("missing");
  });

  it("is kept after a run and through storage, with its level", () => {
    const after = probesAfterRun(
      {},
      { logLevelOverride },
      undefined,
      "2026-07-28",
    );
    expect(after).toEqual({ logLevelOverride });
    const store = renderHook(() => useConformanceProbeStore());
    act(() => store.result.current.setProbes("log-override-test", after));
    expect(readStoredProbes("log-override-test")).toEqual({ logLevelOverride });
  });

  it("reads a stored Not set, and an older build's blank pick, as Not set", () => {
    const key = (name: string) => `mcpjam.conformance.probes.v1:${name}`;
    window.localStorage.setItem(
      key("log-not-set"),
      JSON.stringify({ logLevelOverride: null }),
    );
    expect(readStoredProbes("log-not-set")).toEqual({ logLevelOverride: null });
    // Older builds saved "Not set" as a blank tool: still no tool, so the
    // advice does not fall back to the shared log tool.
    window.localStorage.setItem(
      key("log-blank"),
      JSON.stringify({ logLevelOverride: { toolName: " ", level: "error" } }),
    );
    expect(readStoredProbes("log-blank")).toEqual({ logLevelOverride: null });
  });
});

describe("missing Mcp-Name header check input (S129)", () => {
  beforeEach(() => window.localStorage.clear());

  it("is set by the shared tool when it has no tool of its own", () => {
    expect(
      probeInputStatus(S129, { toolCallProbe: { toolName: "weather" } }),
    ).toBe("set");
  });

  it("is set by its own tool alone", () => {
    expect(probeInputStatus(S129, { missingNameHeaderStatusProbe })).toBe(
      "set",
    );
  });

  it("is missing when neither tool is chosen", () => {
    expect(probeInputStatus(S129, {})).toBe("missing");
  });

  it("is missing while its own choice has no tool yet", () => {
    expect(
      probeInputStatus(S129, {
        toolCallProbe: { toolName: "weather" },
        missingNameHeaderStatusProbe: { toolName: "" },
      }),
    ).toBe("missing");
  });

  it("keeps its tool out of browser storage", () => {
    // The server's saved inputs in the backend are the only copy.
    const { result } = renderHook(() => useConformanceProbeStore());
    act(() =>
      result.current.setProbes("alpha", { missingNameHeaderStatusProbe }),
    );
    expect(result.current.probesFor("alpha")).toEqual({
      missingNameHeaderStatusProbe,
    });
    expect(
      window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha"),
    ).toBeNull();
  });
});

describe("mismatched Mcp-Param header check input (S124)", () => {
  beforeEach(() => window.localStorage.clear());

  it("is set by the shared tool when it has no tool of its own", () => {
    expect(
      probeInputStatus(S124, { toolCallProbe: { toolName: "weather" } }),
    ).toBe("set");
  });

  it("is set by its own tool alone", () => {
    expect(probeInputStatus(S124, { paramHeaderMismatchRejectedProbe })).toBe(
      "set",
    );
  });

  it("is missing when neither tool is chosen", () => {
    expect(probeInputStatus(S124, {})).toBe("missing");
  });

  it("keeps its tool out of browser storage", () => {
    // The server's saved inputs in the backend are the only copy.
    const { result } = renderHook(() => useConformanceProbeStore());
    act(() =>
      result.current.setProbes("alpha", { paramHeaderMismatchRejectedProbe }),
    );
    expect(result.current.probesFor("alpha")).toEqual({
      paramHeaderMismatchRejectedProbe,
    });
    expect(
      window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha"),
    ).toBeNull();
  });
});

describe("stream notifications check input (S494)", () => {
  const STREAM_CHECK = "modern-stream-notifications-relate-to-request";

  it("is set by the shared logging tool when it has no tool of its own", () => {
    expect(
      probeInputStatus(STREAM_CHECK, { logProbe: { toolName: "modern-log" } }),
    ).toBe("set");
  });

  it("is set by its own tool alone", () => {
    expect(
      probeInputStatus(STREAM_CHECK, {
        streamNotificationsProbe: { toolName: "emit-log" },
      }),
    ).toBe("set");
  });

  it("is missing when neither tool is chosen", () => {
    expect(probeInputStatus(STREAM_CHECK, {})).toBe("missing");
  });
});

describe("missing Mcp-Name error code check input (S128)", () => {
  const NAME_CHECK = "modern-missing-name-header-error-code";

  it("is set by the output check's tool when it has no tool of its own", () => {
    expect(
      probeInputStatus(NAME_CHECK, { toolCallProbe: { toolName: "weather" } }),
    ).toBe("set");
  });

  it("is set by its own tool alone", () => {
    expect(
      probeInputStatus(NAME_CHECK, {
        missingNameHeaderErrorCodeProbe: { toolName: "hello" },
      }),
    ).toBe("set");
  });

  it("is missing when neither tool is chosen", () => {
    expect(probeInputStatus(NAME_CHECK, {})).toBe("missing");
  });
});
