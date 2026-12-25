/**
 * Launching a whole swarm run on the server, planning one with nothing
 * written, and stopping and resuming one: what Run again and the swarm run
 * page do, for agents.
 */
import { swarmComposeInput } from "./swarm-compose.js";
import { operationInputError } from "./resource-selectors.js";
import type { PlatformApiClient } from "./client.js";
import type { PlatformProject } from "./types.js";
import { z } from "zod";
import {
  MAX_SWARM_ENVIRONMENTS,
  MAX_SWARM_ITERATIONS,
  MIN_SWARM_ITERATIONS,
} from "../contract/swarm-limits.js";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
  toSelectedProjectInfo,
} from "./operation-support.js";
import { derivePermalinks, noPermalink } from "./permalinks.js";
import type { SelectedProjectInfo } from "./show-servers.js";
import type {
  PlatformSwarmRunLaunched,
  PlatformSwarmRunPlan,
  PlatformSwarmRunStopped,
} from "./swarm-run-launch-types.js";

/** The backend's bounds, so a malformed request fails before a round trip. */
const iterations = z
  .number()
  .int()
  .min(MIN_SWARM_ITERATIONS)
  .max(MAX_SWARM_ITERATIONS);
const environmentIds = z
  .array(z.string().trim().min(1))
  .max(MAX_SWARM_ENVIRONMENTS);
const project = z
  .string()
  .trim()
  .min(1)
  .optional()
  .describe(PROJECT_SELECTOR_DESCRIPTION);

const planSwarmRunInput = z.object({
  project,
  swarmRun: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Launch this swarm run's goals again: its swarmRunId."),
  swarm: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Launch this swarm's goals: those of its latest swarm run, or its goals if it has never run."
    ),
  goals: z
    .array(
      z.object({
        goalId: z.string().trim().min(1).describe("Goal id."),
        iterations: iterations
          .optional()
          .describe("Sessions per target for this goal, 1-5."),
        environmentIds: environmentIds
          .optional()
          .describe("Environments this goal runs against, at most 10."),
      })
    )
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Launch exactly these goals, each optionally with its own iterations and environments. With `swarm`, they launch for that swarm."
    ),
  goalIds: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(100)
    .optional()
    .describe("Launch only these goals of the swarm run or swarm."),
  iterations: iterations
    .optional()
    .describe(
      "Sessions per target, 1-5, for every goal that sets none of its own. A goal's sessions are its targets x iterations."
    ),
  environmentIds: environmentIds
    .optional()
    .describe(
      "Environments every goal that sets none of its own runs against, at most 10, instead of its own targets."
    ),
  mcpTraffic: z.strictObject({
    requestsPerMinute: z.number().int().min(1).max(600).optional()
      .describe("Request starts per minute to each MCP server, shared by the swarm."),
    backoff: z.boolean().optional()
      .describe("Pause requests when the server rate-limits them. Defaults to on when a rate is set."),
  }).optional(),
  expectedSponsored: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "How many of this launch's conversations you expect to be sponsored (paid from MCPJam's allowance instead of the organization's credits). The launch is refused with a 409 `swarm_funding_changed` when fewer would be, and nothing starts. Omit it to accept whatever split applies."
    ),
});

const idempotencyKey = z.string().trim().min(1).max(200);
const KEY_DESCRIPTION =
  "The same key answers with the same launch instead of starting a second one, and resumes it once it was stopped or interrupted.";

const launchSwarmRunInput = planSwarmRunInput.extend({
  compose: swarmComposeInput.optional(),
  idempotencyKey: idempotencyKey
    .optional()
    .describe(
      `Retry key. ${KEY_DESCRIPTION} Omit it and every call starts a new swarm run.`
    ),
});

/**
 * The launch input with the key required, for a surface whose caller retries
 * a call it believes failed: the MCP catalog lists `launch_swarm_run` with it.
 */
export const launchSwarmRunKeyedInput = launchSwarmRunInput.extend({
  idempotencyKey: idempotencyKey.describe(
    `Retry key. Choose one and send it again unchanged on a retry. ${KEY_DESCRIPTION}`
  ),
});

const swarmRunInput = z.object({
  project,
  swarmRun: z
    .string()
    .trim()
    .min(1)
    .describe("Swarm run id: the `swarmRunId` a launch returned."),
});

export type PlanSwarmRunInput = z.infer<typeof planSwarmRunInput>;
export type LaunchSwarmRunInput = z.infer<typeof launchSwarmRunInput>;
export type StopSwarmRunInput = z.infer<typeof swarmRunInput>;
export type ResumeSwarmRunInput = z.infer<typeof swarmRunInput>;

type InProject<T> = { project: SelectedProjectInfo } & T;
export type LaunchSwarmRunResult = InProject<PlatformSwarmRunLaunched>;
export type PlanSwarmRunResult = InProject<PlatformSwarmRunPlan>;
export type StopSwarmRunResult = InProject<PlatformSwarmRunStopped>;
export type ResumeSwarmRunResult = InProject<PlatformSwarmRunLaunched>;

