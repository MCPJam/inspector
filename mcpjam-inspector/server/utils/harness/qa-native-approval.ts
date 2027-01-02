import type { SwarmStreamPayload } from "../../../shared/swarm-stream-events.js";

type Timing = Extract<SwarmStreamPayload, { type: "qa_native_approval" }>;
export type ApprovalTiming = (stage: Timing["stage"]) => void;

// Jamroom disables external telemetry. Use only the run's authorized live stream.
export function jamroomApprovalTimings(emit?: (event: Timing) => void) {
  const env = process.env;
  const room = /^jr-[a-z0-9][a-z0-9-]{1,29}-[0-9a-f]{8}$/;
  // Jamroom can clone the environment or provision a service per room.
  if (
    !emit ||
    !(
      room.test(env.RAILWAY_ENVIRONMENT_NAME ?? "") ||
      room.test(env.RAILWAY_SERVICE_NAME ?? "")
    )
  )
    return;

  emit({
    type: "qa_native_approval",
    sequence: 0,
    stage: "armed",
    elapsedMs: 0,
  });
  let count = 0;
  return (): ApprovalTiming => {
    const sequence = ++count;
    const start = performance.now();
    return (stage) => {
      emit({
        type: "qa_native_approval",
        sequence,
        stage,
        elapsedMs: Math.round(performance.now() - start),
      });
    };
  };
}
