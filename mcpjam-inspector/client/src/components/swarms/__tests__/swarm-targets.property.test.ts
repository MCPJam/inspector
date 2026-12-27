import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { swarmAttemptChatSessionId } from "@/shared/swarm-session-id";
import {
  attemptTargetKey,
  buildSwarmRunTargets,
  findAttemptForSelection,
  findTargetCellForChatSessionId,
} from "../swarm-targets";

it("keeps every target of a run in its own column, with its own sessions", async () => {
  const report = await checkProperty(
    (draw) => {
      // Runs from before environments carry no target ids; later ones always do.
      const old = draw.choice(4) === 4;
      const hosts = Array.from({ length: 1 + draw.choice(3) }, (_, i) => {
        const hostId = draw.pick(["h1", "h2"]);
        const environment = !old && draw.pick([true, true, false]);
        return {
          hostId,
          hostName: draw.pick(["MCPJam", undefined]),
          targetId: environment
            ? `environment:e${i}`
            : old
              ? undefined
              : `host:${hostId}`,
          modelId: draw.pick([
            "openai/gpt-5-nano",
            "anthropic/claude-haiku-4.5",
            undefined,
          ]),
          ...(environment && {
            environmentRef: {
              environmentId: `e${i}`,
              name: draw.pick(["MCPJam", "Prod", ""]),
              revision: 1,
            },
          }),
        };
      });
      // A run lists a client at most once without an environment.
      const legacy = hosts
        .filter((host) => !host.environmentRef)
        .map((host) => host.hostId);
      if (new Set(legacy).size !== legacy.length) return draw.skip();

      const clientsGone = draw.choice(1) === 1;
      const targets = buildSwarmRunTargets({
        hostSummaries: hosts.map(({ hostId, targetId }) => ({
          hostId,
          targetId,
        })),
        snapshotHosts: hosts,
        hostName: (id) => (clientsGone ? undefined : `Live ${id}`),
      });
      draw.note(JSON.stringify({ hosts, targets }));
      const distinct = (values: string[]) =>
        new Set(values).size === values.length;
      if (!distinct(targets.map((target) => target.key)))
        return "one column each";
      if (!distinct(targets.map((target) => target.label)))
        return "labels tell them apart";
      if (targets.some((target) => !target.label.trim()))
        return "no blank label";
      const unnamed = hosts.findIndex((host) => !host.environmentRef?.name);
      const saved = hosts[unnamed]?.hostName;
      if (clientsGone && saved && !targets[unnamed]!.label.startsWith(saved))
        return "a client deleted since keeps the name it ran under";

      const attempts = hosts.flatMap((host) =>
        [0, 1].map((sessionIdx) => ({
          hostId: host.hostId,
          targetId: host.targetId ?? null,
          sessionIdx,
          chatSessionId: swarmAttemptChatSessionId(
            "run-1",
            {
              hostId: host.hostId,
              environmentId: host.environmentRef?.environmentId,
            },
            sessionIdx,
          ),
        })),
      );
      for (const attempt of attempts) {
        const cell = findTargetCellForChatSessionId({
          runId: "run-1",
          targets,
          sessionsPerTarget: 2,
          chatSessionId: attempt.chatSessionId,
        });
        const key = attemptTargetKey(attempt);
        if (
          cell?.target.key !== key ||
          cell.sessionIndex !== attempt.sessionIdx
        ) {
          return "a session link opens its own cell";
        }
        const selection = { targetKey: key, sessionIndex: attempt.sessionIdx };
        const unclaimed = attempts.map((row) => ({
          ...row,
          chatSessionId: null,
        }));
        const at = attempts.indexOf(attempt);
        if (findAttemptForSelection(unclaimed, selection) !== unclaimed[at]) {
          return "a cell shows its own attempt";
        }
        // The session the runner claimed wins over the cell it is listed in.
        const claimed = {
          ...selection,
          targetKey: "moved",
          chatSessionId: attempt.chatSessionId,
        };
        if (findAttemptForSelection(attempts, claimed) !== attempt) {
          return "a claimed session shows its own attempt";
        }
      }
      if (hosts.filter((host) => host.hostId === "h1").length > 1)
        draw.saw("shared client");
    },
    { runs: 3_000, seed: 1 },
  );
  expect(report.saw["shared client"]).toBeGreaterThan(500);
});

it("finds no cell or attempt for a session that is not in the run", () => {
  const targets = buildSwarmRunTargets({
    hostSummaries: [{ hostId: "h1" }],
    hostName: () => "MCPJam",
  });
  const run = { runId: "run-1", targets, sessionsPerTarget: 1 };
  for (const chatSessionId of ["synth_run-1_h1_1", "synth_run-2_h1_0", ""]) {
    expect(
      findTargetCellForChatSessionId({ ...run, chatSessionId }),
    ).toBeNull();
  }
  expect(
    findAttemptForSelection(undefined, { targetKey: "h1", sessionIndex: 0 }),
  ).toBeNull();
});

it("tells two setups of one name apart by their model, not by a number", () => {
  const hosts = ["openai/gpt-5-nano", "anthropic/claude-haiku-4.5"].map(
    (modelId, i) => ({
      hostId: "h1",
      hostName: "MCPJam",
      modelId,
      targetId: `environment:e${i}`,
      environmentRef: { environmentId: `e${i}`, name: "Nightly" },
    }),
  );
  const targets = buildSwarmRunTargets({
    hostSummaries: hosts,
    snapshotHosts: hosts,
    hostName: () => "MCPJam",
  });
  const [first, second] = targets;
  expect(first?.model).toBeTruthy();
  expect(second?.model).not.toBe(first?.model);
  expect(targets.map(({ label }) => label)).toEqual(
    targets.map(({ model }) => `Nightly · ${model}`),
  );
});
