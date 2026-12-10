/**
 * `get_tool_errors`: a swarm run's or an eval run's failed tool calls,
 * grouped by client, server, tool, where the call stopped and its cause, one
 * page of sessions at a time.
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
import type { PlatformToolErrors } from "./tool-errors-types.js";

const getToolErrorsInput = z.object({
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
    .optional()
    .describe("Swarm run id: the `swarmRunId` on a goal run."),
  evalRun: z.string().trim().min(1).optional().describe("Eval run id."),
  cursor: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Pass the previous response's nextCursor to read the next page."),
  sessionLimit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe("Sessions to read for this page, 1-200. Defaults to 200."),
});

export type GetToolErrorsInput = z.infer<typeof getToolErrorsInput>;
export type GetToolErrorsResult = {
  project: SelectedProjectInfo;
  /** Which sessions the groups and counts cover. */
  pageNote: string;
  toolErrors: PlatformToolErrors;
};

/**
 * Says that the counts cover one page, how to read the next, and when sums
 * across pages are lower bounds. One page's own counts are always exact.
 */
function toolErrorsPageNote(page: PlatformToolErrors): string {
  const { sessionsRead, sessionsTotal, complete } = page.coverage;
  const of = sessionsTotal === null ? "" : ` of the run's ${sessionsTotal}`;
  const notes = [
    `These groups and counts cover the ${sessionsRead} sessions this page read${of}.`,
  ];
  if (page.groupsOmitted > 0) {
    notes.push(
      complete
        ? `${page.groupsOmitted} more groups past this page's 200 are counted only in groupsOmitted and left out of this response, so counts added across earlier pages and this one are lower bounds.`
        : `${page.groupsOmitted} more groups past this page's 200 are counted only in groupsOmitted, so a group left out here can show up on another page without these calls, and counts added across pages that include this one are lower bounds.`
    );
  }
  notes.push(
    complete
      ? "No sessions remain after it."
      : "Pass nextCursor as cursor to read the next page, then add the counts of groups with the same client (id, model and harness), server, tool, stoppedAt and cause. The sums are exact unless a page you add has groupsOmitted above 0; then they are lower bounds."
  );
  return notes.join(" ");
}

export const getToolErrorsOperation: PlatformOperation<
  GetToolErrorsInput,
  GetToolErrorsResult
> = {
  name: "get_tool_errors",
  title: "Get the tool errors of an MCPJam run",
  description:
    "The failed tool calls of one swarm run or eval run, grouped by client, server, tool, where the call stopped (stoppedAt: client, transport, server, tool or unknown) and its cause (agent_arguments, rate_limit, validation, auth, state, runtime or unknown), with how the cause was decided (basis). Each group counts its calls, sessions and recovered calls, lists the argument paths that broke the tool's schema with the schema it advertised, and gives one example call with redacted arguments and error; read the whole session with get_chat_session_trace. " +
    "Name exactly one of swarmRun or evalRun. One response reads up to sessionLimit sessions (default 200) or 20 seconds, and its groups and counts cover only that page; nextCursor is present while sessions remain. Calls to a tool no server has join no group and are counted in coverage.unknownToolCalls.",
  readOnly: true,
  permalink: derivePermalinks((result) =>
    result.toolErrors.run.kind === "swarm"
      ? [
          // A swarm run is the run page on the Swarms surface.
          {
            type: "goal_run",
            id: result.toolErrors.run.id,
            projectId: result.project?.id,
          },
        ]
      : []
  ),
  inputSchema: getToolErrorsInput,
  async execute(input, { client, signal, onScopeResolved }) {
    if ((input.swarmRun === undefined) === (input.evalRun === undefined)) {
      throw operationInputError("Name exactly one of swarmRun or evalRun.");
    }
    const { project } = await resolveProjectOrThrow(
      { client, signal, onScopeResolved },
      input.project
    );
    const toolErrors = await client.getToolErrors(
      {
        projectId: project.id,
        swarmRunId: input.swarmRun,
        evalRunId: input.evalRun,
        cursor: input.cursor,
        sessionLimit: input.sessionLimit,
      },
      { signal }
    );
    // A text-only host sees the JSON cut at MODEL_TEXT_CAP from the end, so
    // the note, coverage and nextCursor go ahead of the groups to survive it.
    const { groups, ...pageFacts } = toolErrors;
    return {
      project: toSelectedProjectInfo(project),
      pageNote: toolErrorsPageNote(toolErrors),
      toolErrors: { ...pageFacts, groups },
    };
  },
};
