import type { SwarmStreamPayload } from "../../../shared/swarm-stream-events.js";

type Timing = Extract<SwarmStreamPayload, { type: "qa_native_approval" }>;
export type ApprovalTiming = (stage: Timing["stage"]) => void;

// Jamroom disables external telemetry. Use only the run's authorized live stream.
export function jamroomApprovalTimings(emit?: (event: Timing) => void) {
  const env = process.env;
  const room = /^jr-[a-z0-9][a-z0-9-]{1,29}-[0-9a-f]{8}$/;
  // Jamroom can clone the environment or provision a service per room.
  const roomEnvironment =
    env.RAILWAY_SERVICE_ID === "75f13196-2f07-457f-81d6-c9517cf554d1" &&
    room.test(env.RAILWAY_ENVIRONMENT_NAME ?? "");
  const roomService =
    env.RAILWAY_ENVIRONMENT_ID === "467139c3-7214-4a17-9f37-c8752fafe663" &&
    room.test(env.RAILWAY_SERVICE_NAME ?? "");
  if (
    !emit ||
    env.ENVIRONMENT !== "preview" ||
    env.VITE_MCPJAM_HOSTED_MODE !== "true" ||
    env.RAILWAY_PROJECT_ID !== "d22e50d2-c900-42bd-b10a-8bb405cfbd59" ||
    !(roomEnvironment || roomService)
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
