import { openBillingUrlInNewTab } from "@/lib/billing-portal-tab";
import { DEFAULT_HOSTED_APP_URL } from "@/lib/hosted-only";

/**
 * Full-page navigation: /upgrade renders without the app chrome, and the
 * upgrade return ticket in sessionStorage survives the reload. The desktop
 * app pays in the system browser on app.mcpjam.com, as it did before.
 */
export function openUpgradePage(href: string): void {
  if (window.isElectron) {
    void openBillingUrlInNewTab(`${DEFAULT_HOSTED_APP_URL}${href}`, null);
    return;
  }
  window.location.assign(href);
}
