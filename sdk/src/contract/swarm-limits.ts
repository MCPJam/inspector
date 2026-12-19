/**
 * Execution and target limits for swarm goals and swarm containers.
 *
 * Canonical values live in `mcpjam-backend/convex/lib/journeyConfig.ts`
 * (`MIN_SESSIONS_PER_TARGET`, `MAX_SESSIONS_PER_TARGET`, `MIN_TURNS`, `MAX_TURNS`)
 * and `mcpjam-backend/convex/lib/journeyEnvironments.ts`
 * (`MAX_ENVIRONMENTS_PER_JOURNEY`), and are pinned in `convex/lib/mirrors.json`.
 */

export const MIN_SESSIONS_PER_TARGET = 1;
export const MAX_SESSIONS_PER_TARGET = 5;
export const MIN_TURNS = 1;
export const MAX_TURNS = 20;
export const MAX_ENVIRONMENTS_PER_JOURNEY = 10;

export const MIN_SWARM_ITERATIONS = MIN_SESSIONS_PER_TARGET;
export const MAX_SWARM_ITERATIONS = MAX_SESSIONS_PER_TARGET;
export const MIN_SWARM_MAX_TURNS = MIN_TURNS;
export const MAX_SWARM_MAX_TURNS = MAX_TURNS;
export const MIN_SWARM_ENVIRONMENTS = 1;
export const MAX_SWARM_ENVIRONMENTS = MAX_ENVIRONMENTS_PER_JOURNEY;

export function swarmIterationsRangeError(
  field: "iterations" | "sessionsPerTarget" = "iterations",
): string {
  return `${field}: must be an integer between ${MIN_SWARM_ITERATIONS} and ${MAX_SWARM_ITERATIONS}`;
}

export const SWARM_MAX_TURNS_RANGE_ERROR = `maxTurns: must be an integer between ${MIN_SWARM_MAX_TURNS} and ${MAX_SWARM_MAX_TURNS}`;

export const SWARM_ENVIRONMENTS_RANGE_ERROR = `environmentIds: must contain between ${MIN_SWARM_ENVIRONMENTS} and ${MAX_SWARM_ENVIRONMENTS} environment IDs`;
