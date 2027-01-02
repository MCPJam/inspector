export type TelemetryRecording = "full" | "masked" | "off";
export type TelemetryIdentity = "full" | "id_only";
export type TelemetryContent = "full" | "strict";

export interface TelemetryPolicy {
  recording: TelemetryRecording;
  identity: TelemetryIdentity;
  content: TelemetryContent;
  /** A network restriction is independent of replay and identity permissions. */
  suppressClientLocation?: true;
}

export const CONSERVATIVE_TELEMETRY_POLICY: Readonly<TelemetryPolicy> =
  Object.freeze({ recording: "off", identity: "id_only", content: "strict" });

export const FULL_TELEMETRY_POLICY: Readonly<TelemetryPolicy> = Object.freeze({
  recording: "full",
  identity: "full",
  content: "full",
});

export function isTelemetryPolicy(value: unknown): value is TelemetryPolicy {
  if (typeof value !== "object" || value === null) return false;
  const { recording, identity, content, suppressClientLocation } =
    value as Record<string, unknown>;
  return (
    (suppressClientLocation === undefined || suppressClientLocation === true) &&
    (recording === "full" || recording === "masked" || recording === "off") &&
    (identity === "full" || identity === "id_only") &&
    (content === "full" || content === "strict")
  );
}

const RECORDING_RANK: Record<TelemetryRecording, number> = {
  full: 0,
  masked: 1,
  off: 2,
};

/**
 * The stricter value of each field. A missing or malformed policy counts as
 * the conservative one, so an unknown never relaxes the result — and never
 * relaxes an `off` among the others either.
 */
export function mostRestrictivePolicy(
  ...policies: ReadonlyArray<TelemetryPolicy | null | undefined>
): TelemetryPolicy {
  let recording: TelemetryRecording = "full";
  let identity: TelemetryIdentity = "full";
  let content: TelemetryContent = "full";
  if (policies.length === 0) return { ...CONSERVATIVE_TELEMETRY_POLICY };
  for (const policy of policies) {
    if (!isTelemetryPolicy(policy)) {
      return mostRestrictivePolicy(
        CONSERVATIVE_TELEMETRY_POLICY,
        ...policies.filter(isTelemetryPolicy),
      );
    }
    if (RECORDING_RANK[policy.recording] > RECORDING_RANK[recording]) {
      recording = policy.recording;
    }
    if (policy.identity === "id_only") identity = "id_only";
    if (policy.content === "strict") content = "strict";
  }
  const result: TelemetryPolicy = { recording, identity, content };
  if (policies.some((policy) => policy?.suppressClientLocation)) {
    result.suppressClientLocation = true;
  }
  return result;
}
