import { describe, expect, it } from "vitest";
import {
  MCP_CHECK_IDS,
  MCP_TASKS_CHECK_IDS,
  type MCPCheckId,
} from "@mcpjam/sdk/browser";
import {
  checkToolProbe,
  conformanceSuiteConfigs,
  isSelected,
  pickCheckTool,
  probeInputStatus,
  probesAfterRun,
  protocolProbeFields,
  protocolRunOptions,
  protocolSdkFields,
  promptSelectionInputStatus,
  storedSelection,
  tasksSdkFields,
  withoutTaskAnswersCheck,
  type ConformanceProbes,
  type ConformanceSelection,
} from "../conformance-settings";
import {
  decodeStoredProbes,
  encodeStoredProbes,
} from "../conformance-stored-probes";

const echo = { toolName: "echo", arguments: { text: "hi" } };
const createTask = { toolName: "create_task", arguments: { n: 1 } };

describe("prompt selection input status", () => {
  it("needs a prompt until one is picked", () => {
    expect(promptSelectionInputStatus(false)).toBe("missing");
    expect(promptSelectionInputStatus(true)).toBeUndefined();
  });
});

/** Ids in the catalog's order, which is the order a runnable selection keeps. */
function inCatalogOrder(ids: string[]): string[] {
  return MCP_CHECK_IDS.filter((id) => ids.includes(id));
}

describe("protocolSdkFields", () => {
  it("persists and sends the S488 pick separately from the output probe", () => {
    const absentParamHeaderProbe = { toolName: "lookup", arguments: {} };
    const probes = { toolCallProbe: echo, absentParamHeaderProbe };
    const restored = decodeStoredProbes(encodeStoredProbes(probes));
    expect(restored).toEqual(probes);
    if (restored instanceof Error) throw restored;
    const checkIds: MCPCheckId[] = ["modern-param-header-not-expected-when-absent"];
    const selected = protocolRunOptions(restored, { protocol: checkIds }, "2026-07-28");
    expect(protocolSdkFields({
      checkIds: selected.checkIds,
      ...protocolProbeFields(selected.probes),
    })).toEqual({
      checkIds,
      absentParamHeaderProbe,
    });
  });
  it("hands the output-schema check's tool to the SDK as a tool-call fixture", () => {
    expect(
      protocolSdkFields({
        checkIds: ["modern-tool-output-schema-conformant"],
        toolCallProbe: echo,
      }),
    ).toEqual({
      checkIds: ["modern-tool-output-schema-conformant"],
      fixtures: { toolCalls: [echo] },
    });
  });

  it("does not let S488 call a tool chosen only for the output-schema check", () => {
    expect(protocolSdkFields({ toolCallProbe: echo })).toEqual({
      fixtures: { toolCalls: [echo] },
      absentParamHeaderProbe: null,
    });
  });

  it("passes the log and input probes through under their own names", () => {
    const loud = { toolName: "loud", level: "error" as const };
    expect(
      protocolSdkFields({
        readinessIds: [],
        logProbe: echo,
        logLevelFilteringProbe: loud,
        inputRequiredProbe: echo,
      }),
    ).toEqual({
      readinessIds: [],
      logProbe: echo,
      logLevelFilteringProbe: loud,
      inputRequiredProbe: echo,
    });
  });

  it("hands the progress check its own tool, apart from the output check's", () => {
    expect(
      protocolSdkFields({
        checkIds: ["progress-values-increase"],
        progressProbe: echo,
      }),
    ).toEqual({
      checkIds: ["progress-values-increase"],
      progressProbe: echo,
    });
  });

  it("leaves out every field the request did not set", () => {
    expect(protocolSdkFields({})).toEqual({});
  });
});

describe("protocolProbeFields", () => {
  it("sends the advice's own log tool as logLevelFilteringProbe and no Tasks tool", () => {
    expect(
      protocolProbeFields({
        logProbe: echo,
        logLevelOverride: { toolName: "loud", level: "error" },
        tasksProbe: createTask,
      }),
    ).toEqual({
      logProbe: echo,
      logLevelFilteringProbe: { toolName: "loud", level: "error" },
    });
  });

  it("sends nothing without probes", () => {
    expect(protocolProbeFields(undefined)).toEqual({});
  });
});

describe("tasksSdkFields", () => {
  it("passes the Tasks inputs through and leaves out unset ones", () => {
    expect(
      tasksSdkFields({
        toolName: "create_task",
        toolArguments: { n: 1 },
        inputResponses: { answer: "yes" },
      }),
    ).toEqual({
      toolName: "create_task",
      toolArguments: { n: 1 },
      inputResponses: { answer: "yes" },
    });
    expect(tasksSdkFields({})).toEqual({});
  });
});

