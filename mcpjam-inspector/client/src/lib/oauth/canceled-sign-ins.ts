// Keep this module dependency-free: the callback inbox reads it before the app loads.

const STORAGE_KEY = "mcp-canceled-sign-ins";
const MAX_REMEMBERED = 20;

function read(): string[] {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? "[]",
    );
    return Array.isArray(parsed)
      ? parsed.filter((state): state is string => typeof state === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * Remember the `state` of a sign-in that was canceled. Its browser tab can
 * still answer, and that answer must not touch the sign-in that replaced it.
 * In localStorage because on the web the answer lands in a different page.
 */
export function markSignInCanceled(state: string): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        [state, ...read().filter((known) => known !== state)].slice(
          0,
          MAX_REMEMBERED,
        ),
      ),
    );
  } catch (error) {
    // The retry still goes ahead; only a late answer would go unrecognized.
    console.warn("Could not remember a canceled sign-in", error);
  }
}

export function isCanceledSignIn(state: string | null): boolean {
  return state !== null && read().includes(state);
}
