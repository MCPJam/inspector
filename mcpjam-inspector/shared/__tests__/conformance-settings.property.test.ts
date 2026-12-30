import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  CHECK_ERAS,
  checkRunsOnVersion,
  MCP_CHECK_IDS,
  MCP_READINESS_IDS,
  PROTOCOL_VERSION_ERAS,
  READINESS_ERAS,
  type McpProtocolVersion,
  type MCPCheckId,
  type MCPReadinessId,
} from "@mcpjam/sdk/browser";
import { expect, it } from "vitest";
import {
  checkToolProbe,
  conformanceSuiteConfigs,
  GROUP_LEADS,
  LOG_LEVEL_ADVICE,
  OWN_INPUT_PROBES,
  pickCheckTool,
  PROBE_CHECKS,
  probeInputStatus,
  probesAfterRun,
  protocolProbesFor,
  toolGroupChecks,
  type ConformanceProbe,
  type ConformanceProbes,
  type ConformanceSelection,
  type ProtocolVersionPin,
  type ToolGroupKey,
} from "../conformance-settings";
import {
  decodeStoredProbes,
  encodeStoredProbes,
} from "../conformance-stored-probes";

const PINS: ProtocolVersionPin[] = [
  "auto",
  ...(Object.keys(PROTOCOL_VERSION_ERAS) as McpProtocolVersion[]),
];
const GROUPS = Object.keys(GROUP_LEADS) as ToolGroupKey[];
const { tasksProbe: _tasks, ...PROTOCOL_PROBES } = PROBE_CHECKS;
/** Every check and advice that calls a tool, by the shared probe it may use. */
const CALLERS = Object.entries(PROTOCOL_PROBES).flatMap(([shared, ids]) =>
  ids.map((id) => ({ id, shared: shared as keyof typeof PROTOCOL_PROBES })),
);

/** Settings where each check's tool is named for the setting that holds it. */
function drawProbes(draw: Draw, from: string): ConformanceProbes {
  const tool = (key: string): ConformanceProbe => ({
    toolName: `${from}:${key}`,
    ...draw.pick([{}, { arguments: { n: 1 } }]),
  });
  const probes: Record<string, ConformanceProbe | null> = {};
  for (const shared of Object.keys(PROTOCOL_PROBES)) {
    if (draw.choice(1)) probes[shared] = tool(shared);
  }
  for (const { key } of OWN_INPUT_PROBES) {
    const own = draw.pick(["absent", "Not set", "its own"]);
    if (own !== "absent") probes[key] = own === "its own" ? tool(key) : null;
  }
  return probes;
}

/** All checks, or some of them; always at least one, so the suite runs. */
function drawSelection(draw: Draw): ConformanceSelection {
  const some = <T extends string>(ids: readonly T[], keep: T) =>
    draw.choice(3) === 0
      ? undefined
      : ids.filter(
          (id) =>
            id === keep ||
            (CALLERS.some((one) => one.id === id) && draw.choice(1)),
        );
  return {
    protocol: some(MCP_CHECK_IDS, "tools-list"),
    protocolAdvice: some(MCP_READINESS_IDS, LOG_LEVEL_ADVICE),
  };
}

/** Whether a check applies; an unpinned run negotiates a 2025 version. */
function applies(id: string, pin: ProtocolVersionPin): boolean {
  if (id !== LOG_LEVEL_ADVICE) {
    return pin === "auto"
      ? CHECK_ERAS[id as MCPCheckId].includes("legacy")
      : checkRunsOnVersion(id as MCPCheckId, pin);
  }
  const eras: readonly string[] = READINESS_ERAS[id as MCPReadinessId];
  return eras.includes(pin === "auto" ? "legacy" : PROTOCOL_VERSION_ERAS[pin]);
}

const shows = (probes: ConformanceProbes, id: string) =>
  checkToolProbe(probes, id)?.toolName;