describe("storedSelection", () => {
  it("reads saved checks and advice as one selection of known ids", () => {
    // Saved ids are plain strings: one renamed or removed since is dropped.
    const saved: string[] = ["tools-list", "a-check-this-build-does-not-know"];
    expect(
      storedSelection({
        defaultChecks: {
          protocol: saved as MCPCheckId[],
          apps: [],
          oauth: false,
        },
        defaultAdvice: {
          tasksAdvice: ["tasks-readiness-failed-status-message"],
        },
      }),
    ).toEqual({
      protocol: ["tools-list"],
      apps: [],
      oauth: false,
      tasksAdvice: ["tasks-readiness-failed-status-message"],
    });
  });

  it("selects every check of every suite for a server with no saved row", () => {
    expect(storedSelection(null)).toEqual({});
  });
});

describe("stored probes", () => {
  const URI_CHECK = "prompt-embedded-resource-uri-valid";

  it("round-trips tool arguments and answers through their stored JSON text", () => {
    const probes: ConformanceProbes = {
      toolCallProbe: echo,
      tasksProbe: { ...createTask, inputResponses: { answer: "yes" } },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.toolCallProbe).toEqual({
      toolName: "echo",
      arguments: '{"text":"hi"}',
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("round-trips the progress check's own tool", () => {
    const stored = encodeStoredProbes({ progressProbe: echo });
    expect(stored.progressProbe).toEqual({
      toolName: "echo",
      arguments: '{"text":"hi"}',
    });
    expect(decodeStoredProbes(stored)).toEqual({ progressProbe: echo });
  });

  it("round-trips the independent logging capability probe", () => {
    const probes: ConformanceProbes = {
      loggingCapabilityProbe: { toolName: "hello-typed", arguments: { count: 1 } },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.loggingCapabilityProbe).toEqual({
      toolName: "hello-typed",
      arguments: '{"count":1}',
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("round-trips the stream notifications check's own probe", () => {
    const probes: ConformanceProbes = {
      streamNotificationsProbe: { toolName: "hello-log", arguments: { n: 2 } },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.streamNotificationsProbe).toEqual({
      toolName: "hello-log",
      arguments: '{"n":2}',
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("round-trips S501's own input tool", () => {
    const probes: ConformanceProbes = {
      serverRequestsProbe: { toolName: "hello-elicit", arguments: { a: 1 } },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.serverRequestsProbe).toEqual({
      toolName: "hello-elicit",
      arguments: '{"a":1}',
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("round-trips S500's own input tool", () => {
    const probes: ConformanceProbes = {
      inputRequestKeysProbe: { toolName: "hello-elicit", arguments: { a: 1 } },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.inputRequestKeysProbe).toEqual({
      toolName: "hello-elicit",
      arguments: '{"a":1}',
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("round-trips the missing Mcp-Name error code check's own probe", () => {
    const probes: ConformanceProbes = {
      missingNameHeaderErrorCodeProbe: {
        toolName: "hello",
        arguments: { name: "Ada" },
      },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.missingNameHeaderErrorCodeProbe).toEqual({
      toolName: "hello",
      arguments: '{"name":"Ada"}',
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("round-trips the mismatched Mcp-Param header check's own probe", () => {
    const probes: ConformanceProbes = {
      paramHeaderMismatchRejectedProbe: {
        toolName: "hello-region",
        arguments: { region: "eu" },
      },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.paramHeaderMismatchRejectedProbe).toEqual({
      toolName: "hello-region",
      arguments: '{"region":"eu"}',
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("round-trips the missing Mcp-Name header check's own probe", () => {
    const probes: ConformanceProbes = {
      missingNameHeaderStatusProbe: { toolName: "hello", arguments: { n: 2 } },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.missingNameHeaderStatusProbe).toEqual({
      toolName: "hello",
      arguments: '{"n":2}',
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("stores prompt picks with JSON text arguments, keeping any argument name", () => {
    const args = Object.fromEntries([
      ["__proto__", "x"],
      ["$locale", "es"],
      ["año", "2026"],
    ]);
    const probes: ConformanceProbes = {
      promptOverrides: {
        [URI_CHECK]: { promptName: "hello-prompt", arguments: args },
      },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.promptOverrides).toEqual({
      [URI_CHECK]: {
        promptName: "hello-prompt",
        arguments: JSON.stringify(args),
      },
    });
    const decoded = decodeStoredProbes(stored) as ConformanceProbes;
    const decodedArgs = decoded.promptOverrides?.[URI_CHECK]?.arguments ?? {};
    expect(Object.keys(decodedArgs)).toEqual(["__proto__", "$locale", "año"]);
    expect(Object.hasOwn(decodedArgs, "__proto__")).toBe(true);
    expect(decodedArgs["$locale"]).toBe("es");
  });

  it("always saves the prompt picks, so saving none clears them", () => {
    expect(encodeStoredProbes({}).promptOverrides).toEqual({});
  });

  it("never saves or sends a pick with a blank prompt name", () => {
    const probes: ConformanceProbes = {
      promptOverrides: { [URI_CHECK]: { promptName: "  " } },
    };
    expect(encodeStoredProbes(probes).promptOverrides).toEqual({});
    expect(
      protocolRunOptions(probes, { protocol: [URI_CHECK] }, "auto")
        .promptOverrides,
    ).toBeUndefined();
  });

  it("sends a pick only when its check is in the run", () => {
    const promptOverrides = { [URI_CHECK]: { promptName: "hello-prompt" } };
    expect(
      protocolRunOptions({ promptOverrides }, { protocol: [URI_CHECK] }, "auto")
        .promptOverrides,
    ).toEqual(promptOverrides);
    expect(
      protocolRunOptions(
        { promptOverrides },
        { protocol: ["prompts-list"] },
        "auto",
      ).promptOverrides,
    ).toBeUndefined();
  });

  it("keeps the saved pick when its check did not run", () => {
    const saved: ConformanceProbes = {
      promptOverrides: { [URI_CHECK]: { promptName: "saved-prompt" } },
    };
    const draft: ConformanceProbes = {
      promptOverrides: { [URI_CHECK]: { promptName: "draft-prompt" } },
    };
    expect(
      probesAfterRun(saved, draft, { protocol: ["prompts-list"] }, "auto")
        .promptOverrides,
    ).toEqual(saved.promptOverrides);
    expect(
      probesAfterRun(saved, draft, { protocol: [URI_CHECK] }, "auto")
        .promptOverrides,
    ).toEqual(draft.promptOverrides);
    expect(
      probesAfterRun(saved, {}, { protocol: [URI_CHECK] }, "auto")
        .promptOverrides,
    ).toBeUndefined();
  });

  it("refuses a stored pick whose arguments are not all strings", () => {
    expect(
      decodeStoredProbes({
        promptOverrides: {
          [URI_CHECK]: { promptName: "hello-prompt", arguments: '{"n":1}' },
        },
      }),
    ).toBeInstanceOf(Error);
  });

  it("round-trips the OAuth insufficient-scope tool and scope", () => {
    const probes: ConformanceProbes = {
      insufficientScopeProbe: {
        toolName: "cancel_order",
        arguments: { order_id: "ord_1" },
        scope: "orders:write",
      },
    };
    const stored = encodeStoredProbes(probes);
    expect(stored.insufficientScopeProbe).toEqual({
      toolName: "cancel_order",
      arguments: '{"order_id":"ord_1"}',
      scope: "orders:write",
    });
    expect(decodeStoredProbes(stored)).toEqual(probes);
  });

  it("does not save an insufficient-scope scope with no tool", () => {
    expect(
      encodeStoredProbes({
        insufficientScopeProbe: { toolName: " ", scope: "orders:write" },
      }),
    ).toEqual({ promptOverrides: {} });
  });

  it("saves and reads each Tasks check's own tool", () => {
    const probes: ConformanceProbes = {
      tasksOverrides: {
        "tasks-inline-result": { toolName: "finish", arguments: { a: 1 } },
      },
    };
    const saved = {
      "tasks-inline-result": { toolName: "finish", arguments: '{"a":1}' },
    };
    expect(encodeStoredProbes(probes)).toEqual({
      promptOverrides: {},
      tasksOverrides: saved,
    });
    expect(decodeStoredProbes({ tasksOverrides: saved })).toEqual(probes);
  });

  it("leaves the Tasks picks out of a save without them, so the backend keeps its own", () => {
    expect(encodeStoredProbes({})).toEqual({ promptOverrides: {} });
    expect(encodeStoredProbes({})).not.toHaveProperty("tasksOverrides");
  });

  it("sends an empty Tasks picks map, which clears the saved one", () => {
    expect(encodeStoredProbes({ tasksOverrides: {} })).toEqual({
      promptOverrides: {},
      tasksOverrides: {},
    });
    // A check with no tool chosen yet is not saved; the map is still sent.
    expect(
      encodeStoredProbes({
        tasksOverrides: { "tasks-ttl-shape": { toolName: " " } },
      }),
    ).toEqual({ promptOverrides: {}, tasksOverrides: {} });
  });

  it("reads a saved empty Tasks picks map as a clear, and no map as none saved", () => {
    expect(decodeStoredProbes({ tasksOverrides: {} })).toEqual({
      tasksOverrides: {},
    });
    expect(decodeStoredProbes({})).toEqual({});
    expect(decodeStoredProbes({})).not.toHaveProperty("tasksOverrides");
    expect(decodeStoredProbes({ tasksProbe: { toolName: "job" } })).toEqual({
      tasksProbe: { toolName: "job" },
    });
    expect(
      decodeStoredProbes({ tasksProbe: { toolName: "job" } }),
    ).not.toHaveProperty("tasksOverrides");
  });

  it("does not save the missing Mcp-Name check's own field left on Not set", () => {
    // The backend refuses a blank tool, which would fail the whole save.
    expect(
      encodeStoredProbes({
        missingNameHeaderErrorCodeProbe: { toolName: "" },
      }),
    ).toEqual({ promptOverrides: {} });
  });

  it("does not save the mismatched Mcp-Param header check's own field left on Not set", () => {
    // The backend refuses a blank tool, which would fail the whole save.
    expect(
      encodeStoredProbes({
        paramHeaderMismatchRejectedProbe: { toolName: " " },
      }),
    ).toEqual({ promptOverrides: {} });
  });

  it("keeps the OAuth choice from a run only when the OAuth suite ran", () => {
    const saved = { insufficientScopeProbe: { toolName: "saved_tool" } };
    const draft = { insufficientScopeProbe: { toolName: "new_tool" } };
    expect(
      probesAfterRun(saved, draft, { oauth: false }, "2025-11-25"),
    ).toEqual(saved);
    expect(probesAfterRun(saved, draft, {}, "2025-11-25")).toEqual(draft);
  });

  it("refuses stored arguments that are not a JSON object", () => {
    expect(
      decodeStoredProbes({
        toolCallProbe: { toolName: "echo", arguments: "[1]" },
      }),
    ).toBeInstanceOf(Error);
  });
});

describe("the checks added last to each suite", () => {
  const PROTOCOL = "modern-missing-meta-rejected";
  const APPS = "ui-tool-result-content-present";
  const TASKS = "tasks-created-task-readable";
  const selection = {
    protocol: [PROTOCOL],
    apps: [APPS],
    tasks: [TASKS],
  } as ConformanceSelection;

  it("are kept in saved defaults and handed to a run with their own tool", () => {
    expect(storedSelection({ defaultChecks: selection })).toEqual(selection);
    const configs = conformanceSuiteConfigs(
      {
        selection,
        probes: { tasksOverrides: { [TASKS]: { toolName: "own-tool" } } },
      },
      "2026-07-28",
    );
    expect(configs.protocol.checkIds).toEqual([PROTOCOL]);
    expect(configs.apps).toEqual({ checkIds: [APPS] });
    expect(configs.tasks).toEqual({
      checkIds: [TASKS],
      checkOverrides: { [TASKS]: { toolName: "own-tool" } },
    });
  });

  it("run with the whole Tasks suite", () => {
    expect(withoutTaskAnswersCheck(undefined).tasks).toContain(TASKS);
  });

  it("hand the saved UI tool to the Apps check only while it runs", () => {
    const uiTool = { toolName: "show-widget", arguments: { id: 1 } };
    const runs = (apps: ConformanceSelection["apps"]) =>
      conformanceSuiteConfigs(
        { selection: { apps }, probes: { uiToolResultProbe: uiTool } },
        "2026-07-28",
      ).apps;

    expect(runs([APPS])).toEqual({
      checkIds: [APPS],
      fixtures: { toolCalls: [uiTool] },
    });
    expect(runs(undefined)).toEqual({ fixtures: { toolCalls: [uiTool] } });
    expect(runs(["ui-tool-metadata-valid"])).toEqual({
      checkIds: ["ui-tool-metadata-valid"],
    });
    expect(
      conformanceSuiteConfigs(
        { selection: { apps: [APPS] }, probes: {} },
        "2026-07-28",
      ).apps,
    ).toEqual({ checkIds: [APPS] });
  });
});

describe("withoutTaskAnswersCheck", () => {
  it("drops the update check, under its old id too", () => {
    expect(
      withoutTaskAnswersCheck({
        tasks: ["tasks-input-required-update-completes", "tasks-ttl-shape"],
      } as ConformanceSelection).tasks,
    ).toEqual(["tasks-ttl-shape"]);
    expect(withoutTaskAnswersCheck(undefined).tasks).toEqual(
      MCP_TASKS_CHECK_IDS.filter((id) => id !== "tasks-update-ack-shape"),
    );
  });
});

describe("conformanceSuiteConfigs", () => {
  const probes: ConformanceProbes = {
    logProbe: echo,
    inputRequiredProbe: echo,
    toolCallProbe: echo,
    tasksProbe: createTask,
  };

  it("shares default answers with polling checks even when the update check is excluded", () => {
    const { tasks } = conformanceSuiteConfigs(
      {
        selection: {},
        probes: { tasksProbe: { ...createTask, inputResponses: { ok: 1 } } },
      },
      "2026-07-28",
    );
    expect(tasks.checkIds).not.toContain("tasks-update-ack-shape");
    expect(tasks.inputResponses).toEqual({ ok: 1 });
  });

  it("sends a tool only for a picked check that runs at the pin", () => {
    const picked: MCPCheckId[] = [
      "tools-list",
      "modern-tool-output-schema-conformant",
    ];
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: picked, protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: inCatalogOrder(picked),
      readinessIds: [],
      fixtures: { toolCalls: [echo] },
    });
  });

  it("sends the input tool for S132 picked alone", () => {
    const picked: MCPCheckId[] = ["modern-input-requests-known-kinds"];
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: picked, protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: picked,
      readinessIds: [],
      inputRequiredProbe: echo,
    });
  });

  it("sends the input tool for S501 picked alone", () => {
    const picked: MCPCheckId[] = ["modern-server-requests-use-mrtr"];
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: picked, protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: picked,
      readinessIds: [],
      inputRequiredProbe: echo,
    });
  });

  it("sends the input tool for S500 picked alone", () => {
    const picked: MCPCheckId[] = ["modern-input-request-keys-unique"];
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: picked, protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: picked,
      readinessIds: [],
      inputRequiredProbe: echo,
    });
  });

  it("sends the log tool for the log level advice when advice is left at all", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: ["tools-list"] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({ checkIds: ["tools-list"], logProbe: echo });
  });

  it.each([
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
    "2026-07-28",
  ] as const)("sends the log tool for S005 on %s", (pin) => {
    const picked: MCPCheckId[] = ["logging-capability-declared"];
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: picked, protocolAdvice: [] }, probes },
      pin,
    );
    expect(protocol).toEqual({
      checkIds: inCatalogOrder(picked),
      readinessIds: [],
      logProbe: echo,
    });
  });

  it("keeps the advice's separate log tool when S005 is selected", () => {
    const logLevelOverride = { toolName: "advice-log", level: "error" as const };
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: {
          protocol: ["logging-capability-declared"],
          protocolAdvice: ["readiness-log-level-filtering"],
        },
        probes: { ...probes, logLevelOverride },
      },
      "2026-07-28",
    );

    expect(protocol).toMatchObject({
      checkIds: ["logging-capability-declared"],
      readinessIds: ["readiness-log-level-filtering"],
      logProbe: echo,
      logLevelFilteringProbe: logLevelOverride,
    });
  });

  it("drops checks outside a legacy pin's era and calls no tool there", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: {
          protocol: [
            "server-initialize",
            "tools-list",
            "modern-logs-require-log-level",
          ],
        },
        probes,
      },
      "2025-11-25",
    );
    expect(protocol).toEqual({
      checkIds: inCatalogOrder(["server-initialize", "tools-list"]),
    });
  });

  // The output schema rule is in 2025-06-18 and 2025-11-25 too, so the check
  // runs there and its tool is called.
  it.each(["2025-06-18", "2025-11-25"] as const)(
    "keeps the output schema check on %s and sends its tool",
    (pin) => {
      const picked: MCPCheckId[] = [
        "tools-list",
        "modern-tool-output-schema-conformant",
      ];
      const { protocol } = conformanceSuiteConfigs(
        { selection: { protocol: picked, protocolAdvice: [] }, probes },
        pin,
      );
      expect(protocol).toEqual({
        checkIds: inCatalogOrder(picked),
        readinessIds: [],
        fixtures: { toolCalls: [echo] },
      });
    },
  );

  it("drops the output schema check on 2025-03-26, which has no outputSchema", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: {
          protocol: ["tools-list", "modern-tool-output-schema-conformant"],
          protocolAdvice: [],
        },
        probes,
      },
      "2025-03-26",
    );
    expect(protocol).toEqual({ checkIds: ["tools-list"], readinessIds: [] });
  });

  it("runs every check but the update check, and calls no tool, for a server with no saved settings", () => {
    const configs = conformanceSuiteConfigs({ probes: {} }, "2025-11-25");
    const tasks = MCP_TASKS_CHECK_IDS.filter(
      (id) => id !== "tasks-update-ack-shape",
    );
    expect(configs).toMatchObject({ protocol: {}, apps: {} });
    expect(configs.selection).toEqual({ tasks });
    expect(configs.tasks).toEqual({ checkIds: tasks });
  });

  it("reports a suite the settings leave out", () => {
    const { selection, apps } = conformanceSuiteConfigs(
      { selection: { apps: [], tasks: ["tasks-invalid-task-id-rejected"] }, probes },
      "2026-07-28",
    );
    expect(isSelected(selection?.apps)).toBe(false);
    expect(isSelected(selection?.tasks)).toBe(true);
    expect(apps).toEqual({ checkIds: [] });
  });

  it("gives the Tasks suite its tool only when a picked check calls it", () => {
    expect(
      conformanceSuiteConfigs(
        { selection: { tasks: ["tasks-invalid-task-id-rejected"] }, probes },
        "2026-07-28",
      ).tasks,
    ).toEqual({ checkIds: ["tasks-invalid-task-id-rejected"] });
    expect(
      conformanceSuiteConfigs(
        { selection: { tasks: ["tasks-ttl-shape"] }, probes },
        "2026-07-28",
      ).tasks,
    ).toEqual({
      checkIds: ["tasks-ttl-shape"],
      toolName: "create_task",
      toolArguments: { n: 1 },
    });
  });
});

describe("the logging capability check's own tool", () => {
  it("routes its probe separately from the shared logging probe", () => {
    const logProbe = { toolName: "modern-log" };
    const loggingCapabilityProbe = { toolName: "capability-log" };
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: {
          protocol: [
            "logging-capability-declared",
            "modern-logs-require-log-level",
          ],
        },
        probes: { logProbe, loggingCapabilityProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toMatchObject({ logProbe, loggingCapabilityProbe });
  });
});

describe("the stream notifications check's own tool", () => {
  const S494 = "modern-stream-notifications-relate-to-request";
  const logProbe = { toolName: "modern-log" };
  const streamNotificationsProbe = { toolName: "stream-log" };

  it("routes its probe separately from the shared logging probe", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [S494, "modern-logs-require-log-level"] },
        probes: { logProbe, streamNotificationsProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toMatchObject({ logProbe, streamNotificationsProbe });
  });

  it("sends the shared log tool when it has none of its own", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: [S494], protocolAdvice: [] }, probes: { logProbe } },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [S494],
      readinessIds: [],
      logProbe,
    });
  });

  it("does not send its tool when it is not picked", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: ["modern-logs-require-log-level"] },
        probes: { logProbe, streamNotificationsProbe },
      },
      "2026-07-28",
    );
    expect(protocol).not.toHaveProperty("streamNotificationsProbe");
  });

  it("does not send its tool on a 2025 run, where it does not apply", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [S494] },
        probes: { logProbe, streamNotificationsProbe },
      },
      "2025-11-25",
    );
    expect(protocol).not.toHaveProperty("streamNotificationsProbe");
  });
});

