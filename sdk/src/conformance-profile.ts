/**
 * The conformance PROFILE: the frozen set of check ids a score is computed
 * over, plus the identity stamp that says which set a given number came from.
 *
 * WHY A PROFILE AND NOT JUST A VERSION NUMBER.
 *
 * `MCPConformanceResult` used to record `protocolVersion` and the check
 * results, and nothing else. That makes two scores from two builds
 * incomparable BY CONSTRUCTION, for two independent reasons:
 *
 *   1. The DENOMINATOR floats with the server's advertised surface. A server
 *      that starts advertising `resources` makes more checks applicable, so
 *      `13/13` and `15/15` are both "100%" of different questions. Nothing in
 *      the result said which questions were asked.
 *   2. The check INVENTORY grows. Adding a MUST check is the correct response
 *      to reading the spec more carefully, but it silently re-grades every
 *      server that was previously green — the score moved because we learned
 *      something, not because the server changed. `protocolVersion +
 *      checkerVersion` cannot separate those two: both change for both
 *      reasons.
 *
 * A profile fixes (2) and makes (1) legible. It is a per-revision manifest of
 * the check ids that COUNT toward a score. A check outside the manifest still
 * runs, still appears in the report, and still shows a real verdict — but it
 * lands in the {@link ConformanceScore.pending} bucket and is excluded from
 * `applicable`, so it can neither move a number nor fail a build. It becomes
 * scored only when a NEW profile version says so, which is a deliberate,
 * reviewable act rather than a side effect of merging a check.
 *
 * That is what makes a run comparable to the previous one: same profile
 * version ⇒ same questions asked ⇒ the delta is the server's.
 *
 * SELF-DESCRIBING ON PURPOSE. The stamp carries `pendingCheckIds`, so a
 * serialized result partitions the same way for any reader — including a
 * stored report opened by a build that never heard of this profile version.
 * The registry below is the authority at WRITE time; the stamp is the
 * authority at READ time. A result with no stamp has no pending bucket at all,
 * which is byte-identical to the pre-profile behavior.
 *
 * Pure data reasoning — no MCP client, no transport, no Node built-ins — so it
 * is exported from the browser entry alongside the score and the catalog.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { readSdkVersion } from "./sdk-version.js";
import type { ConformanceRulingId } from "./conformance-rulings.js";
import { MCP_CHECK_IDS, type MCPCheckId } from "./mcp-conformance/types.js";
import {
  MCP_TASKS_CHECK_IDS,
  type MCPTasksCheckId,
} from "./tasks-conformance/types.js";
import {
  MCP_APPS_CHECK_IDS,
  type MCPAppsCheckId,
} from "./apps-conformance/types.js";

export const CONFORMANCE_CHECKER_VERSION = readSdkVersion();

/**
 * Profiles are per-SUITE, because the suites have independent inventories and
 * independent reasons to move. Pooling them under one id would make a tasks
 * check addition bump the protocol denominator. Every extension gets its own.
 */
export const CONFORMANCE_PROFILE_IDS = [
  "mcp-protocol",
  "mcp-tasks",
  "mcp-apps",
] as const;

export type ConformanceProfileId = (typeof CONFORMANCE_PROFILE_IDS)[number];

export interface ConformanceProfile {
  id: ConformanceProfileId;
  /**
   * Monotonic, human-readable revision. Dated rather than a bare integer so a
   * report says WHEN the requirement set was frozen without a lookup table.
   */
  version: string;
  /**
   * The frozen manifest: every check id this profile version SCORES. Order is
   * irrelevant to membership but is canonicalized for the digest.
   */
  scored: readonly string[];
  /**
   * Spec rulings this version leaves open. An answer a scored check marks with
   * one of these ({@link ProfileCheckLike.awaitingRuling}) is graded by today's
   * reading but left out of the score, like a check outside the manifest.
   * Recording a ruling removes it here in a new version.
   */
  openRulings?: readonly ConformanceRulingId[];
}