/** What the SDK is sent for these settings, and what it does with them. */
function run(
  probes: ConformanceProbes,
  selection: ConformanceSelection,
  pin: ProtocolVersionPin,
) {
  const { protocol, selection: ran } = conformanceSuiteConfigs(
    { selection, probes },
    pin,
  );
  const sent: Record<string, ConformanceProbe | null | undefined> = {
    ...(protocol as Record<string, ConformanceProbe>),
    logLevelOverride: protocol.logLevelFilteringProbe,
    toolCallProbe: protocol.fixtures?.toolCalls?.[0],
  };
  const covers = (id: string) => {
    const [ids, picked]: [readonly string[], readonly string[] | undefined] =
      id === LOG_LEVEL_ADVICE
        ? [MCP_READINESS_IDS, ran?.protocolAdvice]
        : [MCP_CHECK_IDS, ran?.protocol];
    return (
      ids.includes(id) &&
      (picked === undefined || picked.includes(id)) &&
      applies(id, pin)
    );
  };
  /** The tool the SDK calls for a check: its own setting, else the shared one. */
  const calls = (id: string, shared: string) => {
    const own = OWN_INPUT_PROBES.find((entry) => entry.checkId === id)?.key;
    const probe = own && sent[own] !== undefined ? sent[own] : sent[shared];
    return probe?.toolName;
  };
  return { sent, covers, calls };
}

it("calls exactly the tools the screen shows for the checks that run", async () => {
  const report = await checkProperty(
    (draw) => {
      const probes = drawProbes(draw, "saved");
      const selection = drawSelection(draw);
      const pin = draw.pick(PINS);
      draw.note(JSON.stringify({ pin, selection, probes }));
      const { sent, covers, calls } = run(probes, selection, pin);
      // A check's own tool goes only while the check is picked; the advice's always.
      const ids = selection.protocol;
      const settings = protocolProbesFor(probes, ids);
      for (const { checkId, key } of OWN_INPUT_PROBES) {
        const picked =
          checkId === LOG_LEVEL_ADVICE ||
          !ids ||
          ids.includes(checkId as MCPCheckId);
        if (settings[key] !== (picked ? probes[key] : undefined))
          return `${checkId}: its own tool goes only with it`;
      }
      const used = new Set<string | undefined>();
      for (const { id, shared } of CALLERS) {
        const shown = shows(probes, id);
        if (probeInputStatus(id, probes) !== (shown ? "set" : "missing")) {
          return `${id}: says whether it is set`;
        }
        if (!covers(id)) {
          draw.saw("not in this run");
          continue;
        }
        used.add(shown);
        const own = OWN_INPUT_PROBES.find((entry) => entry.checkId === id)?.key;
        const called = calls(id, shared);
        if (called !== shown) return `${id} calls ${called}, not ${shown}`;
        if (called) draw.saw(own && probes[own] ? "own tool" : "shared tool");
        if (!called && own && probes[own] === null) draw.saw("Not set");
      }
      for (const probe of Object.values(sent)) {
        const name = probe?.toolName;
        if (name && !used.has(name))
          return `never sends ${name}, which no check in the run calls`;
      }
    },
    { runs: 6_000, seed: 1 },
  );
  for (const kind of [
    "own tool",
    "shared tool",
    "Not set",
    "not in this run",
  ]) {
    expect(report.saw[kind], kind).toBeGreaterThan(500);
  }
});

it("keeps, after a run, what ran as it ran and every other check as it was", async () => {
  await checkProperty(
    (draw) => {
      const saved = drawProbes(draw, "saved");
      const draft = drawProbes(draw, "draft");
      const selection = drawSelection(draw);
      const pin = draw.pick(PINS);
      const { covers } = run(draft, selection, pin);
      const after = probesAfterRun(saved, draft, selection, pin);
      draw.note(JSON.stringify({ pin, selection }));
      draw.note(JSON.stringify({ saved, draft, after }));
      for (const { id } of CALLERS) {
        if (covers(id)) {
          if (shows(after, id) !== shows(draft, id))
            return `${id} ran and is not kept`;
          continue;
        }
        const lead = GROUPS.some((group) => GROUP_LEADS[group] === id);
        // The lead's tool is the shared one, so a check that ran on it moves it.
        if (lead || !shows(saved, id)) continue;
        if (shows(after, id) !== shows(saved, id))
          return `${id} did not run and changed`;
      }
    },
    { runs: 4_000, seed: 1 },
  );
});