describe("S501's own input tool", () => {
  const inputRequiredProbe = { toolName: "shared-ask" };
  const serverRequestsProbe = { toolName: "s501-ask" };

  it("routes its probe next to the shared input probe", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: {
          protocol: [
            "modern-server-requests-use-mrtr",
            "modern-input-requests-known-kinds",
          ],
        },
        probes: { inputRequiredProbe, serverRequestsProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toMatchObject({ inputRequiredProbe, serverRequestsProbe });
  });

  it("is not sent when S501 is not picked", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: ["modern-input-requests-known-kinds"] },
        probes: { inputRequiredProbe, serverRequestsProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toMatchObject({ inputRequiredProbe });
    expect(protocol).not.toHaveProperty("serverRequestsProbe");
  });

  it("counts as set from its own tool or the shared one", () => {
    const id = "modern-server-requests-use-mrtr";
    expect(probeInputStatus(id, {})).toBe("missing");
    expect(probeInputStatus(id, { serverRequestsProbe })).toBe("set");
    expect(probeInputStatus(id, { inputRequiredProbe })).toBe("set");
  });
});

describe("S500's own input tool", () => {
  const inputRequiredProbe = { toolName: "shared-ask" };
  const inputRequestKeysProbe = { toolName: "s500-ask" };
  const serverRequestsProbe = { toolName: "s501-ask" };

  it("routes its probe next to the shared and S501 input probes", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: {
          protocol: [
            "modern-input-request-keys-unique",
            "modern-server-requests-use-mrtr",
            "modern-input-requests-known-kinds",
          ],
        },
        probes: { inputRequiredProbe, inputRequestKeysProbe, serverRequestsProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toMatchObject({
      inputRequiredProbe,
      inputRequestKeysProbe,
      serverRequestsProbe,
    });
  });

  it("is not sent when S500 is not picked", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: ["modern-server-requests-use-mrtr"] },
        probes: { inputRequiredProbe, inputRequestKeysProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toMatchObject({ inputRequiredProbe });
    expect(protocol).not.toHaveProperty("inputRequestKeysProbe");
  });

  it("is not sent on a 2025 version, where S500 does not run", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: ["modern-input-request-keys-unique"] },
        probes: { inputRequestKeysProbe },
      },
      "2025-11-25",
    );
    expect(protocol).not.toHaveProperty("inputRequestKeysProbe");
  });

  it("counts as set from its own tool or the shared one", () => {
    const id = "modern-input-request-keys-unique";
    expect(probeInputStatus(id, {})).toBe("missing");
    expect(probeInputStatus(id, { inputRequestKeysProbe })).toBe("set");
    expect(probeInputStatus(id, { inputRequiredProbe })).toBe("set");
    // S501's own tool is not S500's.
    expect(probeInputStatus(id, { serverRequestsProbe })).toBe("missing");
  });
});

