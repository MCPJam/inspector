/**
 * The create flow's environment-selection key.
 *
 * This key decides whether previously resolved environments and already-created
 * journeys can be reused. Getting it wrong is SILENT: the flow still runs, it
 * just runs the wrong thing.
 */
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { buildEnvironmentSelectionKey } from "../new-swarm-flow-draft";

type Selection = Parameters<typeof buildEnvironmentSelectionKey>[0];

const subset = (draw: Draw, ids: string[]) =>
  ids.filter(() => draw.pick([false, true]));

function selection(draw: Draw): Selection {
  const skillIds = draw.pick([
    [],
    ["skill-a"],
    ["skill-a", "skill-b"],
    ["skill-b", "skill-a"],
  ]);
  return {
    composeMode: draw.pick([false, true]),
    environmentIds: subset(draw, ["env-1", "env-2"]),
    hostIds: subset(draw, ["host-1", "host-2"]),
    serverAttachmentId: draw.pick([null, "group-1", "group-2"]),
    computerEnvironmentId: draw.pick([null, "image-1", "image-2"]),
    skillSelection: {
      skillIds,
      versionPins: skillIds.flatMap((skillId) => {
        const versionId = draw.pick([null, "v1", "v2"]);
        return versionId ? [{ skillId, versionId }] : [];
      }),
    },
    customized: draw.pick([false, true]),
  };
}

it("changes whenever another setup is picked, whichever part of it moved", async () => {
  const report = await checkProperty(
    (draw) => {
      const before = selection(draw);
      const other = selection(draw);
      const part = draw.pick(Object.keys(before) as (keyof Selection)[]);
      // One part at a time: the edit most easily missed.
      const after = draw.pick([{ ...before, [part]: other[part] }, other]);
      const same = JSON.stringify(before) === JSON.stringify(after);
      const keys = [before, after].map(buildEnvironmentSelectionKey);
      draw.note(`${JSON.stringify(before)}\n${JSON.stringify(after)}`);
      if (!same) draw.saw(part);
      if ((keys[0] === keys[1]) !== same) return "one key for one setup";
    },
    { runs: 10_000, seed: 1 },
  );
  expect(Object.keys(report.saw)).toHaveLength(7);
  for (const count of Object.values(report.saw))
    expect(count).toBeGreaterThan(300);
});

it("stays the same when only the way the setup is written changes", async () => {
  await checkProperty(
    (draw) => {
      const setup = selection(draw);
      const { skillIds, versionPins = [] } = setup.skillSelection!;
      const rewritten: Selection = {
        ...setup,
        // These run as a set. Skills do not: their order is how they are read.
        environmentIds: [...setup.environmentIds].reverse(),
        hostIds: [...setup.hostIds].reverse(),
        serverAttachmentId: setup.serverAttachmentId ?? undefined,
        computerEnvironmentId: setup.computerEnvironmentId ?? undefined,
        skillSelection:
          skillIds.length === 0
            ? draw.pick([null, undefined])
            : {
                skillIds,
                ...(versionPins.length > 0 && {
                  versionPins: [...versionPins].reverse(),
                }),
              },
      };
      draw.note(`${JSON.stringify(setup)}\n${JSON.stringify(rewritten)}`);
      if (
        buildEnvironmentSelectionKey(setup) !==
        buildEnvironmentSelectionKey(rewritten)
      ) {
        return "the same setup keeps its key";
      }
    },
    { runs: 2_000, seed: 1 },
  );
});
