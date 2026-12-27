/**
 * Turn a run's COMMITTED skill pins into the two frozen-skill channels the
 * runner consumes. Shared by suite runs and their replays (pins frozen on the
 * run snapshot), environment quick runs (pins frozen on each committed
 * iteration) and swarm targets (pins frozen on the swarm's snapshot), so the
 * surfaces cannot drift in how a pin becomes a skill.
 *
 * Strict throughout — every failure throws before any model call:
 *   - a pinned supporting file whose blob is unreachable fails, attributed to
 *     the skill and the path (`url: null` is an unreachable blob, never "no
 *     file");
 *   - the harness shape downloads those same files, here in preparation rather
 *     than per iteration.
 * An eval run stopped here reports its skills-delivered event as `failed`.
 *
 * An EMPTY pin set is a real answer and stays empty: `pinnedSkillSource`
 * holds no pins, which plans every iteration with no skills, and a harness
 * box clears for it (an absent source would leave the box's skills as they are).
 */
import type { PinnedSkillArtifact } from "@/shared/skill-types";
import type { RunPluginServer } from "../plugins/run-plugin-servers.js";
import {
  resolveTurnSkills,
  toSkillsAtTurn,
  turnRuntime,
  type PinnedSkillSource,
  type TurnSkills,
} from "../environments/turn-skills.js";
import {
  reportSkillsDelivered,
  reportSkillsUndelivered,
} from "../environments/skills-delivered-event.js";
import { runPinnedSkillsToHarnessArtifacts } from "./run-pinned-harness-skills.js";
import { runtimeEvalServerSkills, type EvalSkillAccess } from "./server-skill-artifacts.js";
import type { EvalSkillPin } from "./server-skill-manifest.js";
import {
  assertPinnedSkillFilesReachable,
  buildRunCapabilitySet,
  type RunPinnedPluginVersion,
  type RunPinnedSkill,
} from "./run-plugin-snapshot.js";

export type BuiltPinnedSkillSource = {
  pinnedSkillSource: PinnedSkillSource;
};

export async function buildPinnedSkillSource(args: {
  /** The committed pins, content joined. `[]` means "delivers no skills". */
  pins: readonly RunPinnedSkill[];
  evalServerSkills?: { pins: readonly EvalSkillPin[]; access: EvalSkillAccess };
  /**
   * The copies a harness writes to its box, one per pin in pin order, when the
   * caller fetched them itself: a swarm target's, which the swarm runner
   * fetches and caches by content. Absent: built from the pins here, with
   * every supporting file downloaded.
   */
  harnessSkills?: readonly PinnedSkillArtifact[];
  /**
   * The plugin versions the commit recorded — the snapshot's own record, never
   * re-resolved to a plugin's active version.
   */
  pluginVersions: readonly RunPinnedPluginVersion[];
  /** D2's verified plugin servers for THIS execution. */
  pluginServers: readonly RunPluginServer[];
  /** The server set the execution connected, in connection order. */
  effectiveServerIds: readonly string[];
  /** Display names index-aligned with `effectiveServerIds`; may be empty. */
  serverNames?: readonly string[];
  /**
   * False for a swarm target: a failure here reports an eval run's
   * skills-delivered event, and swarm turns report none yet.
   */
  reportsFailure?: boolean;
}): Promise<BuiltPinnedSkillSource> {
  try {
    assertPinnedSkillFilesReachable(args.pins);
    const downloaded = args.harnessSkills
      ? [...args.harnessSkills]
      : await runPinnedSkillsToHarnessArtifacts(args.pins);
    const set = buildRunCapabilitySet({
      pins: args.pins,
      // Pinned files are read from the bytes downloaded above, not from the
      // prepared links, which a long run can outlast.
      downloadedPins: downloaded,
      pluginVersions: args.pluginVersions,
      pluginServers: args.pluginServers,
      effectiveServerIds: args.effectiveServerIds,
      ...(args.serverNames ? { serverNames: args.serverNames } : {}),
    });
    if (args.evalServerSkills) {
      set.serverSkills.push(...runtimeEvalServerSkills({
        ...args.evalServerSkills,
        set,
        serverIds: args.effectiveServerIds,
        serverNames: args.serverNames,
      }));
    }
    return {
      pinnedSkillSource: {
        kind: "pins",
        pins: args.pins,
        evalSkillPins: args.evalServerSkills?.pins,
        set,
        harnessSkills: withServerCaptures(args.pins, downloaded, set),
      },
    };
  } catch (error) {
    if (args.reportsFailure !== false) {
      reportSkillsUndelivered("eval", args.pins.length);
    }
    throw error;
  }
}

/**
 * The harness copies, each one captured from a server stamped with its
 * capture as the run's set holds it: under the set's ref, so a harness's
 * skill tools address it as MCPJam's agent does in the same run.
 */
function withServerCaptures(
  pins: readonly RunPinnedSkill[],
  copies: PinnedSkillArtifact[],
  set: PinnedSkillSource["set"],
): PinnedSkillArtifact[] {
  return copies.map((copy, index) => {
    const pin = pins[index];
    const skill = set.serverSkills.find(
      (entry) =>
        entry.skillId === pin?.serverSkillId &&
        entry.versionId === pin?.serverSkillVersionId,
    );
    if (!skill) return copy;
    return {
      ...copy,
      server: {
        serverSkillId: skill.skillId,
        versionId: skill.versionId,
        serverId: skill.serverId,
        serverLabel: skill.serverLabel,
        ref: skill.ref,
        skillUri: skill.skillUri,
        versionNumber: skill.versionNumber,
        capturedAt: skill.capturedAt,
        ...(skill.contentSha256 !== undefined
          ? { contentSha256: skill.contentSha256 }
          : {}),
        ...(skill.files.length > 0
          ? {
              fileSizes: Object.fromEntries(
                skill.files.map((file) => [file.path, file.size]),
              ),
            }
          : {}),
      },
    };
  });
}

/**
 * One eval iteration's skills: the plan for the engine it runs on, and the
 * `skillsAtTurn` rows its turns record. Both iteration runners ask here, so a
 * harness iteration can never be handed its run's pins as agent tools as well
 * as on its box.
 *
 * A run that froze its skills records them on every turn, as `[]` when it
 * froze none (a suite without skills, or the without-skills arm of an A/B
 * run): those turns did run with none. An iteration with no frozen set to go
 * by (a quick run without an environment) records nothing, since `[]` would
 * claim it ran with none.
 *
 * The plan is also the iteration's skills-delivered event, unless its turns
 * run on a harness whose box writer reports them.
 */
export function iterationTurnSkills(args: {
  pinnedSkillSource?: PinnedSkillSource;
  /** The iteration's resolved client config. */
  execution: { agentLoop?: string; harness?: string };
  modelContextTokens?: number;
  /** The caller reports each harness turn from its box write
   *  (`reportBoxSkillsDelivered`). */
  harnessTurnsReport?: boolean;
}): { skills: TurnSkills; skillsAtTurn?: Array<Record<string, unknown>> } {
  const skills = resolveTurnSkills({
    source: args.pinnedSkillSource ?? { kind: "none" },
    runtime: turnRuntime(args.execution),
    ...(args.modelContextTokens !== undefined
      ? { modelContextTokens: args.modelContextTokens }
      : {}),
  });
  if (!args.harnessTurnsReport || skills.runtime.kind !== "harness") {
    reportSkillsDelivered("eval", skills);
  }
  return args.pinnedSkillSource
    ? { skills, skillsAtTurn: toSkillsAtTurn(skills) }
    : { skills };
}
