import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import {
  WEB_CLIENTS_DESKTOP_FEATURE_FLAG,
  WEB_CLIENTS_FEATURE_FLAG,
} from "@/shared/web-clients";

/**
 * The one rollout gate for Claude web and ChatGPT web: the clients, their
 * accounts, the pane and the suite choices. The backend refuses the runtimes
 * and account writes on the same key, so hiding and refusing are one lever.
 *
 * Tri-state for route guards that must wait for PostHog: `undefined` while
 * flags load, which reads as off. The desktop app also needs
 * `web-clients-desktop`.
 */
export function useWebClientsEnabledState(): boolean | undefined {
  const enabled = useFeatureFlagEnabled(WEB_CLIENTS_FEATURE_FLAG);
  const desktop = useFeatureFlagEnabled(WEB_CLIENTS_DESKTOP_FEATURE_FLAG);
  if (!window.isElectron || enabled !== true) return enabled;
  return desktop;
}

export function useWebClientsEnabled(): boolean {
  return useWebClientsEnabledState() === true;
}
