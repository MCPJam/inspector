import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EvalRunEvent } from "../src/eval-run-event-types.js";
import { createSuiteFileRunner } from "../src/suite-file-run/run-suite-file.js";
import type {
  RunSuiteFileOptions,
  SuiteFileRunProgressEvent,
} from "../src/suite-file-run/types.js";
import {
  servePolicyTargetFixture,
  type PolicyTargetFixture,
} from "./support/policy-target-fixture.js";
import {
  callThenAnswer,
  scriptedModel,
  type ScriptContext,
  type ScriptedStep,
} from "./support/scripted-model.js";

let fixture: PolicyTargetFixture;
beforeEach(async () => {
  fixture = await servePolicyTargetFixture();
});
afterEach(async () => {
  await fixture.close();
});

const caseYaml = (id: string) => `  - id: ${id}
    title: reads the note
    steps:
      - id: s1
        kind: prompt
        prompt: Read note 7
      - id: a1
        kind: assert
        assertion:
          type: toolCalledWith
          toolName: read_note
          args:
            args: {}
`;
const suiteYaml = (cases: string) => `schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_on_event
  name: on event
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
${cases}`;
const reads = callThenAnswer(() => ({
  toolName: "read_note",
  input: { id: "7" },
}));
const run = (
  options: Partial<RunSuiteFileOptions>,
  cases: string,
  script: (context: ScriptContext) => ScriptedStep = reads
) =>
  createSuiteFileRunner({
    createLanguageModel: (model) => scriptedModel(model, script) as never,
  }).run(suiteYaml(cases), {
    servers: { notes: { config: { url: fixture.url }, source: "test" } },
    inference: { mode: "byok", providerKeys: { anthropic: "sk-ant-test-key" } },
    ...options,
  });

describe("runSuiteFile onEvent", () => {
  it("sends the run, setup, cases and iterations, and leaves onProgress as it was", async () => {
    const events: EvalRunEvent[] = [];
    const legacy: string[] = [];
    const withEvents = await run(
      {
        onEvent: (event) => void events.push(event),
        onProgress: (event: SuiteFileRunProgressEvent) =>
          void legacy.push(JSON.stringify(event)),
      },
      caseYaml("c_one") + caseYaml("c_two")
    );
    const withoutEvents: string[] = [];
    await run(
      { onProgress: (event) => void withoutEvents.push(JSON.stringify(event)) },
      caseYaml("c_one") + caseYaml("c_two")
    );
    expect(legacy).toEqual(withoutEvents);
    expect(withEvents.verdict).toBe("passed");
    expect(events.map((event) => event.type)).toEqual([
      "runStart",
      "setup",
      "identity",
      "setup",
      "setup",
      "caseStart",
      ...Array(2)
        .fill(["iterationStart", "executionFinish", "iterationFinish"])
        .flat(),
      "caseFinish",
      "caseStart",
      ...Array(2)
        .fill(["iterationStart", "executionFinish", "iterationFinish"])
        .flat(),
      "caseFinish",
      "runFinish",
    ]);
    expect(events[0]).toMatchObject({
      surface: "sdk",
      plannedCases: 2,
      plannedIterations: 4,
    });
    const execution = events.find((event) => event.type === "executionFinish");
    expect(execution).toMatchObject({
      caseId: "c_one",
      iterationNumber: 1,
      attempt: 1,
    });
    // The prompt, the read_note call and its result all reach the trace.
    const transcript =
      execution?.type === "executionFinish"
        ? JSON.stringify(execution.trace?.messages ?? [])
        : "";
    expect(transcript).toContain("Read note 7");
    expect(transcript).toContain("read_note");
    expect(transcript).toContain('"role":"tool"');
    expect(events.at(-1)).toMatchObject({
      termination: "completed",
      passed: true,
      iterations: { planned: 4, finished: 4, passed: 4, failed: 0 },
    });
    expect(new Set(events.map((event) => event.runId)).size).toBe(1);
  });

  it("sends nothing for a case the run never started", async () => {
    const controller = new AbortController();
    const events: EvalRunEvent[] = [];
    const legacy: SuiteFileRunProgressEvent[] = [];
    const result = await run(
      {
        signal: controller.signal,
        onEvent: (event) => void events.push(event),
        onProgress: (event) => {
          legacy.push(event);
          if (event.type === "caseFinish") controller.abort(new Error("stop"));
        },
      },
      caseYaml("c_one") + caseYaml("c_two")
    );
    expect(result.termination).toBe("aborted");
    expect(legacy.at(-1)).toEqual({
      type: "caseFinish",
      caseId: "c_two",
      state: "notStarted",
    });
    expect(
      events.filter((event) => "caseId" in event && event.caseId === "c_two")
    ).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      type: "runFinish",
      termination: "aborted",
      passed: false,
    });
  });

  it("warns once in the result for a failing callback, and leaves the report alone", async () => {
    const result = await run(
      {
        onEvent: () => {
          throw new Error("broken");
        },
      },
      caseYaml("c_one")
    );
    expect(result.verdict).toBe("passed");
    expect(result.warnings).toEqual(["onEvent callback failed"]);
    expect(JSON.stringify(result.report)).not.toContain("onEvent");
  });

  it("removes the run's known secrets from what onEvent receives", async () => {
    const events: EvalRunEvent[] = [];
    await run(
      { onEvent: (event) => void events.push(event) },
      caseYaml("c_one"),
      () => ({ text: "the key is sk-ant-test-key" })
    );
    const sent = JSON.stringify(events);
    expect(sent).not.toContain("sk-ant-test-key");
    expect(sent).toContain("[REDACTED]");
  });
});
