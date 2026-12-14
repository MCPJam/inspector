import { ownInputProbeFields } from "./conformance-own-input-probes";
import type { ConformanceProbes } from "./conformance-settings";

/**
 * The protocol probes as both conformance routes accept them. The advice's
 * own log tool travels as `logLevelFilteringProbe`. A check's own tool set to
 * "Not set" travels as `null`, so the check does not fall back to the shared
 * one.
 */
export function protocolProbeFields(probes: ConformanceProbes | undefined) {
  const { logLevelOverride, ...own } = ownInputProbeFields(probes);
  return {
    ...(probes?.logProbe ? { logProbe: probes.logProbe } : {}),
    ...(logLevelOverride !== undefined
      ? { logLevelFilteringProbe: logLevelOverride }
      : {}),
    ...(probes?.inputRequiredProbe
      ? { inputRequiredProbe: probes.inputRequiredProbe }
      : {}),
    ...own,
    ...(probes?.toolCallProbe ? { toolCallProbe: probes.toolCallProbe } : {}),
    ...(probes?.absentParamHeaderProbe
      ? { absentParamHeaderProbe: probes.absentParamHeaderProbe }
      : {}),
    ...(probes?.progressProbe ? { progressProbe: probes.progressProbe } : {}),
  };
}
