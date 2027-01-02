import type { PinnedToolCall } from "@/shared/steps";
import type { SuiteRunRecorder } from "./recorder";

// Only a writer-confirmed source pin can follow the reviewed arm to its target.
export function resolvePairedPin(
  recorder: Pick<
    SuiteRunRecorder,
    "experiment" | "armExecution" | "climbServerInstructionLabel"
  >,
  pinned: PinnedToolCall,
): string | undefined {
  const origin = recorder.experiment;
  if (
    !origin?.pair ||
    !origin.serverId ||
    !recorder.armExecution?.ownsExecution
  )
    return undefined;
  const active =
    origin.kind === "baseline" ? origin.pair.control : origin.pair.candidate;
  if (
    active.serverId !== origin.mockServerId ||
    origin.mockVersion !== (active.kind === "mock" ? active.mockVersion : 0)
  )
    return undefined;

  if (pinned.serverId !== undefined)
    return pinned.serverId === origin.serverId ? active.serverId : undefined;
  const label = recorder.climbServerInstructionLabel;
  return pinned.serverName === origin.serverId ||
    (label?.serverId === active.serverId &&
      pinned.serverName.trim().toLowerCase() === label.label.trim().toLowerCase())
    ? active.serverId
    : undefined;
}