/**
 * `mcp-protocol` v2026-11-30.1 — 32 of the 36 checks shipping before the
 * conformance-gap program's new checks landed, plus eight of those checks.
 *
 * FROZEN AT EXACTLY TODAY'S POOL, deliberately. Every check the gap program
 * adds (wire-schema validation, the SEP-2243 header cases, the split caching
 * and SEP-2164 assertions) is absent from this list, so each lands `pending`
 * and no server's score moves as it merges. Promoting them is a separate,
 * reviewable profile version — which is the entire mechanism this module
 * exists to provide.
 *
 * Spelled as literals rather than `[...MCP_CHECK_IDS]`. A spread would make
 * the manifest track the inventory automatically, which is the exact drift the
 * profile exists to prevent: every future check would silently arrive scored.
 *
 * v2026-08-21.1 → v2026-11-01.1 promotes the seven gap-program checks the
 * 2026-07-28 revision states as requirements: `wire-schema-valid` (the schema
 * is "the source of truth for all protocol messages"), the three caching
 * checks (hints MUST appear on the six named operations, `ttlMs` MUST be
 * `>= 0`, `cacheScope` MUST match across pages), the missing `Mcp-Method` and
 * header-case checks, and the empty-`contents` MUST NOT for a missing
 * resource. One stays pending: `modern-tool-output-schema-conformant` states
 * a MUST but cannot run without operator tool-call fixtures, so scoring it
 * would mark nearly every run incomplete until the inspector can collect
 * them.
 *
 * v2026-11-01.1 → v2026-11-02.1 promotes `modern-tool-output-schema-conformant`
 * ("Servers MUST provide structured results that conform to this schema").
 * The inspector now collects the tool to call in step 2. A run that names none
 * is not applicable when no tool declares an `outputSchema`, and could not run
 * when one does: the MUST went unverified, as with any unnamed probe tool.
 *
 * v2026-11-02.1 → v2026-11-25.1 removes `server-accepts-multiple-post-streams`.
 * The check is gone from the suite, not demoted to pending: the one rule
 * behind it ("The client MAY remain connected to multiple SSE streams
 * simultaneously") binds the client, so it scored servers on a requirement no
 * 2025 revision states. A run under this version has one question fewer on a
 * 2025 revision, and a server that refused a concurrent POST no longer loses
 * that point.
 *
 * v2026-11-28.1 retires the session ID check into SHOULD advice.
 * v2026-11-29.1 moves subscription graceful close to SHOULD advice.
 * v2026-11-30.1 removes the localhost Origin acceptance check.
 * v2026-12-03.1 adds the logging capability declaration check.
 * v2026-12-03.2 adds the S007 declared list answered check.
 * v2026-12-04.1 adds the S041 known result types check.
 * v2026-12-04.2 adds the embedded prompt resource URI check.
 * v2026-12-04.3 adds the embedded prompt resource MIME type check.
 * v2026-12-04.4 adds the embedded prompt resource text-or-blob check.
 * v2026-12-06.1 adds the RFC 3986 resource URI scheme check.
 * v2026-12-06.2 adds the listed resource URI check.
 * v2026-12-06.3 adds the S132 input request kinds check.
 * v2026-12-06.4 adds the Audit-29 prompt image Base64 check.
 * v2026-12-06.5 adds the Audit-30 prompt image MIME type check.
 * v2026-12-06.6 adds the Audit-31 prompt audio Base64 check.
 * v2026-12-06.7 adds the Audit-32 prompt audio MIME type check.
 * v2026-12-06.8 adds the S231 error response id check.
 * v2026-12-06.9 adds the S126 missing Mcp-Param header check.
 * v2026-12-06.10 adds the S147 input required only on supported requests check.
 * v2026-12-06.11 adds the S494 stream notifications belong to the request check.
 * v2026-12-07.1 adds the S304 progress values increase check.
 * v2026-12-07.2 adds the Audit-4 metadata key prefix format check.
 * v2026-12-07.3 adds the Audit-5 metadata prefix label check.
 * v2026-12-08.1 adds the Audit-7 metadata key name check.
 * v2026-12-08.2 adds the S500 input request keys are unique check.
 * v2026-12-08.3 adds the S123 Mcp-Param header mismatch check.
 * v2026-12-08.4 adds the S120 Base64 Mcp-Param header check.
 * v2026-12-08.5 adds the S048 missing MCP-Protocol-Version header check.
 * v2026-12-09.1 adds the S128 missing Mcp-Name header error code check.
 * v2026-12-10.1 adds the S124 mismatched Mcp-Param header check.
 * v2026-12-13.1 scores every shipped check: the 17 the earlier versions left
 * pending now count too, so no protocol check runs unscored.
 * v2026-12-17.1 scores the same checks but leaves two kinds of answer unscored
 * while their spec rulings are open (see `conformance-rulings.ts`): a header
 * mismatch refused with HTTP 400 and -32022 (PVH-A1), and a log or progress
 * message tagged with the subscription before its acknowledgement (SUB-A1).
 * Each answer is still graded and shown; it no longer moves the score.
 * v2026-12-18.1 records both rulings (Marcelo, 18 Dec) and leaves none open:
 * the header mismatch check passes -32022 at HTTP 400 as well as -32020
 * (PVH-A1), and the subscription ordering check fails any message carrying
 * the subscription's ID before the acknowledgement (SUB-A1). Both answers
 * count again, now graded by the ruled reading.
 */
