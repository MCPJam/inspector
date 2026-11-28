/**
 * The session export methods of `PlatformApiClient`, kept out of `client.ts`
 * like the server account and directory submission methods.
 */
import { DirectoryReviewerAttemptClient } from "./directory-reviewer-attempt-client.js";
import {
  sessionExportsPath,
  type PlatformSessionExport,
  type PlatformSessionExportRequested,
} from "./session-export-types.js";

type RequestOptions = { signal?: AbortSignal };

/** Exactly one of these names what to export. */
export type SessionExportSelectionInput = {
  swarmRunId?: string;
  evalRunId?: string;
  sessionIds?: string[];
};

export abstract class SessionExportClient extends DirectoryReviewerAttemptClient {
  /**
   * Ask for an export, or get back your earlier one of the same selection
   * (`reused`). `waitSeconds`, up to 25, waits for it to finish first.
   */
  requestSessionExport(
    params: SessionExportSelectionInput & {
      projectId: string;
      waitSeconds?: number;
      /** Write the export into this export destination instead. */
      destinationId?: string;
    },
    options?: RequestOptions
  ): Promise<PlatformSessionExportRequested> {
    // Picked, not spread: the body is strict, and a wider object's extra
    // fields would be refused.
    const { projectId, swarmRunId, evalRunId, sessionIds, waitSeconds } =
      params;
    const { destinationId } = params;
    const body = {
      swarmRunId,
      evalRunId,
      sessionIds,
      destinationId,
      waitSeconds,
    };
    return this.request(
      "POST",
      sessionExportsPath(projectId),
      { body },
      options
    );
  }

  /** Read an export. Each read of a ready export mints fresh part links. */
  getSessionExport(
    params: { projectId: string; exportId: string; waitSeconds?: number },
    options?: RequestOptions
  ): Promise<PlatformSessionExport> {
    const { projectId, exportId, waitSeconds } = params;
    return this.request(
      "GET",
      sessionExportsPath(projectId, exportId),
      { query: { waitSeconds } },
      options
    );
  }
}
