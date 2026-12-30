import { useEffect, useMemo } from "react";
import { useClientPageServices } from "@/components/client-workspace/client-page-services";
import { ExtensionLaunchHealth, trackLaunchOutcome } from "./extension-launch-health";

/** Keep launch tombstones with their owner, including a StrictMode remount. */
export function useExtensionLaunchHealth(owner: string | null) {
  const { telemetry } = useClientPageServices();
  const lifetime = useMemo(
    () => ({
      health: new ExtensionLaunchHealth(trackLaunchOutcome(telemetry)),
      mounted: 0,
    }),
    [owner, telemetry],
  );
  useEffect(() => {
    lifetime.mounted++;
    return () => {
      lifetime.mounted--;
      queueMicrotask(() => {
        if (!lifetime.mounted) lifetime.health.dispose("cancelled");
      });
    };
  }, [lifetime]);
  return lifetime.health;
}