describe("the missing Mcp-Name error code check's own tool", () => {
  const S128 = "modern-missing-name-header-error-code";
  const OUTPUT = "modern-tool-output-schema-conformant";
  const toolCallProbe = { toolName: "weather" };
  const missingNameHeaderErrorCodeProbe = { toolName: "hello" };

  it("routes its tool separately from the output check's tool", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [S128, OUTPUT] },
        probes: { toolCallProbe, missingNameHeaderErrorCodeProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toMatchObject({
      fixtures: { toolCalls: [toolCallProbe] },
      missingNameHeaderErrorCodeProbe,
    });
  });

  it("sends the output check's tool when it has none of its own", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [S128], protocolAdvice: [] },
        probes: { toolCallProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [S128],
      readinessIds: [],
      fixtures: { toolCalls: [toolCallProbe] },
    });
  });

  it("does not send the output check's tool when it has its own", () => {
    // That tool reaches every check that reads the SDK's tool fixtures, so
    // it is sent only for a check that calls it.
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [S128], protocolAdvice: [] },
        probes: { toolCallProbe, missingNameHeaderErrorCodeProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [S128],
      readinessIds: [],
      missingNameHeaderErrorCodeProbe,
    });
  });

  it("keeps the saved output tool when only this check ran, with its own tool", () => {
    // The output tool was not sent, so the run must not change its saved pick.
    expect(
      probesAfterRun(
        { toolCallProbe },
        { missingNameHeaderErrorCodeProbe },
        { protocol: [S128] },
        "2026-07-28",
      ),
    ).toEqual({ toolCallProbe, missingNameHeaderErrorCodeProbe });
  });

  it("saves the output tool in use when this check ran with it", () => {
    const draft = { toolCallProbe: { toolName: "echo" } };
    // S129 and S124 did not run, so they keep the tool they called.
    expect(
      probesAfterRun({ toolCallProbe }, draft, { protocol: [S128] }, "2026-07-28"),
    ).toEqual({
      ...draft,
      missingNameHeaderStatusProbe: toolCallProbe,
      paramHeaderMismatchRejectedProbe: toolCallProbe,
    });
  });

  it("does not send its tool when it is not picked", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [OUTPUT] },
        probes: { toolCallProbe, missingNameHeaderErrorCodeProbe },
      },
      "2026-07-28",
    );
    expect(protocol).not.toHaveProperty("missingNameHeaderErrorCodeProbe");
    expect(protocol).toMatchObject({ fixtures: { toolCalls: [toolCallProbe] } });
  });

  it("does not send its tool on a 2025 run, where it does not apply", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [S128] },
        probes: { missingNameHeaderErrorCodeProbe },
      },
      "2025-11-25",
    );
    expect(protocol).not.toHaveProperty("missingNameHeaderErrorCodeProbe");
  });
});

