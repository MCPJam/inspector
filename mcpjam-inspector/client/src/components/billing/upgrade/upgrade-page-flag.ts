import { isFeatureEnabled, useFeatureFlagEnabled } from "@/lib/feature-flags";

/**
 * Kill switch for sending Upgrade buttons to /upgrade. Only an explicit `false`
 * turns it off, so a missing flag or flags still loading keep /upgrade. Off,
 * the buttons open the org's Plans page and buy through hosted Checkout, as
 * before /upgrade. A direct /upgrade link still works either way.
 */
export const UPGRADE_PAGE_FLAG = "upgrade-page-enabled";

export function isUpgradePageEnabled(): boolean {
  return isFeatureEnabled(UPGRADE_PAGE_FLAG, { send_event: false }) !== false;
}

export function useUpgradePageEnabled(): boolean {
  return useFeatureFlagEnabled(UPGRADE_PAGE_FLAG) !== false;
}
