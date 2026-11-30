/**
 * The swarm run launch methods of `PlatformApiClient`, kept out of
 * `client.ts` like the swarm run reads: the client extends this class and
 * implements `request`.
 */
import { SwarmRunReadClient } from "./swarm-run-read-client.js";
import type {
  PlatformSwarmRunLaunchBody,
  PlatformSwarmRunLaunched,
  PlatformSwarmRunPlan,
  PlatformSwarmRunPlanBody,
  PlatformSwarmRunStopped,
} from "./swarm-run-launch-types.js";

type Options = { signal?: AbortSignal; idempotencyKey?: string };
type SwarmRunScope = { projectId: string; swarmRunId: string };

const swarmRunsPath = (projectId: string, tail = "") =>
  `/projects/${encodeURIComponent(projectId)}/swarm-runs${tail}`;

const swarmRunPath = ({ projectId, swarmRunId }: SwarmRunScope, verb: string) =>
  swarmRunsPath(projectId, `/${encodeURIComponent(swarmRunId)}/${verb}`);

export abstract class SwarmRunLaunchClient extends SwarmRunReadClient {
  /**
   * Launch every goal of a swarm run, of a swarm, or of a list. Answers once
   * the first goal started. `options.idempotencyKey` goes in the
   * `Idempotency-Key` header, which wins over a key in the body.
   */
  launchSwarmRun(
    params: { projectId: string; body: PlatformSwarmRunLaunchBody },
    options?: Options
  ): Promise<PlatformSwarmRunLaunched> {
    const path = swarmRunsPath(params.projectId);
    return this.request("POST", path, { body: params.body }, options);
  }

  /** The same request planned and priced, with nothing written. */
  planSwarmRun(
    params: { projectId: string; body: PlatformSwarmRunPlanBody },
    options?: Options
  ): Promise<PlatformSwarmRunPlan> {
    const path = swarmRunsPath(params.projectId, "/plan");
    return this.request("POST", path, { body: params.body }, options);
  }

  /** Stop the launch, then every goal run of the swarm run still running. */
  stopSwarmRun(
    params: SwarmRunScope,
    options?: Options
  ): Promise<PlatformSwarmRunStopped> {
    return this.request("POST", swarmRunPath(params, "stop"), {}, options);
  }

  /** Start the goals the caller's own stopped or interrupted launch left. */
  resumeSwarmRun(
    params: SwarmRunScope,
    options?: Options
  ): Promise<PlatformSwarmRunLaunched> {
    return this.request("POST", swarmRunPath(params, "resume"), {}, options);
  }
}