const MCP_PROTOCOL_PROFILE: ConformanceProfile = {
  id: "mcp-protocol",
  version: "2026-12-18.1",
  scored: [
    "server-initialize",
    "ping",
    "meta-key-prefix-format",
    "meta-key-prefix-label-edges",
    "logging-set-level",
    "logging-capability-declared",
    "completion-complete",
    "capabilities-consistent",
    "meta-key-name-edges",
    "tools-list",
    "tools-input-schemas-valid",
    "tools-x-mcp-header-declarations-valid",
    "prompts-list",
    "prompt-embedded-resource-uri-valid",
    "prompt-embedded-resource-mime-type",
    "prompt-embedded-resource-text-or-blob",
    "prompt-image-data-base64",
    "prompt-audio-data-base64",
    "prompt-image-mime-type-valid",
    "prompt-audio-mime-type-valid",
    "resources-list",
    "resource-uri-valid",
    "resource-custom-uri-scheme-rfc3986",
    "protocol-invalid-method-error",
    "error-response-echoes-request-id",
    "localhost-host-rebinding-rejected",
    "server-sse-polling-session",
    "server-sse-streams-functional",
    "notification-post-accepted",
    "get-stream-or-405",
    "session-id-visible-ascii",
    "post-response-content-type",
    "modern-client-handshake",
    "modern-server-discover",
    "modern-declared-list-answered",
    "modern-result-type-present",
    "modern-result-type-known",
    "modern-input-required-only-on-mrtr-methods",
    "modern-cacheable-result-hints",
    "modern-protocol-version-header-mismatch",
    "modern-method-header-mismatch",
    "modern-name-header-mismatch",
    "modern-param-header-mismatch",
    "modern-param-header-base64-decoded",
    "modern-param-header-missing-rejected",
    "modern-param-header-mismatch-rejected",
    "modern-missing-name-header-error-code",
    "progress-values-increase",
    "modern-unsupported-version-error",
    "modern-undeclared-capability-error",
    "modern-input-requests-known-kinds",
    "modern-input-request-keys-unique",
    "modern-removed-methods-not-found",
    "modern-resource-not-found-invalid-params",
    "modern-logs-require-log-level",
    "modern-stream-notifications-relate-to-request",
    "modern-subscription-ack-precedes-notifications",
    "modern-subscription-filter-and-tagging",
    "wire-schema-valid",
    "modern-cache-hint-coverage",
    "modern-cache-hint-values-valid",
    "modern-cache-scope-stable-across-pages",
    "modern-missing-method-header-rejected",
    "modern-missing-version-header-rejected",
    "modern-header-names-case-insensitive",
    "modern-resource-read-no-empty-contents",
    "modern-tool-output-schema-conformant",
    // v2026-12-13.1
    "completions-capability-declared",
    "late-cancellation-tolerated",
    "messages-utf8-encoded",
    "meta-key-prefix-label-chars",
    "modern-missing-client-capabilities-rejected",
    "modern-missing-envelope-status-400",
    "modern-missing-meta-rejected",
    "modern-missing-name-header-status",
    "modern-missing-protocol-version-rejected",
    "modern-no-requests-on-listen-stream",
    "modern-no-server-requests-on-stream",
    "modern-param-header-not-expected-when-absent",
    "modern-server-requests-use-mrtr",
    "notification-refusal-http-error",
    "progress-only-while-in-progress",
    "progress-token-from-active-request",
    "protocol-version-header-invalid-rejected",
  ] satisfies MCPCheckId[],
};