/** The whole call a check would make: a tool without its arguments is another one. */
const callOf = (probes: ConformanceProbes, id: string) => {
  const probe = checkToolProbe(probes, id);
  return probe && JSON.stringify([probe.toolName, probe.arguments]);
};
const NEW = JSON.stringify(["new", { b: 2 }]);

it("changes the tool of the check that was picked, and fills only empty ones beside it", async () => {
  await checkProperty(
    (draw) => {
      const probes = drawProbes(draw, "saved");
      const before = JSON.stringify(probes);
      const group = draw.pick(GROUPS);
      const checks = toolGroupChecks(group);
      const picked = draw.pick(checks);
      const tool = draw.pick([
        undefined,
        { toolName: "new", arguments: { b: 2 } },
      ]);
      // Only a lead can refuse a tool: the others call whatever they are given.
      const misfit = draw.pick([undefined, GROUP_LEADS[group]]);
      const next = misfit
        ? pickCheckTool(probes, picked, tool, (id) => id !== misfit)
        : pickCheckTool(probes, picked, tool);
      draw.note(JSON.stringify({ picked, tool, misfit, probes, next }));
      if (JSON.stringify(probes) !== before) return "leaves its input alone";
      for (const { id } of CALLERS) {
        const [old, now] = [callOf(probes, id), callOf(next, id)];
        if (id === picked) {
          if (now !== (tool && NEW))
            return "the picked check has the picked tool";
        } else if (old || !checks.includes(id)) {
          if (now !== old) return `${id} keeps its tool`;
        } else if (
          OWN_INPUT_PROBES.some(
            ({ checkId, key }) => checkId === id && probes[key] === null,
          )
        ) {
          // PP-447: undecided. A pick fills a check someone set to "Not set" too.
          draw.saw("Not set beside the pick");
        } else if (now !== (tool && id !== misfit ? NEW : undefined)) {
          return `${id} had none: it gets the pick if it fits`;
        }
      }
    },
    { runs: 6_000, seed: 1 },
  );
});

it("reads back the settings it saved, and refuses to save a blank tool", async () => {
  await checkProperty(
    (draw) => {
      const probes: ConformanceProbes = {
        ...drawProbes(draw, "saved"),
        ...(draw.choice(1) && {
          tasksProbe: { toolName: "job", inputResponses: { a: "yes" } },
        }),
        ...(draw.choice(1) && { uiToolResultProbe: { toolName: "show" } }),
        ...(draw.choice(1) && {
          insufficientScopeProbe: { toolName: "cancel", scope: "orders:write" },
        }),
        ...(draw.choice(1) && {
          tasksOverrides: {
            "tasks-ttl-shape": { toolName: "own", arguments: { a: 1 } },
          },
        }),
      };
      const stored = encodeStoredProbes(probes);
      draw.note(JSON.stringify({ probes, stored }));
      const { promptOverrides: _none, ...read } = decodeStoredProbes(
        JSON.parse(JSON.stringify(stored)),
      ) as ConformanceProbes;
      // With no tool in the group, "Not set" and nothing read the same.
      const wanted = { ...probes };
      for (const { key, group } of OWN_INPUT_PROBES) {
        if (wanted[key] === null && !wanted[group]) delete wanted[key];
      }
      try {
        expect(read).toEqual(wanted);
      } catch {
        return "reads back what it saved";
      }
      for (const probe of Object.values(stored)) {
        const args = (probe as { arguments?: unknown } | null)?.arguments;
        if (args !== undefined && typeof args !== "string")
          return "stores arguments as text";
      }
      const [key] = draw.pick(Object.entries(PROTOCOL_PROBES));
      const blank = encodeStoredProbes({
        ...probes,
        [key]: { toolName: draw.pick(["", " "]) },
      });
      if (key in blank)
        return "the backend refuses a blank tool, and the whole save with it";
    },
    { runs: 3_000, seed: 1 },
  );
});
