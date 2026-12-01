/**
 * Reconnecting a server from Import test cases leaves the page for its
 * sign-in. This record lets the suite page reopen the dialog on return. It
 * holds the suite, environment, server and file name, never the document.
 *
 * `sessionStorage` keeps it to this tab. Reads are pure so a render can call
 * them twice; the dialog clears the record once it has opened from it.
 */
export type ImportDialogResume = {
  suiteId: string;
  serverId: string;
  fileName?: string;
  environmentId?: string;
};

const STORAGE_KEY = "mcpjam-import-dialog-resume";
const MAX_AGE_MS = 15 * 60 * 1000;

type Stored = ImportDialogResume & { savedAt: number };

/**
 * Runs `use` against this tab's storage. Null when storage is unavailable or
 * refuses (privacy mode, a sandboxed frame, a full quota): reopening the
 * dialog is a convenience, so the user then reopens it by hand.
 */
function withStorage<T>(use: (storage: Storage) => T): T | null {
  try {
    return typeof window === "undefined" ? null : use(window.sessionStorage);
  } catch {
    return null;
  }
}

export function saveImportDialogResume(
  resume: ImportDialogResume,
  now = Date.now(),
): void {
  const value: Stored = { ...resume, savedAt: now };
  withStorage((storage) =>
    storage.setItem(STORAGE_KEY, JSON.stringify(value)),
  );
}

export function readImportDialogResume(
  suiteId: string,
  now = Date.now(),
): ImportDialogResume | null {
  const raw = withStorage((storage) => storage.getItem(STORAGE_KEY));
  if (!raw) return null;
  let parsed: Partial<Stored>;
  try {
    parsed = JSON.parse(raw) as Partial<Stored>;
  } catch {
    return null;
  }
  if (
    parsed.suiteId !== suiteId ||
    typeof parsed.serverId !== "string" ||
    typeof parsed.savedAt !== "number" ||
    now - parsed.savedAt > MAX_AGE_MS ||
    now < parsed.savedAt
  )
    return null;
  return {
    suiteId: parsed.suiteId,
    serverId: parsed.serverId,
    ...(typeof parsed.fileName === "string" ? { fileName: parsed.fileName } : {}),
    ...(typeof parsed.environmentId === "string"
      ? { environmentId: parsed.environmentId }
      : {}),
  };
}

export function clearImportDialogResume(): void {
  withStorage((storage) => storage.removeItem(STORAGE_KEY));
}
