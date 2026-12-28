/**
 * The swarm run regrade method of `PlatformApiClient`, kept out of
 * `client.ts` like the swarm run launch methods.
 */
import { SwarmRunLaunchClient } from "./swarm-run-launch-client.js";
import type {
  PlatformSwarmRunJudgeBody,
  PlatformSwarmRunJudgeRequested,
} from "./swarm-run-judge-types.js";

export abstract class SwarmRunJudgeClient extends SwarmRunLaunchClient {
  /**
   * Grade a swarm run's sessions without a verdict again, or only the named
   * ones, optionally on another judge. Answers once the grades are queued.
   */
  requestSwarmRunJudge(
    params: {
      projectId: string;
      swarmRunId: string;
      body?: PlatformSwarmRunJudgeBody;
    },
    options?: { signal?: AbortSignal }
  ): Promise<PlatformSwarmRunJudgeRequested> {
    const path = `/projects/${encodeURIComponent(
      params.projectId
    )}/swarm-runs/${encodeURIComponent(params.swarmRunId)}/judge`;
    return this.request("POST", path, { body: params.body ?? {} }, options);
  }
}
