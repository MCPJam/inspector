import { useMemo } from "react";
import type { ConformanceProbes } from "./use-conformance-probes";

/**
 * Saved inputs are shared. The local Tasks suite default and the log level
 * filtering advice's own tool take precedence.
 *
 * Each Tasks check's own tool is kept on this browser, and the local ones
 * win, unless `newChecks` is true (the `conformance-new-checks` flag). With
 * it they are saved with the server: local ones are used only while the
 * server has none saved, which carries over picks kept in browser storage.
 */
export function mergeConformanceInputs(
  shared: ConformanceProbes,
  local: ConformanceProbes,
  newChecks = false,
): ConformanceProbes {
  return {
    ...shared,
    ...(local.tasksProbe ? { tasksProbe: local.tasksProbe } : {}),
    ...(!(newChecks && shared.tasksOverrides) && local.tasksOverrides
      ? { tasksOverrides: local.tasksOverrides }
      : {}),
    ...(local.logLevelOverride
      ? { logLevelOverride: local.logLevelOverride }
      : {}),
  };
}

export function useConformanceInputs(
  shared: Record<string, ConformanceProbes> | undefined,
  localFor: (name: string) => ConformanceProbes,
  newChecks = false,
) {
  return useMemo(() => {
    const cache = new Map<string, ConformanceProbes>();
    return (name: string) => {
      let inputs = cache.get(name);
      if (!inputs) {
        inputs =
          shared && Object.hasOwn(shared, name)
            ? mergeConformanceInputs(shared[name]!, localFor(name), newChecks)
            : localFor(name);
        cache.set(name, inputs);
      }
      return inputs;
    };
  }, [shared, localFor, newChecks]);
}