describe("the missing Mcp-Name header check's own tool (S129)", () => {
  const S129 = "modern-missing-name-header-status";
  const OUTPUT = "modern-tool-output-schema-conformant";
  const toolCallProbe = { toolName: "weather" };
  const missingNameHeaderStatusProbe = { toolName: "hello" };
  const probes = { toolCallProbe, missingNameHeaderStatusProbe };

  it("sends its own tool, and not the shared one, when it runs alone", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: [S129], protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [S129],
      readinessIds: [],
      missingNameHeaderStatusProbe,
    });
  });

  it("sends both tools when the output check runs too", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: [S129, OUTPUT], protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [S129, OUTPUT],
      readinessIds: [],
      missingNameHeaderStatusProbe,
      fixtures: { toolCalls: [toolCallProbe] },
    });
  });

  it("sends the shared tool when it has none of its own", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [S129], protocolAdvice: [] },
        probes: { toolCallProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [S129],
      readinessIds: [],
      fixtures: { toolCalls: [toolCallProbe] },
    });
  });

  it("does not send its tool when it is not picked", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: [OUTPUT], protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [OUTPUT],
      readinessIds: [],
      fixtures: { toolCalls: [toolCallProbe] },
    });
  });

  it("sends no tool on a 2025 run, where it does not apply", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: [S129] }, probes },
      "2025-11-25",
    );
    expect(protocol).not.toHaveProperty("missingNameHeaderStatusProbe");
    expect(protocol).not.toHaveProperty("fixtures");
  });

  it("keeps its saved tool unless the check ran", () => {
    const saved = { missingNameHeaderStatusProbe };
    const draft = { missingNameHeaderStatusProbe: { toolName: "other" } };
    expect(
      probesAfterRun(saved, draft, { protocol: [OUTPUT] }, "2026-07-28"),
    ).toEqual(saved);
    expect(
      probesAfterRun(saved, draft, { protocol: [S129] }, "2025-11-25"),
    ).toEqual(saved);
    expect(
      probesAfterRun(saved, draft, { protocol: [S129] }, "2026-07-28"),
    ).toEqual(draft);
  });
});