/**
 * `mcp-tasks` v2026-11-02.1 — every check the Tasks suite ships: the eight it
 * shipped before the gap program's scenario depth, plus the six that depth
 * added.
 *
 * v2026-08-22.1 → v2026-10-31.1 promotes `tasks-ttl-integer-shape`. The
 * extension's schema types `ttlMs` and `pollIntervalMs` as integers
 * (`@format int` in schema.ts, `"type": "integer"` in schema.json), and the
 * schema is the source of truth for every message, so a fractional value is a
 * spec violation, not a style choice.
 *
 * v2026-10-31.1 → v2026-11-01.1 promotes `tasks-update-ack-shape`, which
 * asserts nothing beyond two MUSTs the extension states outright for the
 * `tasks/update` acknowledgement (an empty result, `resultType: "complete"`).
 * It is not applicable unless the operator supplies `inputResponses` for a task
 * that asks for input, so a run that creates a task without them scores as it
 * did under v2026-10-31.1. A run that creates no task was already incomplete;
 * this check joins its siblings there as could-not-run.
 *
 * v2026-11-01.1 → v2026-11-01.2 promotes the last four pending checks, each a
 * MUST the extension states: `tasks/get` answers an unknown task id with
 * `-32602`, every status carries its required payload, `tasks/cancel` is
 * acknowledged with an empty result, and a `-32021` lists the missing
 * capabilities in `data.requiredCapabilities` (core 2026-07-28). The three
 * that need a task need one the scored lifecycle checks already need, so a run
 * that creates none was already incomplete.
 *
 * v2026-11-01.2 → v2026-11-02.1 keeps the same checks but tightens two, each
 * of which used to pass with a warning:
 *   - `tasks-undeclared-creation-refused` fails a refusal with any code other
 *     than `-32021`, or a `-32021` that does not name the tasks extension;
 *     tasks.md:63 states both as a MUST.
 *   - `tasks-undeclared-capability-names-requirements` fails a `-32021` whose
 *     `requiredCapabilities` does not name the tasks extension; the core spec
 *     requires it to list the missing capabilities (basic/index.mdx, a MUST).
 *
 * v2026-11-02.1 → v2026-11-26.1 removes `tasks-wire-resolvable` and
 * `tasks-declaration-hygiene`. The checks are gone from the suite, not demoted
 * to pending: both graded MCPJam's own client, so a server could not fail
 * them on their own logic, and every run scored them. Their rules are client
 * tests in CI. A run under this version has two questions fewer, and a
 * server with no tasks at all no longer collects two passed checks.
 *
 * v2026-11-26.1 → v2026-12-13.1 scores the eight checks it left pending, so
 * every shipped Tasks check counts and none runs unscored.
 *
 * v2026-12-13.1 → v2026-12-18.1 adds `tasks-undeclared-unknown-task-rejected`
 * as a pending check, graded by ruling CQT-185-B (a client that did not
 * declare the extension asks for a task the server does not have). The scored
 * set is unchanged, so no score moves; a later version promotes it.
 *
 * A SEPARATE profile rather than a section of `mcp-protocol`, which was the
 * open design question. Two reasons settled it:
 *
 *   - The inventories move for unrelated reasons. Adding a tasks scenario would
 *     otherwise bump the protocol denominator, so a server that never
 *     implemented the extension would see its protocol score's meaning change
 *     because we learned something about tasks. That is the exact coupling the
 *     profile exists to break.
 *   - The suites already score separately (`scoreFromTasksResult` vs
 *     `scoreFromProtocolResult`) and pool afterwards. One profile per suite
 *     matches the arithmetic that already exists rather than fighting it.
 */
const MCP_TASKS_PROFILE: ConformanceProfile = {
  id: "mcp-tasks",
  version: "2026-12-18.1",
  scored: [
    "tasks-result-type-discipline",
    "tasks-undeclared-creation-refused",
    "tasks-undeclared-capability-rejected",
    "tasks-ttl-shape",
    "tasks-inline-result",
    "tasks-mcp-name-routing",
    "tasks-ttl-integer-shape",
    "tasks-update-ack-shape",
    "tasks-invalid-task-id-rejected",
    "tasks-status-payload-shape",
    "tasks-cancel-ack-shape",
    "tasks-undeclared-capability-names-requirements",
    // v2026-12-13.1
    "tasks-created-task-readable",
    "tasks-get-status-valid",
    "tasks-input-request-key-not-reused",
    "tasks-input-request-key-one-request",
    "tasks-input-request-keys-unique",
    "tasks-input-requests-complete",
    "tasks-listen-no-progress-or-log",
    "tasks-partial-update-keeps-unanswered",
  ] satisfies MCPTasksCheckId[],
};

