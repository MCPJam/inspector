import { useMemo } from "react";
import type { ConformanceProbes } from "./use-conformance-probes";

/**
 * Saved inputs are shared. The local Tasks suite default takes precedence.
 *
 * Each Tasks check's own tool is saved with the server. A saved map wins, even
 * an empty one: `{}` means the picks were cleared. Local picks are used only
 * while the server has no map saved, which carries over picks an older build
 * kept in browser storage until a save moves them to the server. The log level
 * filtering advice's own tool works the same way: a saved one wins, even
 * "Not set" (`null`), and an older build's local one is used until then.
 */
export function mergeConformanceInputs(
  shared: ConformanceProbes,
  local: ConformanceProbes,
): ConformanceProbes {
  return {
    ...shared,
    ...(local.tasksProbe ? { tasksProbe: local.tasksProbe } : {}),
    ...(shared.tasksOverrides === undefined && local.tasksOverrides
      ? { tasksOverrides: local.tasksOverrides }
      : {}),
    ...(shared.logLevelOverride === undefined &&
    local.logLevelOverride !== undefined
      ? { logLevelOverride: local.logLevelOverride }
      : {}),
    ...(shared.eventsInput === undefined && local.eventsInput !== undefined
      ? { eventsInput: local.eventsInput }
      : {}),
  };
}

export function useConformanceInputs(
  shared: Record<string, ConformanceProbes> | undefined,
  localFor: (name: string) => ConformanceProbes,
) {
  return useMemo(() => {
    const cache = new Map<string, ConformanceProbes>();
    return (name: string) => {
      let inputs = cache.get(name);
      if (!inputs) {
        inputs =
          shared && Object.hasOwn(shared, name)
            ? mergeConformanceInputs(shared[name]!, localFor(name))
            : localFor(name);
        cache.set(name, inputs);
      }
      return inputs;
    };
  }, [shared, localFor]);
}