describe("the mismatched Mcp-Param header check's own tool (S124)", () => {
  const S124 = "modern-param-header-mismatch-rejected";
  const OUTPUT = "modern-tool-output-schema-conformant";
  const toolCallProbe = { toolName: "weather" };
  const paramHeaderMismatchRejectedProbe = {
    toolName: "hello-region",
    arguments: { region: "eu" },
  };
  const probes = { toolCallProbe, paramHeaderMismatchRejectedProbe };

  it("sends its own tool, and not the shared one, when it runs alone", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: [S124], protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [S124],
      readinessIds: [],
      paramHeaderMismatchRejectedProbe,
    });
  });

  it("sends the shared tool when it has none of its own", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [S124], protocolAdvice: [] },
        probes: { toolCallProbe },
      },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [S124],
      readinessIds: [],
      fixtures: { toolCalls: [toolCallProbe] },
    });
  });

  it("does not send its tool when it is not picked", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: [OUTPUT], protocolAdvice: [] }, probes },
      "2026-07-28",
    );
    expect(protocol).toEqual({
      checkIds: [OUTPUT],
      readinessIds: [],
      fixtures: { toolCalls: [toolCallProbe] },
    });
  });

  it("sends no tool on a 2025 run, where it does not apply", () => {
    const { protocol } = conformanceSuiteConfigs(
      { selection: { protocol: [S124] }, probes },
      "2025-11-25",
    );
    expect(protocol).not.toHaveProperty("paramHeaderMismatchRejectedProbe");
    expect(protocol).not.toHaveProperty("fixtures");
  });
});