/**
 * `mcp-apps` v2026-12-17.1: every check the Apps suite ships, graded against
 * the Apps extension (`io.modelcontextprotocol/ui`) at its 2026-01-26
 * revision.
 *
 * Every MCP extension gets its own profile, so an Apps check added or
 * promoted never moves the protocol or Tasks denominator. A server is scored
 * on it only when it advertises Apps: otherwise the suite is not applicable
 * and contributes nothing.
 *
 * The first version scores what the suite scored before it had a profile (an
 * empty unscored list), so no Apps score moves; results now carry the full
 * stamp instead of a bare `pendingCheckIds`.
 */
const MCP_APPS_PROFILE: ConformanceProfile = {
  id: "mcp-apps",
  version: "2026-12-17.1",
  scored: [
    "ui-tool-metadata-valid",
    "ui-listed-resources-valid",
    "ui-resources-readable",
    "ui-resource-mime-type-valid",
    "ui-resource-contents-valid",
    "ui-resource-meta-valid",
    "ui-tool-result-content-present",
  ] satisfies MCPAppsCheckId[],
};

const PROFILES: Record<ConformanceProfileId, ConformanceProfile> = {
  "mcp-protocol": MCP_PROTOCOL_PROFILE,
  "mcp-tasks": MCP_TASKS_PROFILE,
  "mcp-apps": MCP_APPS_PROFILE,
};

export function conformanceProfile(
  id: ConformanceProfileId,
): ConformanceProfile {
  return PROFILES[id];
}

/**
 * SHA-256 over the canonical manifest text. Two builds that claim the same
 * `profileId`/`profileVersion` but disagree about the scored set produce
 * different digests, which is the only way a reader can catch a manifest that
 * was edited without a version bump.
 *
 * Ids are sorted so the digest states MEMBERSHIP, not authoring order — a
 * re-ordered manifest is the same requirement set and must not read as a
 * different one. Open rulings are part of the manifest: closing one changes
 * which answers count.
 */
function computeManifestDigest(profile: ConformanceProfile): string {
  const openRulings = [...(profile.openRulings ?? [])].sort();
  const canonical = JSON.stringify({
    id: profile.id,
    version: profile.version,
    scored: [...profile.scored].sort(),
    // Only when present, so a profile with no open ruling keeps its digest.
    ...(openRulings.length > 0 ? { openRulings } : {}),
  });
  return bytesToHex(sha256(utf8ToBytes(canonical)));
}

/**
 * Keyed on the profile OBJECT, not on its id. Keying by id would hand a
 * caller the registered profile's digest for a differently-populated manifest
 * that happens to share the id — which is precisely the drift this digest
 * exists to detect.
 */
const digestCache = new WeakMap<ConformanceProfile, string>();

export function conformanceProfileDigest(
  profile: ConformanceProfile,
): string {
  const cached = digestCache.get(profile);
  if (cached !== undefined) {
    return cached;
  }
  const digest = computeManifestDigest(profile);
  digestCache.set(profile, digest);
  return digest;
}

/**
 * The identity a run stamps onto its result: which questions were asked, by
 * which build, against which revisions and schemas.
 *
 * Every field is additive over the pre-profile result shape, and the whole
 * object is optional — a consumer that predates it (the CLI reporters, the
 * inspector panels, the hand-mirrored backend summary) keeps working unchanged,
 * and a stored report written before this existed still renders.
 */
export interface ConformanceProfileStamp {
  profileId: ConformanceProfileId;
  profileVersion: string;
  /** @see {@link conformanceProfileDigest} */
  manifestDigest: string;
  /** @see {@link CONFORMANCE_CHECKER_VERSION} */
  checkerVersion: string;
  /** The revision the run judged against, when it established one. */
  protocolVersion?: string;
  /**
   * Extension id → the version the run negotiated, for extensions that were in
   * play. An extension changes what a result is allowed to look like, so a
   * score computed with one negotiated is not the same measurement as one
   * without.
   */
  extensionVersions?: Record<string, string>;
  /**
   * Digest of the wire schemas the run validated against. Set by the
   * wire-schema check; absent when the run performed no schema validation.
   */
  schemaDigest?: string;
  /**
   * Check ids present in the result that this profile version does NOT score.
   * Read at scoring time so the partition is reproducible from the result
   * alone. Empty array ⇒ every reported check was scored.
   */
  pendingCheckIds: string[];
  /**
   * Check id → the open spec ruling that left its answer unscored. Every id
   * here is also in `pendingCheckIds`, so a reader that ignores this field
   * still partitions the result correctly. Absent when no answer awaited one.
   */
  awaitingRuling?: Record<string, string>;
}

