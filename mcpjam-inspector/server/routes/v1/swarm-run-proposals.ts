/**
 * The approval copy of the agent's swarm run proposals (`agent-op-registry`).
 * Each line names what a click acts on, never a count: a number beside an
 * approval button reads as a promise.
 */
import type { ProposedActionTarget } from "@mcpjam/sdk/public-api";

function selector(input: Record<string, unknown>): string | undefined {
  const value = input.swarmRun;
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function describeSwarmRunLaunch(input: Record<string, unknown>) {
  const swarmRun = selector(input);
  if (swarmRun) return `Launch swarm run ${swarmRun} again`;
  const swarm = input.swarm;
  if (typeof swarm === "string" && swarm.trim()) return `Launch swarm ${swarm}`;
  const goals = Array.isArray(input.goals) ? input.goals.length : 0;
  return `Launch ${goals} ${goals === 1 ? "goal" : "goals"} as a swarm run`;
}

export function describeSwarmRunStop(input: Record<string, unknown>) {
  return `Stop swarm run ${selector(input) ?? "(unnamed)"}`;
}

export function describeSwarmRunResume(input: Record<string, unknown>) {
  return `Start the rest of swarm run ${selector(input) ?? "(unnamed)"}`;
}

/** The swarm run a proposal is about, for a host to match it with. */
export function swarmRunTarget(
  input: Record<string, unknown>,
): ProposedActionTarget | undefined {
  const swarmRun = selector(input);
  return swarmRun ? { type: "swarm_run", selector: swarmRun } : undefined;
}
