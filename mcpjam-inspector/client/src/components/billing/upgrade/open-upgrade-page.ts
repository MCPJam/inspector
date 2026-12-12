import { buildOrganizationPath } from "@/lib/app-navigation";
import { openBillingUrlInNewTab } from "@/lib/billing-portal-tab";
import { MCPJAM_HOSTED_APP_ORIGIN } from "@/lib/oauth/constants";
import { toast } from "@/lib/toast";
import { isUpgradePageEnabled } from "./upgrade-page-flag";

const HOSTED_ORIGIN =
  (import.meta.env.VITE_MCPJAM_HOSTED_ORIGIN as string | undefined)?.replace(
    /\/+$/,
    "",
  ) || MCPJAM_HOSTED_APP_ORIGIN;

/**
 * Full-page navigation: /upgrade renders without the app chrome, and the
 * upgrade return ticket in sessionStorage survives the reload. The desktop
 * app pays in the system browser on the hosted app, as it did before.
 */
export function openUpgradePage(href: string): void {
  if (!isUpgradePageEnabled()) {
    window.location.assign(plansPageFor(href));
    return;
  }
  if (window.isElectron) {
    void openBillingUrlInNewTab(`${HOSTED_ORIGIN}${href}`, null);
    toast.info(
      "Finish checkout in your browser. Your new plan unlocks here automatically.",
    );
    return;
  }
  window.location.assign(href);
}

/** Where an upgrade link goes with the flag off: the org's Plans page. */
function plansPageFor(href: string): string {
  const search = new URL(href, window.location.origin).searchParams;
  const org = search.get("org");
  if (org) return buildOrganizationPath(org, "plans");
  const intent = new URLSearchParams({ plan: search.get("plan") ?? "pro" });
  const interval = search.get("interval");
  if (interval) intent.set("interval", interval);
  return `/billing?${intent.toString()}`;
}
