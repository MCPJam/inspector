import { ownInputProbeFields } from "./conformance-own-input-probes";
import type { ConformanceProbes } from "./conformance-settings";

/**
 * The protocol probes as both conformance routes accept them. The advice's
 * own log tool travels as `logLevelFilteringProbe`.
 */
export function protocolProbeFields(probes: ConformanceProbes | undefined) {
  return {
    ...(probes?.logProbe ? { logProbe: probes.logProbe } : {}),
    ...(probes?.loggingCapabilityProbe
      ? { loggingCapabilityProbe: probes.loggingCapabilityProbe }
      : {}),
    ...(probes?.streamNotificationsProbe
      ? { streamNotificationsProbe: probes.streamNotificationsProbe }
      : {}),
    ...(probes?.logLevelOverride
      ? { logLevelFilteringProbe: probes.logLevelOverride }
      : {}),
    ...(probes?.inputRequiredProbe
      ? { inputRequiredProbe: probes.inputRequiredProbe }
      : {}),
    ...ownInputProbeFields(probes),
    ...(probes?.toolCallProbe ? { toolCallProbe: probes.toolCallProbe } : {}),
    ...(probes?.absentParamHeaderProbe
      ? { absentParamHeaderProbe: probes.absentParamHeaderProbe }
      : {}),
    ...(probes?.progressProbe ? { progressProbe: probes.progressProbe } : {}),
  };
}
