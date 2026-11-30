/**
 * Session export on every agent surface: ask for one file of full
 * transcripts, then read its progress and download links.
 *
 * `get_chat_session` and `send_chat_message` shorten long content so a reply
 * stays readable. An export is where the whole of each session lives.
 */
import { z } from "zod";
import type { PlatformOperation } from "./operations.js";
import {
  PROJECT_SELECTOR_DESCRIPTION,
  resolveProjectOrThrow,
  toSelectedProjectInfo,
} from "./operation-support.js";
import { noPermalink } from "./permalinks.js";
import { operationInputError } from "./resource-selectors.js";
import type {
  PlatformSessionExport,
  PlatformSessionExportRequested,
} from "./session-export-types.js";
import type { SelectedProjectInfo } from "./show-servers.js";

/** The longest a request may wait for an export, in seconds. */
export const SESSION_EXPORT_MAX_WAIT_SECONDS = 25;

const LINES =
  "Each line of a part is one session: its messages as OpenTelemetry GenAI messages plus a toolCalls index, with every tool result whole and isError as a field of the result.";
const LINKS =
  "Part links work without credentials for about an hour; read the export again for fresh ones.";
const PRIVACY =
  "Exports served as links are private to the person who requested them and are deleted after 24 hours; a destination export's access and retention follow that bucket's own policy.";

const projectInput = z
  .string()
  .trim()
  .min(1)
  .optional()
  .describe(PROJECT_SELECTOR_DESCRIPTION);

const waitSecondsInput = z
  .number()
  .int()
  .min(0)
  .max(SESSION_EXPORT_MAX_WAIT_SECONDS)
  .optional()
  .describe(
    `Seconds to wait for the export to finish before answering, from 0 to ${SESSION_EXPORT_MAX_WAIT_SECONDS}. Default 0.`
  );

const requestSessionExportInput = z.object({
  project: projectInput,
  swarmRunId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Export every session of this finished swarm run: the `swarmRunId` on its goal runs."
    ),
  evalRunId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Export every session of this finished eval run."),
  sessionIds: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(500)
    .optional()
    .describe("Export these sessions: 1 to 500 session ids."),
  destinationId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Write the export into this export destination, the organization's own bucket, instead of serving it as links."
    ),
  waitSeconds: waitSecondsInput,
});

export type RequestSessionExportInput = z.infer<
  typeof requestSessionExportInput
>;
export type RequestSessionExportResult = {
  project: SelectedProjectInfo;
  sessionExport: PlatformSessionExportRequested;
};

export const requestSessionExportOperation: PlatformOperation<
  RequestSessionExportInput,
  RequestSessionExportResult
> = {
  name: "request_session_export",
  title: "Request an MCPJam session export",
  description:
    "Export the full, uncut transcripts of a finished swarm run, a finished eval run, or up to 500 listed sessions: name exactly one. The export builds in the background; poll get_session_export (or pass waitSeconds, up to 25) until status is ready, then download each part's url in index order. " +
    `${LINES} ${LINKS} With destinationId the parts are written into that bucket and the export lists their object keys and a manifest key instead of links. Asking again for the same selection returns your earlier export while it is current (reused: true). ${PRIVACY} ` +
    "Refused with CONFLICT (reason run_not_finished) while the run is still going, and with NOT_FOUND listing the session ids that were not found.",
  readOnly: false,
  // A file served as a link (deleted after a day) or written to the caller's own bucket, and no credits.
  risk: "none",
  permalink: noPermalink("mutation-only"),
  inputSchema: requestSessionExportInput,
  async execute(input, { client, signal, onScopeResolved }) {
    const named = [input.swarmRunId, input.evalRunId, input.sessionIds].filter(
      (value) => value !== undefined
    );
    if (named.length !== 1) {
      throw operationInputError(
        "Name exactly one of swarmRunId, evalRunId or sessionIds."
      );
    }
    const { project } = await resolveProjectOrThrow(
      { client, signal, onScopeResolved },
      input.project
    );
    const sessionExport = await client.requestSessionExport(
      {
        projectId: project.id,
        swarmRunId: input.swarmRunId,
        evalRunId: input.evalRunId,
        sessionIds: input.sessionIds,
        destinationId: input.destinationId,
        waitSeconds: input.waitSeconds,
      },
      { signal }
    );
    return { project: toSelectedProjectInfo(project), sessionExport };
  },
};

const getSessionExportInput = z.object({
  project: projectInput,
  exportId: z
    .string()
    .trim()
    .min(1)
    .describe("The exportId request_session_export returned."),
  waitSeconds: waitSecondsInput,
});

export type GetSessionExportInput = z.infer<typeof getSessionExportInput>;
export type GetSessionExportResult = {
  project: SelectedProjectInfo;
  sessionExport: PlatformSessionExport;
};

export const getSessionExportOperation: PlatformOperation<
  GetSessionExportInput,
  GetSessionExportResult
> = {
  name: "get_session_export",
  title: "Get an MCPJam session export",
  description:
    "Read a session export's status and counts. While status is running, read it again (or pass waitSeconds, up to 25). When it is ready, parts lists the JSON Lines files to download in index order, and skipped says which sessions were left out and why. " +
    `${LINES} ${LINKS} ${PRIVACY} After that this answers NOT_FOUND.`,
  readOnly: true,
  permalink: noPermalink(
    "no-addressable-resource",
    "An export has no app page: the result carries its download links, or the object keys it wrote to a destination."
  ),
  inputSchema: getSessionExportInput,
  async execute(input, { client, signal, onScopeResolved }) {
    const { project } = await resolveProjectOrThrow(
      { client, signal, onScopeResolved },
      input.project
    );
    const sessionExport = await client.getSessionExport(
      {
        projectId: project.id,
        exportId: input.exportId,
        waitSeconds: input.waitSeconds,
      },
      { signal }
    );
    return { project: toSelectedProjectInfo(project), sessionExport };
  },
};
