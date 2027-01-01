import { describe, expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  acceptsAutofillArguments,
  planConformanceAutofill as plan,
  SCOPE_CHECK,
  type ConformanceAutofillInput,
} from "../conformance-autofill";
import {
  checkToolProbe,
  conformanceSuiteConfigs,
  type ConformanceSelection,
} from "../conformance-settings";

const reports = {
  name: "export_report",
  inputSchema: {
    type: "object",
    required: ["reportId"],
    properties: { reportId: { type: "string", minLength: 1 } },
  },
  annotations: { readOnlyHint: true },
};
const toolName = reports.name;
const progress = [
  "progress-values-increase",
  "progress-token-from-active-request",
  "progress-only-while-in-progress",
] as const;
const version = "2026-07-28";
const base: ConformanceAutofillInput = {
  tools: [reports],
  suites: ["protocol"],
  selection: { protocol: [...progress], protocolAdvice: [] },
  version,
};
const suggestion = {
  checkId: progress[0],
  toolName,
  arguments: { reportId: "B" },
};
const example = {
  toolName,
  arguments: { reportId: "A" },
  behaviors: ["progress-multiple"],
};

describe("Autofill", () => {
  it("carries the full call to each compatible check and keeps individual edits", () => {
    const input = { ...base, history: [example] };
    const draft = plan(input);
    const prepared = plan({
      ...input,
      probes: {
        ...draft.probes,
        progressTokenFromActiveRequestProbe: {
          toolName,
          arguments: suggestion.arguments,
        },
      },
    });
    const run = conformanceSuiteConfigs(prepared, version);
    expect(draft.checks.map((c) => c.source)).toEqual(["ai", "ai", "ai"]);
    expect(run.protocol).toMatchObject({
      progressProbe: { toolName, arguments: example.arguments },
      progressTokenFromActiveRequestProbe: {
        toolName,
        arguments: suggestion.arguments,
      },
      progressOnlyWhileInProgressProbe: {
        toolName,
        arguments: example.arguments,
      },
    });
    const cleared = plan({
      ...input,
      reviewOnly: true,
      probes: {
        ...draft.probes,
        progressOnlyWhileInProgressProbe: null,
      },
    });
    expect(
      conformanceSuiteConfigs(cleared, version).protocol
        .progressOnlyWhileInProgressProbe,
    ).toBeNull();
    expect(cleared.checks[2].source).toBe("missing");
  });

  it("inherits the log level only where the run accepts it", () => {
    const draft = plan({
      ...base,
      probes: { logProbe: { ...example, level: "debug" } },
      selection: {
        protocol: [
          "logging-capability-declared",
          "modern-stream-notifications-relate-to-request",
        ],
        protocolAdvice: ["readiness-log-level-filtering"],
      },
    });
    const log = { toolName, arguments: example.arguments };
    expect(draft.probes.loggingCapabilityProbe).toEqual(log);
    expect(draft.probes.streamNotificationsProbe).toEqual(log);
    expect(draft.probes.logLevelOverride).toEqual({ ...log, level: "debug" });
  });

  it("requires both observed behavior and a grounded report ID in the current account", async () => {
    const result = await checkProperty(
      (draw) => {
        const behavior = draw.pick(["progress", "progress-multiple", "none"]);
        const verified = draw.pick([true, false]);
        const visible = draw.pick([true, false]);
        const draft = plan({
          ...base,
          tools: visible ? [reports] : [],
          history: [{ toolName, behaviors: [behavior] }],
          suggestions: [suggestion],
          verifiedValues: verified ? ["B"] : ["C"],
        });
        for (const id of progress) {
          const shouldFill =
            visible &&
            verified &&
            (behavior === "progress-multiple" ||
              (behavior === "progress" && id !== progress[0]));
          draw.saw(shouldFill ? "filled" : "missing");
          const probe = checkToolProbe(draft.probes, id);
          if (
            shouldFill
              ? probe?.arguments?.reportId !== "B"
              : probe !== undefined
          )
            return `${id}, ${behavior}, verified ${verified}, visible ${visible}`;
        }
      },
      { everyCase: true, maxCases: 12 },
    );
    expect(result.saw.filled).toBe(2);
    expect(result.saw.missing).toBe(11);
  });

  it("prefers a correction, drops rejected values on a schema change, and keeps sibling inputs", () => {
    const corrections = [
      {
        ...suggestion,
        rejected: { toolName, arguments: example.arguments },
      },
    ];
    const input = { ...base, history: [example], corrections };
    const draft = plan(input);
    expect(draft.probes.progressProbe?.arguments).toEqual(suggestion.arguments);
    expect(draft.probes.progressTokenFromActiveRequestProbe?.arguments).toEqual(
      example.arguments,
    );
    const renamed = {
      ...reports,
      inputSchema: {
        ...reports.inputSchema,
        properties: { reportId: { enum: ["A", "C"] } },
      },
    };
    const fresh = plan({
      ...input,
      tools: [renamed],
      suggestions: [{ ...suggestion, arguments: example.arguments }],
    });
    expect(fresh.probes.progressProbe).toBeUndefined();
    expect(fresh.probes.progressTokenFromActiveRequestProbe?.arguments).toEqual(
      example.arguments,
    );
  });

  it("repairs invalid fields without replacing valid manual edits or editing reviewed drafts", () => {
    const input = {
      ...base,
      history: [{ ...example, arguments: { reportId: "A", limit: 10 } }],
      probes: {
        progressProbe: { toolName, arguments: { reportId: "", limit: 20 } },
      },
    };
    const draft = plan(input);
    expect(draft.probes.progressProbe?.arguments).toEqual({
      reportId: "A",
      limit: 20,
    });
    expect(draft.checks[0].source).toBe("ai");
    const reviewed = plan({ ...input, reviewOnly: true });
    expect(reviewed.probes.progressProbe?.arguments).toEqual({
      reportId: "",
      limit: 20,
    });
    expect(reviewed.checks[0].source).toBe("missing");
  });

  it("remembers scope corrections and preserves a partial scope until the tool is known", () => {
    const input = {
      ...base,
      suites: ["oauth"],
      history: [{ ...example, checkId: SCOPE_CHECK, scope: "old" }],
    };
    const corrected = plan({
      ...input,
      corrections: [
        {
          checkId: SCOPE_CHECK,
          toolName,
          arguments: example.arguments,
          scope: "corrected",
          rejected: { toolName, arguments: example.arguments, scope: "old" },
        },
      ],
    });
    expect(corrected.probes.insufficientScopeProbe?.scope).toBe("corrected");
    const partial = { toolName: "", scope: "other" };
    const draft = plan({
      ...input,
      probes: { insufficientScopeProbe: partial },
    });
    expect(draft.probes.insufficientScopeProbe).toEqual(partial);
    expect(draft.checks[0].source).toBe("missing");
    const known = plan({
      ...input,
      probes: { insufficientScopeProbe: { toolName: "", scope: "old" } },
    });
    expect(known.probes.insufficientScopeProbe).toEqual({
      toolName,
      scope: "old",
      arguments: example.arguments,
    });
  });

  it("fills only applicable header and output probes, respecting overrides and explicit exclusions", () => {
    const selection: ConformanceSelection = {
      protocol: [
        "modern-tool-output-schema-conformant",
        "modern-param-header-mismatch-rejected",
        "modern-param-header-not-expected-when-absent",
      ],
      protocolAdvice: [],
    };
    const tool = {
      name: "headers",
      inputSchema: {
        type: "object",
        properties: { region: { type: "string", "x-mcp-header": "Region" } },
      },
      outputSchema: { type: "object" },
    };
    const empty = plan({ ...base, selection, tools: [tool] });
    expect(empty.probes).toEqual({
      toolCallProbe: { toolName: "headers" },
      absentParamHeaderProbe: { toolName: "headers" },
      paramHeaderMismatchRejectedProbe: null,
    });
    expect(
      empty.checks.find(
        (c) => c.checkId === "modern-tool-output-schema-conformant",
      )?.mayWrite,
    ).toBe(true);
    const filled = plan({
      ...base,
      selection,
      tools: [tool],
      suggestions: [
        {
          checkId: "modern-param-header-mismatch-rejected",
          toolName: "headers",
          arguments: { region: "eu" },
        },
      ],
    });
    expect(filled.probes.paramHeaderMismatchRejectedProbe?.arguments).toEqual({
      region: "eu",
    });
    expect(filled.probes.absentParamHeaderProbe).toEqual({
      toolName: "headers",
    });
    expect(filled.probes.missingNameHeaderStatusProbe).toBeUndefined();
  });

  it("does not run the default legacy task tool or a stale invalid manual tool", () => {
    const draft = plan({
      ...base,
      suites: ["tasks", "protocol"],
      version: "2025-11-25",
      tools: [{ ...reports, execution: { taskSupport: "required" } }],
      probes: { progressProbe: { toolName, arguments: { reportId: 123 } } },
      selection: {
        ...base.selection,
        tasks: [
          "tasks-result-type-discipline",
          "tasks-undeclared-unknown-task-rejected",
        ],
      },
    });
    expect(draft.probes.progressProbe?.arguments?.reportId).toBe(123);
    expect(draft.selection.protocol).toEqual([]);
    expect(conformanceSuiteConfigs(draft, "2025-11-25").tasks).toEqual({
      checkIds: ["tasks-undeclared-unknown-task-rejected"],
    });
  });

  it("applies the Apps resource and Tasks support filters before choosing a tool", () => {
    const draft = plan({
      ...base,
      suites: ["apps", "tasks"],
      selection: { tasks: ["tasks-created-task-readable"] },
      tools: [
        { name: "ordinary", inputSchema: {} },
        {
          name: "ui",
          inputSchema: {},
          _meta: { ui: { resourceUri: "ui://report" } },
        },
        {
          name: "deferred",
          inputSchema: {},
          execution: { taskSupport: "optional" },
        },
      ],
    });
    const run = conformanceSuiteConfigs(draft, version);
    expect(run.apps.fixtures?.toolCalls).toEqual([{ toolName: "ui" }]);
    expect(run.tasks.checkOverrides?.["tasks-created-task-readable"]).toEqual({
      toolName: "deferred",
    });
  });

  it("requires account evidence for OAuth scopes, event restrictions and replay limits", () => {
    const request = {
      ...base,
      suites: ["events", "oauth"],
      eventCheckIds: ["events-5", "events-10"],
      events: [{ name: "changed", delivery: ["webhook", "poll"] }],
      history: [{ toolName, behaviors: ["scope:admin"] }],
      suggestions: [{ ...suggestion, checkId: SCOPE_CHECK, scope: "admin" }],
      verifiedValues: ["B"],
    };
    const unknown = plan(request);
    expect(unknown.checks.map((c) => c.source)).toEqual([
      "missing",
      "missing",
      "missing",
    ]);
    expect(unknown.probes.insufficientScopeProbe).toBeUndefined();
    expect(
      unknown.probes.eventsInput?.checkInputs?.["events-10"]?.eventName,
    ).toBeUndefined();
    const verified = plan({
      ...request,
      history: [{ ...example, behaviors: ["scope:reports"] }],
      events: [
        ...request.events,
        { name: "restricted", delivery: ["webhook"], denied: true },
      ],
    });
    expect(verified.probes.insufficientScopeProbe).toEqual({
      toolName,
      arguments: example.arguments,
      scope: "reports",
    });
    expect(
      verified.probes.eventsInput?.checkInputs?.["events-10"]?.eventName,
    ).toBe("restricted");
  });

  it("renders only compatible prompts and fills required string arguments", () => {
    const draft = plan({
      ...base,
      selection: {
        protocol: ["prompt-image-data-base64", "prompt-audio-data-base64"],
        protocolAdvice: [],
      },
      prompts: [
        { name: "image", arguments: [{ name: "topic", required: true }] },
      ],
      suggestions: [
        {
          checkId: "prompt-image-data-base64",
          toolName: "image",
          arguments: { topic: "cities" },
        },
      ],
    });
    expect(draft.probes.promptOverrides).toEqual({
      "prompt-image-data-base64": {
        promptName: "image",
        arguments: { topic: "cities" },
      },
    });
  });

  it("accepts only schema-checked arguments without secrets or redactions", async () => {
    const result = await checkProperty(
      (draw) => {
        const name = draw.pick([
          "safe",
          "client_secret",
          "x-api-key",
          "Authorization",
        ]);
        const field = draw.pick(["normal", "[REDACTED]"]);
        const valid = draw.pick([false, true]);
        const args = {
          reportId: valid ? "available" : 0,
          nested: [{ [name]: field }],
        };
        const allowed = valid && name === "safe" && field === "normal";
        draw.saw(allowed ? "accepted" : "blocked");
        if (acceptsAutofillArguments(reports, args) !== allowed)
          return JSON.stringify(args);
      },
      { everyCase: true, maxCases: 16, maxMs: 100 },
    );
    expect(result.saw.accepted).toBe(1);
    expect(result.saw.blocked).toBe(15);
  });
});
