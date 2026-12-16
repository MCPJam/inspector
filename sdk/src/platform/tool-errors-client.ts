/**
 * The tool errors read of `PlatformApiClient`, kept out of `client.ts` like
 * the session export methods.
 */
import { ExportDestinationClient } from "./export-destination-client.js";
import {
  toolErrorsPath,
  type PlatformToolErrors,
} from "./tool-errors-types.js";

type RequestOptions = { signal?: AbortSignal };

/** Exactly one of these names the run. */
export type ToolErrorsRunInput = { swarmRunId?: string; evalRunId?: string };

export abstract class ToolErrorsClient extends ExportDestinationClient {
  /**
   * One page of a run's failed tool calls, grouped. A page reads up to
   * `sessionLimit` sessions (1-200, default 200) or 20 seconds; pass its
   * `nextCursor` to read on.
   */
  getToolErrors(
    params: ToolErrorsRunInput & {
      projectId: string;
      cursor?: string;
      sessionLimit?: number;
    },
    options?: RequestOptions
  ): Promise<PlatformToolErrors> {
    const { projectId, swarmRunId, evalRunId, cursor, sessionLimit } = params;
    return this.request(
      "GET",
      toolErrorsPath(projectId),
      { query: { swarmRunId, evalRunId, cursor, sessionLimit } },
      options
    );
  }
}
