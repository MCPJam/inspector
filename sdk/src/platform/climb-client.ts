/**
 * The climb methods of `PlatformApiClient`, kept out of `client.ts` like the
 * mock server methods: the client extends this class and implements `request`.
 */
import { ReviewClient } from "./review-client.js";
import type {
  PlatformClimbList,
  PlatformClimbChanges,
  PlatformClimbRead,
  PlatformClimbRoundBody,
  PlatformClimbRoundSubmitted,
  PlatformClimbStarted,
  PlatformClimbTargetRequest,
} from "./climb-types.js";

type Options = { signal?: AbortSignal };

const climbs = (projectId: string, tail = "") =>
  `/projects/${encodeURIComponent(projectId)}/climbs${tail}`;

export abstract class ClimbClient extends ReviewClient {
  /** Start a climb from a finished eval run, on one of the servers that run used. */
  startClimb(
    params: {
      projectId: string;
      runId: string;
      serverId: string;
      objective?: "pass_rate" | "tokens";
      findingId?: string;
      targets?: PlatformClimbTargetRequest[];
    },
    options?: Options
  ): Promise<PlatformClimbStarted> {
    const { projectId, ...body } = params;
    return this.request("POST", climbs(projectId), { body }, options);
  }

  /** Read a climb; `mockId` names the mock whose sign-in it shows, else the latest round's. */
  getClimb(
    params: { projectId: string; climbId: string; mockId?: string },
    options?: Options
  ): Promise<PlatformClimbRead> {
    const path = climbs(
      params.projectId,
      `/${encodeURIComponent(params.climbId)}`
    );
    return this.request(
      "GET",
      path,
      params.mockId
        ? { query: { mock: params.mockId, launchVersion: "1" } }
        : {},
      options
    );
  }

  /** What the climb kept, as changes to make in the server, or with `round` what that round changed. */
  getClimbChanges(
    params: { projectId: string; climbId: string; round?: number },
    options?: Options
  ): Promise<PlatformClimbChanges> {
    const path = climbs(
      params.projectId,
      `/${encodeURIComponent(params.climbId)}/changes`
    );
    return this.request(
      "GET",
      path,
      { query: { round: params.round } },
      options
    );
  }

  listClimbs(
    params: { projectId: string },
    options?: Options
  ): Promise<PlatformClimbList> {
    return this.request("GET", climbs(params.projectId), {}, options);
  }

  stopClimb(
    params: { projectId: string; climbId: string },
    options?: Options
  ): Promise<{ stopped: true }> {
    const path = climbs(
      params.projectId,
      `/${encodeURIComponent(params.climbId)}/stop`
    );
    return this.request("POST", path, { body: {} }, options);
  }

  /** Register a round whose eval run has already been started. */
  submitClimbRound(
    params: { projectId: string; climbId: string } & PlatformClimbRoundBody,
    options?: Options
  ): Promise<PlatformClimbRoundSubmitted> {
    const { projectId, climbId, ...body } = params;
    return this.request(
      "POST",
      climbs(projectId, `/${encodeURIComponent(climbId)}/rounds`),
      { body },
      options
    );
  }
}
