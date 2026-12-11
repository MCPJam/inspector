// Import from the browser-safe SDK entry — the top-level `@mcpjam/sdk` pulls
// Node-only transitive deps (MCP client SDK uses `node:stream`, etc.) which
// break the Vite browser bundle.
import {
  APPS_CHECK_CATALOG,
  CHECK_ERAS,
  checkRunsOnVersion,
  CONFORMANCE_CHECK_METADATA,
  MCP_OAUTH_READINESS_IDS,
  MCP_READINESS_IDS,
  MCP_TASKS_READINESS_IDS,
  OAUTH_READINESS_CATALOG,
  PROTOCOL_CHECK_CATALOG,
  PROTOCOL_VERSION_ERAS,
  READINESS_CATALOG,
  READINESS_ERAS,
  TASKS_CHECK_CATALOG,
  TASKS_READINESS_CATALOG,
  NEW_OAUTH_CHECK_IDS,
  visibleMcpAppsCheckIds,
  visibleMcpCheckIds,
  visibleMcpTasksCheckIds,
  withoutHiddenCheckIds,
  type OAuthConformanceCheckId,
} from "@mcpjam/sdk/browser";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { TASK_ANSWERS_CHECK } from "@/shared/conformance-settings";
import { NEW_CHECKS_FLAG } from "@/shared/conformance-new-checks";
import type { ProtocolVersionPin } from "@/hooks/use-conformance-run";
import type { CatalogEntry } from "./ConformanceCheckRows";

/**
 * Whether this user sees the checks behind `conformance-new-checks`. `=== true`,
 * so a missing flag (or one PostHog has not hydrated yet) keeps them hidden.
 * Every list below leaves those checks out unless it is given this answer.
 */
export const useNewChecksEnabled = () =>
  useFeatureFlagEnabled(NEW_CHECKS_FLAG) === true;

/**
 * The protocol suite is era-gated: a pinned version runs only its own era's
 * checks. With a pin we filter to exactly what will run; on "auto" the era is
 * unknown until the connection negotiates, so we list everything and tag the
 * checks that are era-restricted rather than implying they all apply.
 */
export function protocolCatalog(
  pin: ProtocolVersionPin,
  newChecks = false,
): CatalogEntry[] {
  const pinnedEra = pin === "auto" ? undefined : PROTOCOL_VERSION_ERAS[pin];
  return visibleMcpCheckIds(newChecks)
    .filter((id) => pin === "auto" || checkRunsOnVersion(id, pin))
    .map((id) => {
      const eras = CHECK_ERAS[id] as readonly string[];
      return {
        id,
        ...PROTOCOL_CHECK_CATALOG[id],
        note:
          pinnedEra === undefined && eras.length === 1
            ? `${eras[0]} only`
            : undefined,
      };
    });
}

/** The protocol suite's advice, narrowed by a pin like its checks. */
export function protocolAdviceCatalog(pin: ProtocolVersionPin): CatalogEntry[] {
  const pinnedEra = pin === "auto" ? undefined : PROTOCOL_VERSION_ERAS[pin];
  return MCP_READINESS_IDS.filter((id) => {
    const eras = READINESS_ERAS[id] as readonly string[];
    return pinnedEra === undefined || eras.includes(pinnedEra);
  }).map((id) => {
    const eras = READINESS_ERAS[id] as readonly string[];
    return {
      id,
      ...READINESS_CATALOG[id],
      note:
        pinnedEra === undefined && eras.length === 1
          ? `${eras[0]} only`
          : undefined,
    };
  });
}

export const TASKS_ADVICE_CATALOG: CatalogEntry[] = MCP_TASKS_READINESS_IDS.map(
  (id) => ({ id, ...TASKS_READINESS_CATALOG[id] }),
);

export const OAUTH_ADVICE_CATALOG: CatalogEntry[] = MCP_OAUTH_READINESS_IDS.map(
  (id) => ({ id, ...OAUTH_READINESS_CATALOG[id] }),
);

// Catalog rows carry no spec link: `CatalogRow` builds it from the id and the
// revision of the list it sits in (`ConformanceSourceVersion`), so a saved
// run's rows and a pinned pre-run list link the pages they are graded against.
export function appsCatalog(newChecks = false): CatalogEntry[] {
  return visibleMcpAppsCheckIds(newChecks).map((id) => ({
    id,
    ...APPS_CHECK_CATALOG[id],
  }));
}

/** Every Tasks check this user may see, the update check included. */
export function tasksCatalog(newChecks = false): CatalogEntry[] {
  return visibleMcpTasksCheckIds(newChecks).map((id) => ({
    id,
    ...TASKS_CHECK_CATALOG[id],
  }));
}

/**
 * The update acknowledgement check stays behind
 * `conformance-tasks-update-check` until its answers get a real form: today
 * they are raw JSON keyed by questions the server has not asked yet. `=== true`,
 * so a missing flag (or one PostHog has not hydrated yet) keeps it hidden.
 */
export const useTasksUpdateCheckEnabled = () =>
  useFeatureFlagEnabled("conformance-tasks-update-check") === true;

/** The Tasks checks a user can see and pick. */
export function shownTasksCatalog(
  updateCheck: boolean,
  newChecks = false,
): CatalogEntry[] {
  const catalog = tasksCatalog(newChecks);
  return updateCheck
    ? catalog
    : catalog.filter((entry) => entry.id !== TASK_ANSWERS_CHECK);
}

// Only the conformance checks have static identities. The authorization flow
// steps themselves depend on the server's registration strategy and protocol
// version, so they are discovered during the run rather than listed here.
// The record holds the checks behind `conformance-new-checks` too (its key
// type forces that), so the list comes from the SDK's helper, not its keys.
export function oauthCatalog(newChecks = false) {
  return withoutHiddenCheckIds(
    Object.keys(CONFORMANCE_CHECK_METADATA) as OAuthConformanceCheckId[],
    NEW_OAUTH_CHECK_IDS,
    newChecks,
  ).map((id) => ({
    id,
    title: CONFORMANCE_CHECK_METADATA[id].title,
    description: CONFORMANCE_CHECK_METADATA[id].summary,
    alwaysUnscored: CONFORMANCE_CHECK_METADATA[id].alwaysUnscored,
  }));
}

/** The OAuth checks a user can count toward the score. None is behind the flag. */
export const OAUTH_SCORABLE_CATALOG = oauthCatalog().filter(
  (entry) => !entry.alwaysUnscored,
);

/** The OAuth checks that run with the flow and never count. */
export function oauthUnscoredCatalog(newChecks = false) {
  return oauthCatalog(newChecks).filter((entry) => entry.alwaysUnscored);
}

/** A saved run does not record its pin, so its protocol list is the "auto" one. */
export function suiteCatalog(
  suiteKind: string,
  newChecks = false,
): CatalogEntry[] {
  switch (suiteKind) {
    case "protocol":
      return protocolCatalog("auto", newChecks);
    case "apps":
      return appsCatalog(newChecks);
    case "tasks":
      return tasksCatalog(newChecks);
    case "oauth":
      return oauthCatalog(newChecks);
    default:
      return [];
  }
}