/** A swarm run is the run page on the Swarms surface: `/swarms/<swarmRunId>`. */
const swarmRunPermalink = derivePermalinks<
  unknown,
  InProject<{ swarmRunId: string }>
>((result) => [
  { type: "goal_run", id: result.swarmRunId, projectId: result.project?.id },
]);

export function makeLaunchSwarmRunOperation(
  targets: (
    client: PlatformApiClient,
    project: PlatformProject,
    input: LaunchSwarmRunInput,
    signal: AbortSignal | undefined
  ) => Promise<string[] | undefined>
): PlatformOperation<LaunchSwarmRunInput, LaunchSwarmRunResult> {
  return {
    name: "launch_swarm_run",
    risk: "spend",
    title: "Launch an MCPJam swarm run",
    description:
      "Launch a swarm run in one call: the goals of a swarm run again (`swarmRun`), of a swarm's latest swarm run (`swarm`), or of an explicit list (`goals`). It replies once the first goal has started; the rest start in the background, and get_swarm_run reports their progress. Repeating the call with the same idempotencyKey answers with the same launch, and resumes it if it was stopped or interrupted. Sessions = goals x targets x iterations, and each one spends. plan_swarm_run returns that count, and any problem that would refuse the launch, with nothing launched.",
    readOnly: false,
    permalink: swarmRunPermalink,
    inputSchema: launchSwarmRunInput,
    async execute(
      { project: selector, idempotencyKey: key, compose, ...body },
      { client, signal, onScopeResolved }
    ) {
      const { project } = await resolveProjectOrThrow(
        { client, signal, onScopeResolved },
        selector
      );
      const ids = await targets(client, project, { ...body, compose }, signal);
      if (ids) body.environmentIds = ids;
      const launched = await client.launchSwarmRun(
        { projectId: project.id, body },
        { signal, ...(key ? { idempotencyKey: key } : {}) }
      );
      return { project: toSelectedProjectInfo(project), ...launched };
    },
  };
}

export const planSwarmRunOperation: PlatformOperation<
  PlanSwarmRunInput,
  PlanSwarmRunResult
> = {
  name: "plan_swarm_run",
  title: "Plan an MCPJam swarm run",
  description:
    "Preview a launch with saved targets only. This read-only operation cannot preview compose. It returns targets, iterations, session counts, problems and funding for the requested goals.",
  readOnly: true,
  permalink: noPermalink(
    "no-addressable-resource",
    "A plan names nothing that exists yet; launch_swarm_run's result links the swarm run it starts."
  ),
  inputSchema: planSwarmRunInput.strict(),
  async execute(
    { project: selector, ...body },
    { client, signal, onScopeResolved }
  ) {
    if ("compose" in body) {
      throw operationInputError(
        "Cannot preview compose without creating environments. Plan with saved environmentIds instead."
      );
    }
    const { project } = await resolveProjectOrThrow(
      { client, signal, onScopeResolved },
      selector
    );
    const plan = await client.planSwarmRun(
      { projectId: project.id, body },
      { signal }
    );
    return { project: toSelectedProjectInfo(project), ...plan };
  },
};

export const stopSwarmRunOperation: PlatformOperation<
  StopSwarmRunInput,
  StopSwarmRunResult
> = {
  name: "stop_swarm_run",
  risk: "destructive",
  title: "Stop an MCPJam swarm run",
  description:
    "Stop a swarm run: its launch starts no more goals, and every goal run still running is stopped, settling its in-flight and pending sessions. Each of those goal runs comes back `stopped`, `finished` (it ended on its own first) or `failed` (the stop was refused, with why). A goal that was starting at that moment can still start; get_swarm_run shows it, and stopping again stops it. Results already collected are kept.",
  readOnly: false,
  permalink: noPermalink("mutation-only"),
  inputSchema: swarmRunInput,
  async execute(input, { client, signal, onScopeResolved }) {
    const { project } = await resolveProjectOrThrow(
      { client, signal, onScopeResolved },
      input.project
    );
    const stopped = await client.stopSwarmRun(
      { projectId: project.id, swarmRunId: input.swarmRun },
      { signal }
    );
    return { project: toSelectedProjectInfo(project), ...stopped };
  },
};

export const resumeSwarmRunOperation: PlatformOperation<
  ResumeSwarmRunInput,
  ResumeSwarmRunResult
> = {
  name: "resume_swarm_run",
  risk: "spend",
  title: "Resume an MCPJam swarm run",
  description:
    "Start the goals that a stopped or interrupted launch did not start, with the iterations, environments and run keys they were given, so no goal starts twice. Only the person who started the launch can resume it. A launch that is still launching, or has finished, comes back unchanged.",
  readOnly: false,
  permalink: swarmRunPermalink,
  inputSchema: swarmRunInput,
  async execute(input, { client, signal, onScopeResolved }) {
    const { project } = await resolveProjectOrThrow(
      { client, signal, onScopeResolved },
      input.project
    );
    const launched = await client.resumeSwarmRun(
      { projectId: project.id, swarmRunId: input.swarmRun },
      { signal }
    );
    return { project: toSelectedProjectInfo(project), ...launched };
  },
};
