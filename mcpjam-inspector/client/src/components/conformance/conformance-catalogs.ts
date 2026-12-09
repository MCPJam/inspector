// Import from the browser-safe SDK entry — the top-level `@mcpjam/sdk` pulls
// Node-only transitive deps (MCP client SDK uses `node:stream`, etc.) which
// break the Vite browser bundle.
import {
  APPS_CHECK_CATALOG,
  CHECK_ERAS,
  checkRunsOnVersion,
  CONFORMANCE_CHECK_METADATA,
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_TASKS_CHECK_IDS,
  MCP_OAUTH_READINESS_IDS,
  MCP_READINESS_IDS,
  MCP_TASKS_READINESS_IDS,
  OAUTH_READINESS_CATALOG,
  PENDING_OAUTH_CHECK_IDS,
  PROTOCOL_CHECK_CATALOG,
  PROTOCOL_VERSION_ERAS,
  READINESS_CATALOG,
  READINESS_ERAS,
  TASKS_CHECK_CATALOG,
  TASKS_READINESS_CATALOG,
  type OAuthConformanceCheckId,
} from "@mcpjam/sdk/browser";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { TASK_ANSWERS_CHECK } from "@/shared/conformance-settings";
import type { ProtocolVersionPin } from "@/hooks/use-conformance-run";
import type { CatalogEntry } from "./ConformanceCheckRows";

/**
 * The protocol suite is era-gated: a pinned version runs only its own era's
 * checks. With a pin we filter to exactly what will run; on "auto" the era is
 * unknown until the connection negotiates, so we list everything and tag the
 * checks that are era-restricted rather than implying they all apply.
 */
export function protocolCatalog(pin: ProtocolVersionPin): CatalogEntry[] {
  const pinnedEra = pin === "auto" ? undefined : PROTOCOL_VERSION_ERAS[pin];
  return MCP_CHECK_IDS.filter(
    (id) => pin === "auto" || checkRunsOnVersion(id, pin),
  ).map((id) => {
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
export const APPS_CATALOG: CatalogEntry[] = MCP_APPS_CHECK_IDS.map((id) => ({
  id,
  ...APPS_CHECK_CATALOG[id],
}));

export const TASKS_CATALOG: CatalogEntry[] = MCP_TASKS_CHECK_IDS.map((id) => ({
  id,
  ...TASKS_CHECK_CATALOG[id],
}));

/**
 * The update acknowledgement check stays behind
 * `conformance-tasks-update-check` until its answers get a real form: today
 * they are raw JSON keyed by questions the server has not asked yet. `=== true`,
 * so a missing flag (or one PostHog has not hydrated yet) keeps it hidden.
 */
export const useTasksUpdateCheckEnabled = () =>
  useFeatureFlagEnabled("conformance-tasks-update-check") === true;

/** The Tasks checks a user can see and pick. */
export function shownTasksCatalog(updateCheck: boolean): CatalogEntry[] {
  return updateCheck
    ? TASKS_CATALOG
    : TASKS_CATALOG.filter((entry) => entry.id !== TASK_ANSWERS_CHECK);
}

// Only the conformance checks have static identities. The authorization flow
// steps themselves depend on the server's registration strategy and protocol
// version, so they are discovered during the run rather than listed here.
export const OAUTH_CATALOG = (
  Object.keys(CONFORMANCE_CHECK_METADATA) as OAuthConformanceCheckId[]
).map((id) => ({
  id,
  title: CONFORMANCE_CHECK_METADATA[id].title,
  description: CONFORMANCE_CHECK_METADATA[id].summary,
  alwaysUnscored: CONFORMANCE_CHECK_METADATA[id].alwaysUnscored,
}));

// Unscored either way: marked on the check, or on the SDK's pending list.
export const OAUTH_SCORABLE_CATALOG = OAUTH_CATALOG.filter(
  (entry) => !entry.alwaysUnscored && !PENDING_OAUTH_CHECK_IDS.has(entry.id),
);
export const OAUTH_UNSCORED_CATALOG = OAUTH_CATALOG.filter(
  (entry) => entry.alwaysUnscored || PENDING_OAUTH_CHECK_IDS.has(entry.id),
);

/** A saved run does not record its pin, so its protocol list is the "auto" one. */
export function suiteCatalog(suiteKind: string): CatalogEntry[] {
  switch (suiteKind) {
    case "protocol":
      return protocolCatalog("auto");
    case "apps":
      return APPS_CATALOG;
    case "tasks":
      return TASKS_CATALOG;
    case "oauth":
      return OAUTH_CATALOG;
    default:
      return [];
  }
}
