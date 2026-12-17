import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import { resolveProjectOrThrow } from "./operation-support.js";
import { operationInputError } from "./resource-selectors.js";
import { noPermalink } from "./permalinks.js";
import type { PlatformClimbStarted } from "./climb-types.js";
import type { PlatformEvalRunCreated } from "./types.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const pin = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("preview"),
    serverId: id,
    catalogHash: z.string().regex(/^[a-f0-9]{64}$/),
    buildId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,127}$/),
  }),
  z.strictObject({
    kind: z.literal("mock"),
    serverId: id,
    mockVersion: z.number().int().positive(),
  }),
]);

const startInput = z.strictObject({
  project: z.string().optional(),
  runId: id,
  serverId: id,
  objective: z.enum(["pass_rate", "tokens"]),
  findingId: id.optional(),
});

export const startExperimentOperation: PlatformOperation<
  z.infer<typeof startInput>,
  PlatformClimbStarted
> = {
  name: "start_experiment",
  title: "Start an Experiment",
  description:
    "Start from a completed run and its registered server. Optionally cite a finding as the reason. This does not run a round.",
  readOnly: false,
  risk: "none",
  permalink: noPermalink(
    "no-addressable-resource",
    "Open the Experiment in Inspector."
  ),
  inputSchema: startInput,
  async execute({ project: selector, ...input }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.startClimb(
      { projectId: project.id, ...input },
      { signal: context.signal }
    );
  },
};

const inputSchema = z.strictObject({
  project: z.string().optional(),
  climbId: id,
  requestKey: z.string().trim().min(1).max(200),
  planHash: z.string().min(1),
  control: pin,
  candidate: pin,
  kind: z.enum(["baseline", "change"]),
  controlRunId: id.optional(),
  parentRunId: id.optional(),
  aimKey: z.enum(["pass_rate", "tokens"]).optional(),
  summary: z.string().trim().min(1).max(500),
  removals: z
    .array(
      z.strictObject({
        kind: z.enum(["tool", "skill"]),
        name: z.string().min(1),
      })
    )
    .optional(),
  liveSkillsEnabled: z.literal(true).optional(),
});
type Input = z.infer<typeof inputSchema>;

export const submitExperimentRoundOperation: PlatformOperation<
  Input,
  PlatformEvalRunCreated & { number: number }
> = {
  name: "submit_experiment_round",
  title: "Run an Experiment round",
  description:
    "Run the unchanged baseline first, then a change with its settled controlRunId and objective. Use registered server IDs and exact build versions or pinned mock versions. Reuse a request key only for an identical retry.",
  readOnly: false,
  risk: "spend",
  permalink: noPermalink(
    "no-addressable-resource",
    "Open the Experiment in Inspector to review the result."
  ),
  inputSchema,
  async execute(input, context) {
    const { project } = await resolveProjectOrThrow(context, input.project);
    const { client, signal } = context;
    const {
      climbId,
      control,
      candidate,
      controlRunId,
      planHash,
      kind,
      requestKey,
      summary,
      aimKey,
      removals = [],
      liveSkillsEnabled,
    } = input;
    const baseline = kind === "baseline";
    const active = baseline ? control : candidate;
    if (
      control.kind !== candidate.kind ||
      (baseline
        ? controlRunId || input.parentRunId || aimKey || removals.length
        : !controlRunId || !aimKey) ||
      (active.kind === "preview" && (liveSkillsEnabled || removals.length))
    ) {
      throw operationInputError(
        "Use matching targets. Provide a control run and objective only for a change."
      );
    }
    const scope = { projectId: project.id, climbId };
    const { climb, rounds, experimentLaunchVersion } = await client.getClimb(
      scope,
      { signal }
    );
    const parentRunId =
      input.parentRunId ?? controlRunId ?? climb.baselineRunId;
    if (
      experimentLaunchVersion !== 1 ||
      climb.state === "stopped" ||
      (control.kind === "preview" && control.serverId !== climb.serverId) ||
      (!baseline &&
        (!rounds.some(
          (r) =>
            r.runId === controlRunId &&
            r.kind === "baseline" &&
            r.status === "settled"
        ) ||
          !rounds.some(
            (r) => r.runId === parentRunId && r.status === "settled"
          )))
    ) {
      throw operationInputError(
        "Check Experiment access, baseline and settled parent before launching."
      );
    }
    return client.launchClimbRound(
      {
        ...scope,
        experiment: {
          version: 1,
          requestKey,
          summary,
          kind,
          aimKey,
          removals,
          liveSkillsEnabled,
          baselineRunId: climb.baselineRunId,
          parentRunId,
          mockServerId: active.serverId,
          mockVersion: active.kind === "mock" ? active.mockVersion : 0,
          pair: { planHash, control, candidate, controlRunId },
        },
        launch: { suiteId: climb.suiteId, serverIds: [active.serverId] },
      },
      { signal }
    );
  },
};