/** The minimum a check must expose to be partitioned against a profile. */
export interface ProfileCheckLike {
  id: string;
  /**
   * Set by a check when the server's answer falls where an open spec ruling
   * decides the verdict. See `conformance-rulings.ts`.
   */
  awaitingRuling?: string;
}

/**
 * The open ruling that leaves this check's answer unscored under `profile`,
 * if any. A ruling the profile does not list as open leaves it scored.
 */
function openRulingOf(
  check: ProfileCheckLike,
  profile: ConformanceProfile
): string | undefined {
  const ruling = check.awaitingRuling;
  return ruling !== undefined &&
    profile.openRulings?.some((open) => open === ruling)
    ? ruling
    : undefined;
}

/**
 * Which of `checks` this profile scores, and which are pending: outside the
 * manifest, or answered where one of its open rulings decides the verdict.
 *
 * Used at WRITE time (the runner, which holds the manifest). Read-time callers
 * use {@link partitionByStamp}, which needs only the serialized result.
 */
export function partitionByProfile<T extends ProfileCheckLike>(
  checks: readonly T[],
  profile: ConformanceProfile,
): { scored: T[]; pending: T[] } {
  const manifest = new Set<string>(profile.scored);
  const scored: T[] = [];
  const pending: T[] = [];
  for (const check of checks) {
    const counts =
      manifest.has(check.id) && openRulingOf(check, profile) === undefined;
    (counts ? scored : pending).push(check);
  }
  return { scored, pending };
}

/**
 * Which of `checks` a stamped result scores, and which are pending.
 *
 * An absent stamp means the result predates profiles: everything is scored and
 * nothing is pending, which reproduces the pre-profile arithmetic exactly.
 */
export function partitionByStamp<T extends ProfileCheckLike>(
  checks: readonly T[],
  stamp: Pick<ConformanceProfileStamp, "pendingCheckIds"> | undefined,
): { scored: T[]; pending: T[] } {
  if (!stamp || stamp.pendingCheckIds.length === 0) {
    return { scored: [...checks], pending: [] };
  }
  const pendingIds = new Set(stamp.pendingCheckIds);
  const scored: T[] = [];
  const pending: T[] = [];
  for (const check of checks) {
    (pendingIds.has(check.id) ? pending : scored).push(check);
  }
  return { scored, pending };
}

/**
 * Build the stamp for a run. `checks` is whatever the run reported, so the
 * pending list names the ids that were actually present rather than every id
 * the inventory could produce.
 */
export function buildConformanceProfileStamp(input: {
  profile: ConformanceProfile;
  checks: readonly ProfileCheckLike[];
  protocolVersion?: string;
  extensionVersions?: Record<string, string>;
  schemaDigest?: string;
}): ConformanceProfileStamp {
  const { pending } = partitionByProfile(input.checks, input.profile);
  const awaitingRuling: Record<string, string> = {};
  for (const check of pending) {
    const ruling = openRulingOf(check, input.profile);
    if (ruling !== undefined) awaitingRuling[check.id] = ruling;
  }
  return {
    profileId: input.profile.id,
    profileVersion: input.profile.version,
    manifestDigest: conformanceProfileDigest(input.profile),
    checkerVersion: CONFORMANCE_CHECKER_VERSION,
    ...(input.protocolVersion !== undefined
      ? { protocolVersion: input.protocolVersion }
      : {}),
    ...(input.extensionVersions !== undefined
      ? { extensionVersions: input.extensionVersions }
      : {}),
    ...(input.schemaDigest !== undefined
      ? { schemaDigest: input.schemaDigest }
      : {}),
    // Sorted so two runs over the same server produce byte-identical stamps —
    // a diff of two JSON reports should show only what actually differed.
    pendingCheckIds: pending.map((check) => check.id).sort(),
    ...(Object.keys(awaitingRuling).length > 0 ? { awaitingRuling } : {}),
  };
}

/** The full inventory a profile is drawn from, for the drift assertions. */
const INVENTORIES: Record<ConformanceProfileId, readonly string[]> = {
  "mcp-protocol": MCP_CHECK_IDS,
  "mcp-tasks": MCP_TASKS_CHECK_IDS,
  "mcp-apps": MCP_APPS_CHECK_IDS,
};

/** Every check id the profile's inventory can produce that it does not score. */
export function unscoredCheckIds(profile: ConformanceProfile): string[] {
  const manifest = new Set<string>(profile.scored);
  return INVENTORIES[profile.id].filter((id) => !manifest.has(id));
}
