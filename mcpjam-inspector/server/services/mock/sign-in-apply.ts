/**
 * Where a captured sign-in lands in a definition. On create, the copy becomes
 * the `auth` section, less any copied rule the definition contradicts. On
 * refresh, the live capture is compared with `copiedFrom.snapshot`: a copied
 * value nobody edited follows the real server, an edited one is kept and
 * listed, and a change to how the mock asks for sign-in carries the climb
 * warning.
 */
import { canonicalJson } from "@mcpjam/sdk/contract";
import { mockAuthSettingsKey, readMockAuth, validateMockDefinition, type MockAuth } from "@mcpjam/sdk/mocks";
import type { PlatformMockRefresh, PlatformMockSaved } from "@mcpjam/sdk/platform";
import type { SignInCapture } from "./sign-in-capture.js";
import { copiedSection, readPath, withoutPaths, writePath, type SignInSnapshot } from "./sign-in-copy.js";

type Obj = Record<string, unknown>;
type Warning = NonNullable<PlatformMockSaved["warnings"]>[number];
type Copied = Extract<SignInCapture, { asks: true }>;
export type SignInRefreshEntry = NonNullable<PlatformMockRefresh["signIn"]>;

/**
 * The copied `auth` section for a new mock's definition, and what was left
 * out. A copied tool rule the definition contradicts (a public tool that
 * answers from records, a tool it hides) is dropped; anything else that does
 * not fit leaves the mock without sign-in, and says so.
 */
export function fillCopiedAuth(
  definition: Obj,
  capture: Copied,
  listedTools: readonly string[],
): { auth?: MockAuth; warnings: Warning[] } {
  if (!capture.copied) {
    const message =
      "The real server asks for sign-in but publishes no scopes, so its sign-in was not copied. Add an auth section with the scopes it uses.";
    return { warnings: [{ code: "auth_not_copied", path: "auth", message }] };
  }
  const { serverId, capturedAt } = capture.facts;
  let copied = capture.copied;
  const warnings: Warning[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const auth = copiedSection(copied, serverId, capturedAt);
    const checked = validateMockDefinition({ ...definition, auth }, { listedTools });
    if (checked.ok) return { auth, warnings };
    const refused = checked.issues.filter((issue) => /^auth\.tools\.[^.]+$/.test(issue.path) && issue.path.slice(5) in copied.values);
    if (refused.length === 0 || refused.length < checked.issues.length) {
      const message = `The real server's sign-in was not copied, because it does not fit this definition: ${checked.issues[0]!.message} Add an auth section yourself, or change the definition.`;
      return { warnings: [{ code: "auth_not_copied", path: "auth", message }] };
    }
    for (const issue of refused) {
      warnings.push({ code: "auth_rule_not_copied", path: issue.path, message: `The copied rule ${issue.path} was left out. ${issue.message}` });
    }
    copied = withoutPaths(copied, refused.map((issue) => issue.path.slice(5)));
  }
  const message = "The real server's sign-in was not copied, because too many of its tool rules do not fit this definition. Add an auth section yourself.";
  return { warnings: [...warnings, { code: "auth_not_copied", path: "auth", message }] };
}

const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);

/** The values the last capture copied, or, for a section saved without a snapshot, the values as they are now. */
function snapshotValues(auth: MockAuth): Record<string, unknown> {
  const snapshot = auth.copiedFrom?.snapshot as Partial<SignInSnapshot> | undefined;
  if (snapshot?.values && typeof snapshot.values === "object") return snapshot.values;
  const paths = Object.keys(auth.copiedFrom?.sources ?? {});
  return Object.fromEntries(paths.map((path) => [path, readPath(auth as Obj, path)]));
}

const CLIMB_WARNING =
  "Applying this changes how the mock asks for sign-in, so a climb on this mock refuses its next rounds until its sign-in matches the baseline round's version again.";

/**
 * The refresh preview's sign-in entry, and the section applying it saves, for
 * a mock whose `auth` was copied. Undefined for a mock with no copied sign-in:
 * a refresh leaves a hand-written section alone.
 */
export function signInRefresh(
  current: MockAuth | undefined,
  live: SignInCapture | undefined,
): { entry: SignInRefreshEntry; next?: MockAuth } | undefined {
  if (!current?.copiedFrom) return undefined;
  if (!live) return { entry: { read: false, realServerAsks: true, changes: [], anonymousLists: "unchanged" } };
  const anonymousLists = !live.asks ? "unchanged" : live.anonymousListing ? "saved" : live.facts.answersWithoutToken ? "unchanged" : "cleared";
  // A server that stopped asking, or no longer publishes a scope: the section stays as saved.
  if (!live.asks || !live.copied) return { entry: { read: true, realServerAsks: live.asks, changes: [], anonymousLists } };
  const was = snapshotValues(current);
  const now = live.copied.values;
  const changes: SignInRefreshEntry["changes"] = [];
  // An edited value keeps its old copied value in the snapshot, so later
  // previews still list it against the real server's.
  const values: Record<string, unknown> = { ...now };
  let next = current as Obj;
  const sources = { ...current.copiedFrom.sources };
  for (const path of [...new Set([...Object.keys(was), ...Object.keys(now)])]) {
    if (same(was[path], now[path])) continue;
    const saved = readPath(current as Obj, path);
    const edited = !same(saved, was[path]);
    changes.push({ path, saved: saved ?? null, real: now[path] ?? null, edited });
    if (edited) {
      if (path in was) values[path] = was[path];
      else delete values[path];
      continue;
    }
    next = writePath(next, path, now[path]);
    if (path in live.copied.sources) sources[path] = live.copied.sources[path]!;
    else delete sources[path];
  }
  const snapshot: SignInSnapshot = { values, unknown: ["challenge"] };
  const { capturedAt } = live.facts;
  const copiedFrom = { ...current.copiedFrom, capturedAt, sources, notMocked: live.copied.notMocked, snapshot };
  const nextAuth = { ...(next as MockAuth), copiedFrom };
  const moves = mockAuthSettingsKey(readMockAuth({ auth: current })) !== mockAuthSettingsKey(readMockAuth({ auth: nextAuth }));
  const entry: SignInRefreshEntry = {
    read: true,
    realServerAsks: true,
    changes,
    anonymousLists,
    ...(moves && { warning: CLIMB_WARNING }),
  };
  // Only a value that follows the real server, or a new list of what is not mocked, makes a new section.
  const follows = changes.some((change) => !change.edited) || !same(current.copiedFrom.notMocked, live.copied.notMocked);
  return { entry, ...(follows && { next: nextAuth }) };
}
