import { act, renderHook } from "@testing-library/react";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { afterEach, describe, expect, it } from "vitest";
import { MCP_TASKS_TOOL_CHECK_IDS } from "@mcpjam/sdk/browser";
import {
  dropStoredTasksOverrides,
  readStoredProbes,
  useConformanceProbeStore,
  type ConformanceProbes,
} from "../use-conformance-probes";

afterEach(() => window.localStorage.clear());

const entry = (server: string) => `mcpjam.conformance.probes.v1:${server}`;
const [CHECK, OTHER] = MCP_TASKS_TOOL_CHECK_IDS;
const TOOL = { toolName: "echo", arguments: { text: "hi" } };
const LOG = { ...TOOL, level: "error" as const };
const TASK = { ...TOOL, inputResponses: { confirm: { action: "accept" } } };
/** Saved with the server only: a copy left in the browser would go stale. */
const ELSEWHERE: ConformanceProbes = {
  logProbe: LOG,
  toolCallProbe: TOOL,
  inputRequiredProbe: TOOL,
  streamNotificationsProbe: TOOL,
  missingNameHeaderErrorCodeProbe: TOOL,
  missingNameHeaderStatusProbe: TOOL,
  paramHeaderMismatchRejectedProbe: TOOL,
  insufficientScopeProbe: { ...TOOL, scope: "orders:write" },
  uiToolResultProbe: TOOL,
  promptOverrides: { "a-prompt-check": { promptName: "hello" } },
};
const same = (left: unknown, right: unknown) => {
  const plain = (value: unknown) =>
    JSON.stringify(value, (_, inner) =>
      inner && typeof inner === "object" && !Array.isArray(inner)
        ? Object.fromEntries(
            Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)),
          )
        : inner,
    );
  return plain(left) === plain(right);
};

describe("the browser's copy of a server's test tools", () => {
  const kept = (draw: Draw): ConformanceProbes => {
    const logLevelOverride = draw.pick([undefined, LOG, null]);
    return {
      ...(draw.choice(1) ? { tasksProbe: TASK } : {}),
      ...(logLevelOverride === undefined ? {} : { logLevelOverride }),
      ...(draw.choice(1) ? { loggingCapabilityProbe: TOOL } : {}),
      ...(draw.choice(1) ? { eventsInput: { profile: "beta" as const } } : {}),
    };
  };

  it("brings back after a reload what only the browser keeps, and holds nothing else", async () => {
    const report = await checkProperty(
      (draw) => {
        window.localStorage.clear();
        const server = draw.pick(["alpha", "constructor", "__proto__"]);
        // Picks a build before the server kept them left behind.
        const old = draw.pick([undefined, { [CHECK!]: TOOL }]);
        if (old)
          window.localStorage.setItem(
            entry(server),
            JSON.stringify({ tasksOverrides: old }),
          );

        const page = renderHook(() => useConformanceProbeStore());
        const mine = kept(draw);
        const all = {
          ...mine,
          ...(draw.choice(1) ? ELSEWHERE : {}),
          ...(draw.choice(1) ? { tasksOverrides: { [OTHER!]: TOOL } } : {}),
        };
        for (const probes of draw.choice(1)
          ? [{ tasksProbe: TOOL }, all]
          : [all]) {
          act(() => page.result.current.setProbes(server, probes));
        }
        const now = page.result.current.probesFor(server);
        const beside = page.result.current.probesFor("beside");
        page.unmount();
        draw.note(
          `set ${JSON.stringify(all)}, old picks ${JSON.stringify(old)}`,
        );
        if (!same(now, all)) return "this page uses what was just set";
        if (!same(beside, {})) return "another server keeps its own";

        const moved = old !== undefined && draw.choice(1) === 1;
        if (moved && !dropStoredTasksOverrides(server))
          return "says the old picks went";
        const reloaded = renderHook(() => useConformanceProbeStore());
        const back = reloaded.result.current.probesFor(server);
        reloaded.unmount();
        draw.note(`back: ${JSON.stringify(back)}`);
        const want = {
          ...mine,
          ...(old && !moved ? { tasksOverrides: old } : {}),
        };
        if (!same(back, want))
          return "a reload brings back what only the browser keeps";
        const held = JSON.parse(
          window.localStorage.getItem(entry(server)) ?? "{}",
        );
        if (Object.keys(held).some((key) => !(key in want)))
          return "holds nothing else";
        if (moved && !Object.keys(want).length && window.localStorage.length)
          return "leaves no empty entry once the old picks have moved";
        if (mine.logLevelOverride === null) draw.saw("set to no tool");
      },
      { everyCase: true, maxCases: 3_000 },
    );
    expect(report.saw["set to no tool"]).toBeGreaterThan(100);
  });

  it("reads only usable tools from an entry, whatever was left in it", async () => {
    const odd = [
      undefined,
      TASK,
      LOG,
      null,
      { toolName: " " },
      { toolName: 7 },
      { toolName: "a", arguments: [1] },
      [TOOL],
      "echo",
      7,
    ];
    const usable = (value: unknown) => value === TASK || value === LOG;
    await checkProperty(
      (draw) => {
        const [tasks, log, capability, own] = [1, 2, 3, 4].map(() =>
          draw.pick(odd),
        );
        const stored = {
          tasksProbe: tasks,
          logLevelOverride: log,
          loggingCapabilityProbe: capability,
          tasksOverrides: draw.pick<unknown>([
            { [CHECK!]: own, "not-a-check": TOOL },
            own,
          ]),
          eventsInput: draw.pick<unknown>([undefined, "x", [], { modes: 4 }]),
          logProbe: LOG,
        };
        const text = draw.pick([
          JSON.stringify(stored),
          "{",
          "null",
          "[]",
          '"a"',
        ]);
        window.localStorage.setItem(entry("alpha"), text);
        draw.note(text);
        const read = readStoredProbes("alpha");
        const whole = text.startsWith('{"');
        const want = (
          value: unknown,
          extra: "level" | "inputResponses" | "none",
        ) =>
          whole && usable(value)
            ? {
                ...TOOL,
                ...(extra === "level" && value === LOG
                  ? { level: "error" }
                  : {}),
                ...(extra === "inputResponses" && value === TASK
                  ? { inputResponses: TASK.inputResponses }
                  : {}),
              }
            : undefined;
        if (!same(read.tasksProbe, want(tasks, "inputResponses")))
          return "the Tasks tool";
        if (!same(read.loggingCapabilityProbe, want(capability, "none")))
          return "the logging tool";
        const blank = whole && (log === null || log === odd[4]);
        if (!same(read.logLevelOverride, blank ? null : want(log, "level")))
          return "the log level tool";
        const perCheck =
          stored.tasksOverrides === own
            ? undefined
            : want(own, "inputResponses");
        if (!same(read.tasksOverrides, perCheck && { [CHECK!]: perCheck }))
          return "a check's own tool";
        return "logProbe" in read && "a tool saved elsewhere is not read here";
      },
      { runs: 5_000, seed: 1 },
    );
  });
});