describe("a tool per check", () => {
  const LEAD = "progress-values-increase";
  const TOKEN = "progress-token-from-active-request";
  const WHILE = "progress-only-while-in-progress";
  const slow = { toolName: "slow", arguments: { n: 3 } };
  const fast = { toolName: "fast" };

  it("shows the lead's tool on a check with no tool of its own", () => {
    expect(checkToolProbe({ progressProbe: slow }, TOKEN)).toEqual(slow);
    expect(
      checkToolProbe({ progressProbe: slow, progressTokenFromActiveRequestProbe: null }, TOKEN),
    ).toBeUndefined();
  });

  it("never changes the probes it is given", () => {
    const probes = {};
    expect(pickCheckTool(probes, LEAD, slow)).not.toBe(probes);
    expect(probes).toEqual({});
  });

  it("fills the empty checks of the group with the first pick", () => {
    expect(pickCheckTool({}, TOKEN, slow)).toEqual({
      progressProbe: slow,
      progressTokenFromActiveRequestProbe: slow,
      progressOnlyWhileInProgressProbe: slow,
    });
  });

  it("changes only the picked check once the others have a tool", () => {
    const probes = pickCheckTool({}, TOKEN, slow);
    expect(pickCheckTool(probes, WHILE, fast)).toEqual({
      ...probes,
      progressOnlyWhileInProgressProbe: fast,
    });
  });

  it("keeps the others on the old tool when the lead changes on old saved data", () => {
    expect(pickCheckTool({ progressProbe: slow }, LEAD, fast)).toEqual({
      progressProbe: fast,
      progressTokenFromActiveRequestProbe: slow,
      progressOnlyWhileInProgressProbe: slow,
    });
  });

  it("marks Not set on one check alone, so it needs input", () => {
    const probes = pickCheckTool(pickCheckTool({}, LEAD, slow), TOKEN, undefined);
    expect(probes.progressTokenFromActiveRequestProbe).toBeNull();
    expect(probeInputStatus(TOKEN, probes)).toBe("missing");
    expect(probeInputStatus(WHILE, probes)).toBe("set");
    expect(probeInputStatus(LEAD, probes)).toBe("set");
  });

  it("fills an empty Not set check with the next pick", () => {
    const probes = pickCheckTool({}, TOKEN, undefined);
    expect(pickCheckTool(probes, WHILE, fast)).toMatchObject({
      progressProbe: fast,
      progressTokenFromActiveRequestProbe: fast,
      progressOnlyWhileInProgressProbe: fast,
    });
  });

  it("does not fill a check the tool does not fit", () => {
    expect(
      pickCheckTool({}, "modern-missing-name-header-status", fast, (id) =>
        id !== "modern-tool-output-schema-conformant",
      ),
    ).not.toHaveProperty("toolCallProbe");
  });

  it("sends Not set as null, so the check does not use the lead's tool", () => {
    const { protocol } = conformanceSuiteConfigs(
      {
        selection: { protocol: [LEAD, TOKEN], protocolAdvice: [] },
        probes: { progressProbe: slow, progressTokenFromActiveRequestProbe: null },
      },
      "2026-07-28",
    );
    expect(protocol).toMatchObject({
      progressProbe: slow,
      progressTokenFromActiveRequestProbe: null,
    });
  });

  it("saves Not set while the lead has a tool, and reads it back", () => {
    const probes = { progressProbe: slow, progressTokenFromActiveRequestProbe: null };
    const stored = encodeStoredProbes(probes);
    expect(stored).toMatchObject({ progressTokenFromActiveRequestProbe: null });
    expect(decodeStoredProbes(stored)).toMatchObject(probes);
  });

  it("saves Not set on the output check as null, and does not refill a cleared name-header check", () => {
    expect(
      pickCheckTool(
        { toolCallProbe: { toolName: "echo" } },
        "modern-tool-output-schema-conformant",
        undefined,
      ).toolCallProbe,
    ).toBeNull();
    const probes = pickCheckTool(
      { missingNameHeaderErrorCodeProbe: null },
      "modern-tool-output-schema-conformant",
      { toolName: "echo" },
    );
    expect(probes.toolCallProbe).toEqual({ toolName: "echo" });
    expect(probes.missingNameHeaderErrorCodeProbe).toBeNull();
  });

  it("saves Not set on the pickers setup can fill, even with no shared tool, and reads it back", () => {
    const probes: ConformanceProbes = {
      toolCallProbe: null,
      absentParamHeaderProbe: null,
      uiToolResultProbe: null,
      missingNameHeaderErrorCodeProbe: null,
      missingNameHeaderStatusProbe: null,
    };
    const stored = encodeStoredProbes(probes);
    expect(stored).toMatchObject(probes);
    expect(decodeStoredProbes(stored)).toMatchObject(probes);
  });

  it("keeps Not set after a run", () => {
    const cleared: ConformanceProbes = {
      toolCallProbe: null,
      absentParamHeaderProbe: null,
      uiToolResultProbe: null,
    };
    expect(
      probesAfterRun(
        cleared,
        cleared,
        {
          protocol: [
            "modern-tool-output-schema-conformant",
            "modern-param-header-not-expected-when-absent",
          ],
          apps: ["ui-tool-result-content-present"],
        },
        "2026-07-28",
      ),
    ).toMatchObject(cleared);
  });
});
