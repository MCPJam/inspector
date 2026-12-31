/**
 * Grading a swarm run's sessions again: what the swarm run page's regrade
 * does, for agents.
 */
import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
  toSelectedProjectInfo,
} from "./operation-support.js";
import { derivePermalinks } from "./permalinks.js";
import { operationInputError } from "./resource-selectors.js";
import type { SelectedProjectInfo } from "./show-servers.js";
import type { PlatformSwarmRunJudgeRequested } from "./swarm-run-judge-types.js";

const requestSwarmRunJudgeInput = z.object({
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(PROJECT_SELECTOR_DESCRIPTION),
  swarmRun: z
    .string()
    .trim()
    .min(1)
    .describe("Swarm run id: the `swarmRunId` a launch returned."),
  sessions: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Grade only these sessions of the swarm run, by session id, at most 200. Omit to grade every session without a verdict."
    ),
  model: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Judge model for these grades only; omit for each goal run's own judge."
    ),
});

export type RequestSwarmRunJudgeInput = z.infer<
  typeof requestSwarmRunJudgeInput
>;
export type RequestSwarmRunJudgeResult = {
  project: SelectedProjectInfo;
} & PlatformSwarmRunJudgeRequested;

export const requestSwarmRunJudgeOperation: PlatformOperation<
  RequestSwarmRunJudgeInput,
  RequestSwarmRunJudgeResult
> = {
  name: "request_swarm_run_judge",
  risk: "spend",
  title: "Grade an MCPJam swarm run again",
  description:
    "Queue a goal-completion grade for each session of a swarm run that has no verdict (no grade, or a failed one), or only for the named `sessions`, optionally on another judge `model`. Sessions with a completed grade or one still running are left as they were; with `sessions`, the reply lists those under `skipped` with the reason. Each grade SPENDS the organization's credits, billed as the swarm run's own grades are. Returns a pending receipt at once; follow progress with get_swarm_run, whose grading counts are final once `settled` is true, and send the user to the swarm run page for each session's grade. A session whose grade is still queued or running is not graded twice, but a session whose grade failed is queued again, and billed again, on the next request.",
  readOnly: false,
  permalink: derivePermalinks<unknown, RequestSwarmRunJudgeResult>((result) => [
    { type: "goal_run", id: result.swarmRunId, projectId: result.project?.id },
  ]),
  inputSchema: requestSwarmRunJudgeInput,
  async execute(input, { client, signal, onScopeResolved }) {
    // The CLI passes flags without parsing them, so a blank model would reach
    // here and fall back to the run's own judge without a word.
    if (input.model !== undefined && !input.model.trim()) {
      throw operationInputError(
        "The judge model is blank. Name a model, or leave it out to grade with each goal run's own judge."
      );
    }
    const { project } = await resolveProjectOrThrow(
      { client, signal, onScopeResolved },
      input.project
    );
    const requested = await client.requestSwarmRunJudge(
      {
        projectId: project.id,
        swarmRunId: input.swarmRun,
        body: {
          ...(input.sessions ? { sessionIds: input.sessions } : {}),
          ...(input.model ? { model: input.model } : {}),
        },
      },
      { signal }
    );
    return { project: toSelectedProjectInfo(project), ...requested };
  },
};
