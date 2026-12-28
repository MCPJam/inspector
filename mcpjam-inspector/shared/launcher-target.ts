import type { LauncherServer } from "./launcher-attach.js";

/** What a saved server in this tab's project points at. */
export interface SavedServerTarget {
  url?: string;
  command?: string;
  args?: string[];
}

/** Same URL, or the same command and arguments. */
export function targetsMatch(
  saved: SavedServerTarget,
  server: LauncherServer,
): boolean {
  if (server.url !== undefined) {
    return saved.url !== undefined && sameUrl(saved.url, server.url);
  }
  return (
    saved.command === server.command &&
    JSON.stringify(saved.args ?? []) === JSON.stringify(server.args ?? [])
  );
}

function sameUrl(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    // An unparseable saved URL can only match itself verbatim.
    return a === b;
  }
}
