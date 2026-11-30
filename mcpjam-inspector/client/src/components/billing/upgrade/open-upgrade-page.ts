/**
 * Full-page navigation: /upgrade renders without the app chrome, and the
 * upgrade return ticket in sessionStorage survives the reload.
 */
export function openUpgradePage(href: string): void {
  window.location.assign(href);
}
