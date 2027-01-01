/**
 * The `platform` a local Inspector reports to PostHog, matching the client's
 * `detectPlatform` (`client/src/lib/PosthogUtils.ts`), so a server-side flag
 * check and `GET /api/web/flags` answer the same. The desktop app reports its
 * OS; every other local Inspector reports npm.
 */
export type LocalPlatform = "mac" | "win" | "electron" | "npm";

export function localPlatform(
  versions: NodeJS.ProcessVersions = process.versions,
  os: NodeJS.Platform = process.platform,
): LocalPlatform {
  if (!versions.electron) return "npm";
  if (os === "darwin") return "mac";
  if (os === "win32") return "win";
  return "electron";
}
