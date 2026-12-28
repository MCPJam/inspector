/**
 * `eval run --file` — after auth, validate a repo suite file, snapshot it as
 * a file-owned suite, sync its cases, and launch a run.
 *
 * Auth happens first on purpose: an invalid file on this command exits 2
 * (1 is reserved for a real verdict), and the caller must have been a
 * credentialed request when that verdict is reached. `eval validate` stays
 * offline and still exits 1 for a contract-invalid file.
 */

import {
  declaredCodeGrading,
  staleCodeGrading,
} from "./eval-run-file-code-grading.js";
import { createHash, randomUUID } from "node:crypto";
import {
  creditRecoveryOfRefusal,
  declareEvalSuiteFileValidity,
  formatSuiteFileFindings,
  incompleteCasesOfIterations,
  isCreditBlock,
  loadEvalSuiteFile,
  parseResumeSelection,
  type ResolvedEvalSuiteFileCase,
  type SuiteFileLoadFailure,
} from "@mcpjam/sdk";
import {
  MAX_BATCH_CREATE_CASES,
  MAX_IMPORT_NOTE_CHARS,
} from "@mcpjam/sdk/contract";
import {
  isPlatformApiError,
  projectResolutionError,
  resolveProject,
  runEvalSuiteOperation,
  setEvalSuiteEnvironmentsOperation,
  updateEvalSuiteOperation,
  type PlatformApiClient,
  type PlatformEvalCase,
  type PlatformEvalRun,
  type PlatformEvalRunDisclosure,
  type RunEvalSuiteInput,
  type RunEvalSuiteResult,
} from "@mcpjam/sdk/platform";
import {
  findingsByCaseId,
  validateImportToolReferences,
  type ImportToolFinding,
} from "./eval-import-live-validation.js";
import { refuseTargetProblems } from "./eval-import-targets.js";
import { fetchAllIterations } from "./eval-iterations.js";
import {
  CASE_WIRE_KEYS,
  caseFromWire,
  negotiateEvalVocabulary,
  suiteDetailFromWire,
  type EvalVocabulary,
} from "./eval-vocabulary.js";
import { CliError, cliError, normalizeCliError, usageError } from "./output.js";
import { toCliError } from "./platform-client.js";

/** Hosted runs refuse more than this many iterations — named, not clamped. */
export const HOSTED_ITERATIONS_CAP = 10;

/** Invalid file on `eval run --file`. Distinct from validate's exit 1. */
export const SUITE_FILE_RUN_INVALID_EXIT_CODE = 2;

/**
 * A sync step the platform turned away for the caller's request rate. The
 * suite file is fine and a retry in a moment works, so a sync that failed
 * only this way must not exit as an invalid file.
 */
function isRateLimited(error: unknown): boolean {
  return (
    isPlatformApiError(error) &&
    (error.code === "RATE_LIMITED" || error.status === 429)
  );
}

/**
 * The error for a sync that failed: an invalid file (exit 2) unless every
 * failure was a rate limit, which exits 1 so `--wait` reads it as the setup
 * failure it is (4) rather than a file to fix.
 */
function caseSyncError(
  message: string,
  failed: Array<{ rateLimited?: boolean }>,
  details: Record<string, unknown>
): CliError {
  if (failed.length > 0 && failed.every((entry) => entry.rateLimited)) {
    return cliError(
      "CASE_SYNC_FAILED",
      `${message} The platform rate-limited the sync, so the file is fine: retry in a moment.`,
      1,
      { ...details, retryable: true }
    );
  }
  return cliError(
    "CASE_SYNC_FAILED",
    message,
    SUITE_FILE_RUN_INVALID_EXIT_CODE,
    details
  );
}

export function sha256HexOfBuffer(buffer: Uint8Array): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * True when the text is a versioned suite file — JSON with `schemaVersion`,
 * or YAML whose first non-empty line (or any line) declares `schemaVersion:`.
 */
export function looksLikeVersionedSuiteFile(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      "schemaVersion" in parsed
    ) {
      return true;
    }
  } catch {
    // YAML, or not JSON. Fall through to the text sniff.
  }
  return /^\s*schemaVersion\s*:/m.test(text);
}

/**
 * True when the text is JSON that looks like `eval create --file` API JSON
 * (a `tests` or `cases` array, no `schemaVersion`, no `suite` object).
 */
export function looksLikeCreateEvalApiJson(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    const rec = parsed as Record<string, unknown>;
    if (rec.schemaVersion !== undefined) return false;
    if (rec.suite !== undefined && typeof rec.suite === "object") return false;
    return Array.isArray(rec.tests) || Array.isArray(rec.cases);
  } catch {
    return false;
  }
}

function fileCaseModels(testCase: ResolvedEvalSuiteFileCase) {
  return [
    {
      model: testCase.model,
      ...(testCase.provider ? { provider: testCase.provider } : {}),
    },
  ];
}

/**
 * The three case fields whose wire KEY depends on the vocabulary, spelled for
 * the one the command negotiated.
 *
 * Both count keys carry the file's ONE configured count: the exact count is
 * what the file authored, and the floor is what the legacy resolver would
 * have floored to anyway (the contract's own rule for a create that names no
 * floor). The rules key is the file's assertion list as a `replace` override;
 * `create` omits it when the list is empty (nothing to override), `update`
 * sends an explicit `null` because a PATCH reads omission as "leave the
 * stored value" and a file whose author deleted the list must clear it.
 *
 * One builder for both vocabularies, keyed by {@link CASE_WIRE_KEYS}: the
 * vocabulary-1 body is byte-for-byte what it was, and the vocabulary-2 body
 * is the same three facts under the canonical names.
 */
function caseCountAndRules(
  vocabulary: EvalVocabulary,
  testCase: ResolvedEvalSuiteFileCase,
  mode: "create" | "update"
): Record<string, unknown> {
  const keys = CASE_WIRE_KEYS[vocabulary];
  const rules =
    testCase.assertions.length > 0
      ? { mode: "replace", list: testCase.assertions }
      : null;
  return {
    [keys.floor]: testCase.iterations,
    [keys.exact]: testCase.iterations,
    ...(rules !== null || mode === "update" ? { [keys.rules]: rules } : {}),
  };
}

export function fileCaseToCreateBody(
  testCase: ResolvedEvalSuiteFileCase,
  vocabulary: EvalVocabulary = 1
): Record<string, unknown> {
  return {
    ...(testCase.judge === undefined ? {} : { judge: testCase.judge }),
    id: testCase.id,
    title: testCase.title,
    ...(testCase.intent !== undefined ? { intent: testCase.intent } : {}),
    ...(testCase.scenario !== undefined ? { scenario: testCase.scenario } : {}),
    ...(testCase.kind !== undefined ? { kind: testCase.kind } : {}),
    steps: testCase.steps,
    ...(testCase.suppressedSuiteStandardCheckIds !== undefined
      ? {
          suppressedSuiteStandardCheckIds:
            testCase.suppressedSuiteStandardCheckIds,
        }
      : {}),
    ...caseCountAndRules(vocabulary, testCase, "create"),
    passThreshold: testCase.passThreshold,
    ...(testCase.expectedOutput !== undefined
      ? { expectedOutput: testCase.expectedOutput }
      : {}),
    ...(testCase.isNegativeTest ? { isNegative: true } : {}),
    models: fileCaseModels(testCase),
    // The converter's CLAIM, carried through to the hosted row.
    //
    // Omitted for a native case rather than sent as an empty block: "authored
    // here" and "imported, claim unknown" are different facts, and once a case
    // is persisted nothing downstream can tell them apart again.
    ...(testCase.import ? { import: testCase.import } : {}),
    // The replies the run gives a server's question; omitted when none.
    ...(testCase.inputAnswers?.length
      ? { inputAnswers: testCase.inputAnswers }
      : {}),
    // The approval rules, sent whenever the file has them: an empty list is
    // a policy too, one that denies every call that needs approval.
    ...(testCase.toolApprovals !== undefined
      ? { toolApprovals: testCase.toolApprovals }
      : {}),
  };
}

/**
 * Replacement-style PATCH body. Create omits false/empty fields; PATCH
 * treats omit as "leave the stored value", so a later file that drops
 * `isNegativeTest` or assertions must send an explicit clear.
 */
export function fileCaseToUpdateBody(
  testCase: ResolvedEvalSuiteFileCase,
  previousSuppression?: readonly string[],
  vocabulary: EvalVocabulary = 1,
  previousInputAnswers?: readonly unknown[],
  previousToolApprovals?: readonly unknown[]
): Record<string, unknown> {
  return {
    judge: testCase.judge ?? null,
    title: testCase.title,
    // A file re-sync is authoritative: unlike an ordinary PATCH, a missing
    // label must clear the old one rather than preserve stale attribution.
    intent: testCase.intent ?? null,
    kind: testCase.kind ?? null,
    steps: testCase.steps,
    ...(testCase.suppressedSuiteStandardCheckIds !== undefined ||
    previousSuppression?.length
      ? {
          suppressedSuiteStandardCheckIds:
            testCase.suppressedSuiteStandardCheckIds ?? [],
        }
      : {}),
    ...caseCountAndRules(vocabulary, testCase, "update"),
    passThreshold: testCase.passThreshold,
    expectedOutput: testCase.expectedOutput ?? "",
    isNegative: testCase.isNegativeTest,
    models: fileCaseModels(testCase),
    // Explicit `null` when the file dropped the block, for the same reason
    // every other field above is restated: PATCH reads omission as "leave the
    // stored value", so a re-sync of a file whose author deleted the import
    // block would otherwise leave a stale claim describing a conversion that
    // is no longer being asserted.
    import: testCase.import ?? null,
    // A file that dropped its replies must clear them, but `null` is sent
    // only when the hosted case has some: an Inspector that predates the field
    // refuses an unknown key, and that would fail every sync of every file.
    ...(testCase.inputAnswers?.length
      ? { inputAnswers: testCase.inputAnswers }
      : previousInputAnswers?.length
        ? { inputAnswers: null }
        : {}),
    // The same for approval rules: a file that dropped them clears the
    // hosted case's, or a deny rule would outlive the file that removed it.
    ...(testCase.toolApprovals !== undefined
      ? { toolApprovals: testCase.toolApprovals }
      : previousToolApprovals !== undefined
        ? { toolApprovals: null }
        : {}),
    // A file sync clears a removed scenario; ordinary PATCH callers can omit
    // the field to preserve the existing value.
    scenario: testCase.scenario ?? null,
  };
}

function refuseEmptyEnabledSet(loaded: {
  resolved: { enabledCases: ResolvedEvalSuiteFileCase[] };
}): void {
  if (loaded.resolved.enabledCases.length === 0) {
    throw cliError(
      "NO_ENABLED_CASES",
      "This suite file has no enabled cases. Hosted launch without a case filter runs every persisted case, including rows the file marked disabled. Enable at least one case — the file is refused rather than executed unscoped.",
      SUITE_FILE_RUN_INVALID_EXIT_CODE
    );
  }
}

export function refuseUnsupportedHostedSemantics(loaded: {
  authored: {
    defaults: {
      toolPolicy?: unknown;
      validity?: {
        minEligibleTrials?: number;
        minCompletionRate?: number;
        maxEvaluatorErrorRate?: number;
      };
    };
  };
}): void {
  if (loaded.authored.defaults.toolPolicy !== undefined) {
    throw cliError(
      "TOOL_POLICY_UNSUPPORTED",
      "defaults.toolPolicy is not representable on a hosted run. The platform would execute the unrestricted tool set while stamping this file's hash. Remove toolPolicy, or run the suite locally with `mcpjam test <file>`, which enforces it.",
      SUITE_FILE_RUN_INVALID_EXIT_CODE
    );
  }
}

export function refuseRepetitions(loaded: {
  resolved: {
    defaults: { iterations: number };
    cases: ResolvedEvalSuiteFileCase[];
  };
}): void {
  const suiteReps = loaded.resolved.defaults.iterations;
  if (suiteReps > HOSTED_ITERATIONS_CAP) {
    throw cliError(
      "REPETITIONS_CAP",
      `Hosted runs accept at most ${HOSTED_ITERATIONS_CAP} iterations; the file's configured iterations (${suiteReps}) exceed that cap. Reduce them to ${HOSTED_ITERATIONS_CAP} or fewer — the value is not clamped.`,
      SUITE_FILE_RUN_INVALID_EXIT_CODE
    );
  }
  // Every declared case is persisted, including disabled ones, so the cap
  // applies to parked rows too — otherwise a later enable would host 11+
  // iterations the file already named.
  for (const testCase of loaded.resolved.cases) {
    if (testCase.iterations > HOSTED_ITERATIONS_CAP) {
      throw cliError(
        "REPETITIONS_CAP",
        `Hosted runs accept at most ${HOSTED_ITERATIONS_CAP} iterations; case "${testCase.id}" configures ${testCase.iterations} iterations. Reduce them to ${HOSTED_ITERATIONS_CAP} or fewer — the value is not clamped.`,
        SUITE_FILE_RUN_INVALID_EXIT_CODE
      );
    }
  }
}

export function suiteFileLoadError(label: string, loaded: SuiteFileLoadFailure) {
  const summary =
    loaded.findings.length === 1
      ? `${label}: invalid (1 finding)`
      : `${label}: invalid (${loaded.findings.length} findings)`;
  return cliError(
    "SUITE_FILE_INVALID",
    `${summary}\n${formatSuiteFileFindings(loaded.findings)}`,
    SUITE_FILE_RUN_INVALID_EXIT_CODE,
    {
      valid: false,
      file: label,
      stage: loaded.stage,
      findings: [...loaded.findings],
    }
  );
}

/**
 * The authored ids the launch will actually EXECUTE.
 *
 * Selection, not declaration: a disabled case is never selected, and with
 * `--case` in play neither is an enabled case nobody named. This set is what
 * separates "refuse the launch" from "write the corrected claim and move on",
 * so a case it calls selected but the launcher leaves out would refuse a run
 * that was never going to touch it.
 *
 * IT CANNOT ALWAYS TELL. {@link selectEnabledRunCases} resolves a `--case`
 * selector against the authored id, the HOSTED ROW ID, and the title — and the
 * row ids do not exist yet at this point in the launch, which is the whole
 * reason this check runs before any write. So a selector matching no authored
 * id or title is not "selects nothing": it is a row id naming one enabled case
 * whose identity is not knowable here.
 *
 * That case fails CLOSED. Treating it as "nothing selected" would sail past the
 * refusal, sync the suite, and bill a run whose deterministic call is already
 * known not to resolve — exactly the outcome the pre-write refusal exists to
 * prevent — so an unresolvable selector widens the set to every enabled case
 * instead. `indeterminate` reports that widening, because it is a weaker claim
 * than an exact selection and one caller must read it as such.
 */
export function selectedAuthoredCaseIds(
  cases: readonly ResolvedEvalSuiteFileCase[],
  selectors: readonly string[] | undefined
): { ids: Set<string>; indeterminate: boolean } {
  const enabled = cases.filter((testCase) => !testCase.disabled);
  const everyEnabled = () => new Set(enabled.map((testCase) => testCase.id));
  if (!selectors?.length) {
    return { ids: everyEnabled(), indeterminate: false };
  }
  // ID BEFORE TITLE, across the whole set — the precedence
  // {@link selectEnabledRunCases} uses. A per-case `id === s || title === s`
  // scan takes whichever case comes FIRST IN THE FILE instead, so a selector
  // matching an early case's title and a late case's id would resolve to a
  // different case here than at launch: this stage would leave the case the run
  // actually executes untouched, and refuse (or spare) one it never runs.
  const byId = new Map(enabled.map((testCase) => [testCase.id, testCase]));
  // Only case IDS are unique in the suite contract, so two enabled cases may
  // share a title. A `Map` would silently keep the last of them IN AUTHORED
  // ORDER, but the launcher resolves the same title against rows the sync
  // reordered — `[...toUpdate, ...created]`, so every already-hosted case
  // precedes every new one. Authored order and launch order therefore pick
  // DIFFERENT cases whenever a shared title spans a create and an update, and
  // this stage would vouch for one while the run executed the other.
  const byTitle = new Map<string, ResolvedEvalSuiteFileCase>();
  const ambiguousTitles = new Set<string>();
  for (const testCase of enabled) {
    if (byTitle.has(testCase.title)) ambiguousTitles.add(testCase.title);
    else byTitle.set(testCase.title, testCase);
  }
  const chosen = new Set<string>();
  for (const selector of selectors) {
    // ID first, so a string that is one case's id and another's shared title
    // still resolves by id — the precedence the launcher uses.
    const byIdHit = byId.get(selector);
    if (byIdHit) {
      chosen.add(byIdHit.id);
      continue;
    }
    // An ambiguous title cannot name one case HERE, and guessing which one the
    // launcher will pick is exactly the fail-open reading: guess wrong and the
    // case that actually executes is never checked. Widen instead.
    if (ambiguousTitles.has(selector)) {
      return { ids: everyEnabled(), indeterminate: true };
    }
    // A selector that resolves to no authored case is either a hosted row id
    // (which the launcher accepts and this stage cannot map) or a typo the
    // launcher will reject later by name. Neither is "selects nothing", and
    // guessing that it is would be the fail-open reading.
    const hit = byTitle.get(selector);
    if (!hit) return { ids: everyEnabled(), indeterminate: true };
    chosen.add(hit.id);
  }
  return { ids: chosen, indeterminate: false };
}

/**
 * Apply a completed live reference check to the cases the run is about to
 * write, and refuse before any write when a case that WILL EXECUTE cannot.
 *
 * Three outcomes, and the difference between them is the whole point:
 *
 *   - **Selected and unresolved → refuse.** Before the suite write, before the
 *     case writes, before the launch. Half a synced suite plus a run that was
 *     going to fail anyway is worse than a clean refusal, and the caller has
 *     paid for nothing.
 *   - **Imported, not selected, reference CONFIRMED missing → rewrite and
 *     persist.** The claim becomes `unresolved` with a note saying what did not
 *     resolve. The case is still written — a disabled row keeps its hosted
 *     history — and the hosted record now says what MCPJam actually found,
 *     rather than still asserting the converter's original claim about a tool
 *     that is not there.
 *   - **Native, not selected → untouched.** A case authored here never acquires
 *     an `import` block. Manufacturing provenance for it would turn "somebody
 *     wrote this by hand" into "something converted this", permanently, on the
 *     strength of a missing tool.
 *
 * A `TOOL_DISCOVERY_UNAVAILABLE` finding still REFUSES a selected case — not
 * being able to look is a reason to stop, not a reason to proceed — but it
 * never rewrites a claim. "We could not enumerate the targets" is not evidence
 * that a tool is missing, and recording `unresolved` on the strength of it
 * would destroy the converter's provenance to assert something MCPJam never
 * checked. That is the exact failure this whole feature exists to prevent, in
 * the one place where MCPJam is the one making the false claim.
 */
export function applyUnresolvedReferences(params: {
  cases: ResolvedEvalSuiteFileCase[];
  findings: readonly ImportToolFinding[];
  /** The authored ids the run will actually execute. */
  selectedCaseIds: ReadonlySet<string>;
}): ResolvedEvalSuiteFileCase[] {
  const byCase = findingsByCaseId(params.findings);
  if (byCase.size === 0) return params.cases;

  const blocked = params.cases.filter(
    (testCase) =>
      byCase.has(testCase.id) && params.selectedCaseIds.has(testCase.id)
  );
  if (blocked.length > 0) {
    const detail = blocked.map((testCase) => ({
      caseId: testCase.id,
      title: testCase.title,
      imported: testCase.import !== undefined,
      findings: byCase.get(testCase.id) ?? [],
    }));
    // A case blocked ONLY because discovery was unavailable is refused with the
    // reason it was actually refused for. Telling someone their tool does not
    // exist when the truth is "we could not look" sends them to rewrite a file
    // that is fine.
    const onlyUnavailable = detail.every((entry) =>
      entry.findings.every(
        (found) => found.code === "TOOL_DISCOVERY_UNAVAILABLE"
      )
    );
    throw cliError(
      "IMPORT_REFERENCE_UNRESOLVED",
      (onlyUnavailable
        ? `${blocked.length} selected case(s) make a deterministic tool call that could not be checked, because this run's targets cannot be enumerated before the suite is written. Nothing was written and no run was started.\n`
        : `${blocked.length} selected case(s) name a deterministic tool that does not resolve against this run's target. Nothing was written and no run was started.\n`) +
        detail
          .flatMap((entry) =>
            entry.findings.map(
              (found) => `  ${found.pointer}: ${found.message}`
            )
          )
          .join("\n"),
      SUITE_FILE_RUN_INVALID_EXIT_CODE,
      { unresolved: detail }
    );
  }

  return params.cases.map((testCase) => {
    // Only CONFIRMED missing references rewrite a claim. A case whose findings
    // are all `TOOL_DISCOVERY_UNAVAILABLE` was never actually checked against
    // an inventory, so its claim stands as authored.
    const found = byCase
      .get(testCase.id)
      ?.filter((entry) => entry.code === "TOOL_REFERENCE_UNRESOLVED");
    // Native cases are left exactly as authored — see the docblock.
    if (!found?.length || testCase.import === undefined) return testCase;
    return {
      ...testCase,
      import: {
        status: "unresolved" as const,
        // Lineage survives the rewrite: which source case this came from is a
        // fact about the import, not about the claim being made for it.
        ...(testCase.import.sourceCaseKey !== undefined
          ? { sourceCaseKey: testCase.import.sourceCaseKey }
          : {}),
        note: unresolvedNote(testCase.import, found),
      },
    };
  });
}

/**
 * The note a rewritten claim carries, bounded at the contract's cap.
 *
 * Bounded by SLICING rather than by refusing: this note is generated, not
 * authored, so an over-long one is MCPJam's problem to truncate and never a
 * reason to fail a launch that is otherwise fine. The previous claim is quoted
 * last so the truncation eats history rather than the finding that caused it.
 */
function unresolvedNote(
  previous: NonNullable<ResolvedEvalSuiteFileCase["import"]>,
  findings: readonly ImportToolFinding[]
): string {
  const reasons = findings
    .map((entry) => `${entry.pointer} (${entry.toolName})`)
    .join(", ");
  const preamble =
    `Marked unresolved by MCPJam at launch: the deterministic tool ` +
    `reference(s) ${reasons} did not resolve against this run's target. ` +
    `Re-state the claim once the reference resolves.`;
  const before = previous.note?.trim();
  const suffix =
    before === undefined || before.length === 0
      ? ` Previous claim: ${previous.status}.`
      : ` Previous claim: ${previous.status} — ${before}`;
  return `${preamble}${suffix}`.slice(0, MAX_IMPORT_NOTE_CHARS);
}

export async function syncFileOwnedCases(
  client: PlatformApiClient,
  params: {
    projectId: string;
    suiteId: string;
    cases: ResolvedEvalSuiteFileCase[];
    /**
     * Every case id the file DECLARES, enabled or not.
     *
     * The deletion guard reads this, never `cases`. A `disabled: true` case is
     * still declared — the contract calls it "the loader skips this case (it
     * stays in the file)" — so deleting it would destroy the case's hosted
     * history the moment somebody parks a flaky test, and re-enabling it a day
     * later would not bring the iterations back. Disabled cases are created
     * and updated with the rest of the file, then excluded from the RUN via
     * `enabledCaseIds`.
     */
    declaredCaseIds: ReadonlySet<string>;
    /**
     * The suite file's own `suite.id`.
     *
     * A suite with a declared id is CI-owned, and the platform refuses case
     * writes to it — which is the point: a case added from the app survived
     * until this sync deleted it, with nothing recording why. The sync itself
     * is the exception, and this is how it says so. Naming the suite's own id
     * is the only thing that authorizes these writes; naming any other refuses
     * exactly as loudly as naming none.
     */
    declaredSuiteId: string;
    /**
     * The vocabulary `client` speaks (see `negotiateEvalVocabulary`). It
     * decides which keys the bodies below are written under and which keys
     * the listed rows are read under; a client that speaks 2 with bodies
     * spelled for 1 is the both-spellings refusal the route pins.
     */
    vocabulary?: EvalVocabulary;
    signal?: AbortSignal;
  }
): Promise<{
  created: number;
  updated: number;
  deleted: number;
  batches: number;
  enabledCaseIds: string[];
  enabledCases: Array<{ id: string; declaredId: string; title: string }>;
}> {
  const vocabulary = params.vocabulary ?? 1;
  const existing = await client.listEvalCases(
    { projectId: params.projectId, suiteId: params.suiteId },
    { signal: params.signal }
  );
  const byDeclaredId = new Map<string, PlatformEvalCase>();
  const existingRows = existing.items.map((row) =>
    caseFromWire(vocabulary, row)
  );
  for (const row of existingRows) {
    if (row.declaredId) byDeclaredId.set(row.declaredId, row);
  }

  const toCreate: ResolvedEvalSuiteFileCase[] = [];
  const toUpdate: Array<{
    row: PlatformEvalCase;
    file: ResolvedEvalSuiteFileCase;
  }> = [];
  const toDelete: PlatformEvalCase[] = [];
  for (const testCase of params.cases) {
    const row = byDeclaredId.get(testCase.id);
    if (row) toUpdate.push({ row, file: testCase });
    else toCreate.push(testCase);
  }
  for (const row of existingRows) {
    // Stale means "the file no longer declares this case" — NOT "the file does
    // not run it right now". A row the file still declares as `disabled` is
    // kept, with its history, and simply left out of `enabledCaseIds`.
    if (!row.declaredId || !params.declaredCaseIds.has(row.declaredId)) {
      toDelete.push(row);
    }
  }

  let batches = 0;
  let updatedCount = 0;
  const failed: Array<{
    index: number;
    declaredId?: string;
    code: string;
    message: string;
    rateLimited?: boolean;
  }> = [];
  const createdCases: Array<{ id: string; declaredId: string; title: string }> =
    [];
  for (
    let offset = 0;
    offset < toCreate.length;
    offset += MAX_BATCH_CREATE_CASES
  ) {
    const chunk = toCreate.slice(offset, offset + MAX_BATCH_CREATE_CASES);
    batches += 1;
    try {
      const result = await client.createEvalCases(
        {
          projectId: params.projectId,
          suiteId: params.suiteId,
          body: {
            cases: chunk.map((testCase) =>
              fileCaseToCreateBody(testCase, vocabulary)
            ),
            declaredSuiteId: params.declaredSuiteId,
          },
        },
        { signal: params.signal }
      );
      for (const entry of result.created ?? []) {
        const declaredId = entry.declaredId ?? chunk[entry.index]?.id;
        if (declaredId) {
          createdCases.push({
            id: entry.id,
            declaredId,
            title: entry.title ?? chunk[entry.index]?.title ?? "",
          });
        }
      }
      for (const entry of result.failed ?? []) {
        failed.push({
          index: offset + entry.index,
          ...(entry.declaredId ? { declaredId: entry.declaredId } : {}),
          code: entry.code,
          message: entry.message,
        });
      }
    } catch (error) {
      failed.push({
        index: offset,
        ...(chunk[0] ? { declaredId: chunk[0].id } : {}),
        code: "CREATE_FAILED",
        message: error instanceof Error ? error.message : String(error),
        ...(isRateLimited(error) ? { rateLimited: true } : {}),
      });
    }
  }

  for (const { row, file } of toUpdate) {
    try {
      await client.updateEvalCase(
        {
          projectId: params.projectId,
          suiteId: params.suiteId,
          caseId: row.id,
          body: {
            ...fileCaseToUpdateBody(
              file,
              row.suppressedSuiteStandardCheckIds,
              vocabulary,
              row.inputAnswers,
              row.toolApprovals
            ),
            declaredSuiteId: params.declaredSuiteId,
          },
        },
        { signal: params.signal }
      );
      updatedCount += 1;
    } catch (error) {
      failed.push({
        index: -1,
        declaredId: file.id,
        code: "UPDATE_FAILED",
        message: error instanceof Error ? error.message : String(error),
        ...(isRateLimited(error) ? { rateLimited: true } : {}),
      });
    }
  }

  if (failed.length > 0) {
    throw caseSyncError(
      `Failed to sync ${failed.length} case(s) from the suite file; the run was not started.`,
      failed,
      {
        failed,
        created: createdCases.length,
        updated: updatedCount,
        deleted: 0,
        batches,
      }
    );
  }

  for (const row of toDelete) {
    try {
      await client.deleteEvalCase(
        {
          projectId: params.projectId,
          suiteId: params.suiteId,
          caseId: row.id,
          // A query param on this one — the route reads no body.
          declaredSuiteId: params.declaredSuiteId,
        },
        { signal: params.signal }
      );
    } catch (error) {
      failed.push({
        index: -1,
        ...(row.declaredId ? { declaredId: row.declaredId } : {}),
        code: "DELETE_FAILED",
        message: error instanceof Error ? error.message : String(error),
        ...(isRateLimited(error) ? { rateLimited: true } : {}),
      });
    }
  }

  if (failed.length > 0) {
    throw caseSyncError(
      `Failed to remove ${failed.length} stale case(s) from the suite file; the run was not started.`,
      failed,
      {
        failed,
        created: createdCases.length,
        updated: updatedCount,
        deleted: toDelete.length - failed.length,
        batches,
      }
    );
  }

  const enabledDeclaredIds = new Set(
    params.cases
      .filter((testCase) => !testCase.disabled)
      .map((testCase) => testCase.id)
  );
  const enabledCases = [
    ...toUpdate.map(({ row, file }) => ({
      id: row.id,
      declaredId: file.id,
      title: file.title,
    })),
    ...createdCases,
  ].filter((entry) => enabledDeclaredIds.has(entry.declaredId));
  return {
    created: toCreate.length,
    updated: toUpdate.length,
    deleted: toDelete.length,
    batches,
    enabledCaseIds: enabledCases.map((entry) => entry.id),
    enabledCases,
  };
}

/**
 * Check every `--allow-approximated` selector against the cases this run will
 * actually execute, BEFORE anything is written or billed.
 *
 * The backend re-checks all of this and remains authoritative — an approval it
 * does not accept is refused there whatever this says. That is not a reason to
 * skip it: a caller who mistyped a case id should hear about it before the
 * suite is synced, not after a round trip that already wrote cases.
 *
 * Every rejection below names a DIFFERENT mistake on purpose. "Approval
 * rejected" would be true of all six and useful for none:
 *
 *   - a native case has no claim to approve, so approving it is a
 *     misunderstanding of what the flag does;
 *   - a `exact` case needs no approval, and a receipt for a decision nobody
 *     had to make is worse than no receipt;
 *   - `unsupported` and `unresolved` cannot be approved into running at all —
 *     approval is for a case whose behaviour was approximated, not for one
 *     whose behaviour is missing;
 *   - a disabled or unselected case is not in this run, so approving it grants
 *     nothing;
 *   - an unknown selector is a typo, and guessing which case was meant is how
 *     an approval lands on the wrong one.
 */
export function assertApprovalsApplyToRun(params: {
  cases: readonly ResolvedEvalSuiteFileCase[];
  selectedCaseIds: ReadonlySet<string>;
  /**
   * False when `--case` carried a selector this stage could not map (see
   * {@link selectedAuthoredCaseIds}), so `selectedCaseIds` is every enabled
   * case rather than the exact set.
   *
   * Only the NOT-SELECTED refusal reads it, and reads it as "do not claim
   * this". Refusing an approval for a case that may well be in the run would
   * block a launch the caller got right; the backend re-checks every approval
   * against the cases the run actually executes and refuses it there, so the
   * cost of not guessing here is one round trip rather than a wrong answer.
   */
  selectionIsExact?: boolean;
  approvals: { cases: string[]; reason: string } | undefined;
}): void {
  if (!params.approvals) return;
  const byId = new Map(params.cases.map((entry) => [entry.id, entry]));
  const problems: Array<{ case: string; code: string; message: string }> = [];
  for (const selector of params.approvals.cases) {
    const testCase = byId.get(selector);
    if (!testCase) {
      problems.push({
        case: selector,
        code: "UNKNOWN_CASE",
        message: `"${selector}" is not a case id declared by this suite file. Approvals name the AUTHORED id (cases[].id), never a hosted row id or a title.`,
      });
      continue;
    }
    if (!testCase.import) {
      problems.push({
        case: selector,
        code: "NATIVE_CASE",
        message: `"${selector}" was authored here, not converted, so there is no import claim to approve.`,
      });
      continue;
    }
    if (testCase.import.status !== "approximated") {
      problems.push({
        case: selector,
        code:
          testCase.import.status === "exact"
            ? "EXACT_NEEDS_NO_APPROVAL"
            : "NOT_APPROVABLE",
        message:
          testCase.import.status === "exact"
            ? `"${selector}" is claimed exact and needs no approval. Remove it — an approval on a case nobody had to approve is a receipt for a decision that never happened.`
            : `"${selector}" is imported as "${testCase.import.status}", which cannot be approved into running. Approval covers a case whose behaviour was APPROXIMATED, not one whose behaviour is missing or unresolved.`,
      });
      continue;
    }
    // DISABLED is knowable from the file alone, with no selection involved, so
    // it refuses even when the selection is indeterminate. Sharing the gate
    // below would let a disabled-case approval past this stage and leave it to
    // `mapApprovalsToHostedCases` — a vaguer verdict, reached after the writes
    // this check exists to precede.
    if (testCase.disabled) {
      problems.push({
        case: selector,
        code: "CASE_DISABLED",
        message: `"${selector}" is marked disabled in the suite file, so this run will not execute it and the approval grants nothing.`,
      });
      continue;
    }
    if (
      params.selectionIsExact !== false &&
      !params.selectedCaseIds.has(selector)
    ) {
      problems.push({
        case: selector,
        code: "CASE_NOT_SELECTED",
        message: `"${selector}" is not among the cases this run executes (see --case), so the approval grants nothing.`,
      });
    }
  }
  if (problems.length === 0) return;
  throw cliError(
    "IMPORT_APPROVAL_INVALID",
    `${problems.length} approval(s) do not apply to this run. Nothing was written and no run was started.\n` +
      problems.map((entry) => `  ${entry.case}: ${entry.message}`).join("\n"),
    SUITE_FILE_RUN_INVALID_EXIT_CODE,
    { approvals: problems }
  );
}

/**
 * Map approved AUTHORED ids onto the hosted rows the sync just produced.
 *
 * The backend addresses cases by hosted id, and the caller only ever names the
 * id it authored. A selector that survived {@link assertApprovalsApplyToRun}
 * and still has no hosted row means the sync did not produce one, which is a
 * write that half-happened rather than a caller mistake — so it refuses loudly
 * rather than launching an approval short.
 */
export function mapApprovalsToHostedCases(params: {
  approvals: { cases: string[]; reason: string } | undefined;
  enabledCases: ReadonlyArray<{ id: string; declaredId: string }>;
}): Array<{ testCaseId: string; reason: string }> | undefined {
  if (!params.approvals) return undefined;
  const byDeclaredId = new Map(
    params.enabledCases.map((entry) => [entry.declaredId, entry.id] as const)
  );
  const mapped: Array<{ testCaseId: string; reason: string }> = [];
  const missing: string[] = [];
  for (const declaredId of params.approvals.cases) {
    const hosted = byDeclaredId.get(declaredId);
    if (!hosted) {
      missing.push(declaredId);
      continue;
    }
    mapped.push({ testCaseId: hosted, reason: params.approvals.reason });
  }
  if (missing.length > 0) {
    throw cliError(
      "IMPORT_APPROVAL_UNMAPPED",
      `Sync produced no hosted case for approved case(s) ${missing.join(
        ", "
      )}; the run was not started.`,
      SUITE_FILE_RUN_INVALID_EXIT_CODE,
      { missing }
    );
  }
  return mapped;
}

export type EvalRunFileKnobs = {
  accounts?: RunEvalSuiteInput["accounts"];
  server?: string[];
  environment?: string[];
  host?: string[];
  allTargets?: boolean;
  requireNoAttachments?: boolean;
  /** The configured count for this run only. */
  iterations?: number;
  /** Legacy spelling of `iterations`. */
  repetitions?: number;
  case?: string[];
  excludeSkills?: boolean;
  refreshSnapshot?: boolean;
  notes?: string;
  minPassRate?: number;
  matchOptions?: RunEvalSuiteInput["matchOptions"];
  idempotencyKey?: string;
  /** Resume a credit-stopped run: run only its unfinished cases. */
  resumeFromRunId?: string;
  compose?: RunEvalSuiteInput["compose"];
  mode?: RunEvalSuiteInput["mode"];
  /**
   * Per-run approval of `approximated` imported cases, by AUTHORED case id.
   *
   * One reason covers every approval in one invocation, because they are one
   * decision a human made once. Nothing here persists: a later run needs the
   * flags again, which is the whole point — an approximation is approved for a
   * RUN, never accepted for a case.
   */
  approvals?: { cases: string[]; reason: string };
};

/** The trimmed reason's bound, mirrored from the platform's own validator. */
export const MAX_APPROVAL_REASON_LENGTH = 500;

/**
 * A CLI invocation is a fresh run by default. An explicit key is the caller's
 * signal that this invocation is retrying the same launch after a lost reply.
 */
export function resolveFileRunIdempotencyKey(
  idempotencyKey?: string
): string {
  if (idempotencyKey) return idempotencyKey;
  // Idempotency means “this is the same request again,” not “same settings at
  // some later point.” A content-derived key made an ordinary second CLI
  // invocation silently return a potentially stale verdict. Callers retrying
  // a request whose response was lost can opt into replay with
  // --idempotency-key; every other invocation gets a distinct run.
  return randomUUID();
}

function selectEnabledRunCases(
  enabledCases: Array<{ id: string; declaredId: string; title: string }>,
  allCases: ResolvedEvalSuiteFileCase[],
  selectors: string[] | undefined
): string[] {
  if (!selectors?.length) {
    return enabledCases.map((entry) => entry.id);
  }
  const byDeclared = new Map(
    enabledCases.map((entry) => [entry.declaredId, entry] as const)
  );
  const byTitle = new Map(
    enabledCases.map((entry) => [entry.title, entry] as const)
  );
  const byRowId = new Map(
    enabledCases.map((entry) => [entry.id, entry] as const)
  );
  const selected: string[] = [];
  for (const selector of selectors) {
    const hit =
      byDeclared.get(selector) ??
      byRowId.get(selector) ??
      byTitle.get(selector);
    if (hit) {
      selected.push(hit.id);
      continue;
    }
    const disabled = allCases.find(
      (testCase) =>
        testCase.disabled &&
        (testCase.id === selector || testCase.title === selector)
    );
    if (disabled) {
      throw cliError(
        "CASE_DISABLED",
        `Case "${selector}" is marked disabled in the suite file and is left out of the launch. Remove --case ${selector}, or enable the case in the file.`,
        SUITE_FILE_RUN_INVALID_EXIT_CODE
      );
    }
    throw cliError(
      "CASE_NOT_IN_FILE",
      `Case "${selector}" is not an enabled case in this suite file.`,
      SUITE_FILE_RUN_INVALID_EXIT_CODE
    );
  }
  return selected;
}

/**
 * Whether a resume of `run` reruns the hosted case. The backend's selection is
 * exact. A run read can omit it (an older deployment, or a bounded read that
 * came back incomplete); then only a case with an unfinished trial is kept.
 * A case with no trial may not be in the source run's snapshot, and the
 * backend rejects the launch over an approval outside its selection, so an
 * approved snapshot case that never got a trial is left for the backend to
 * refuse as unapproved.
 */
async function resumeRerunsCase(
  client: PlatformApiClient,
  signal: AbortSignal,
  projectId: string,
  run: PlatformEvalRun
): Promise<(testCaseId: string) => boolean> {
  const selection = parseResumeSelection(run.resumeSelection);
  if (selection) return (testCaseId) => selection.caseIds.includes(testCaseId);
  const { items } = await fetchAllIterations(client, signal, projectId, run.id);
  return (testCaseId) => {
    const trials = items.filter((trial) => trial.testCaseId === testCaseId);
    return incompleteCasesOfIterations(trials).cases.length > 0;
  };
}

/**
 * Auth has already happened: the caller invoked this inside
 * `runPlatformCommand` so the first network request is project resolution.
 */
export async function executeEvalRunFromFile(
  context: {
    client: PlatformApiClient;
    signal: AbortSignal;
    onDisclosure?: (disclosure: PlatformEvalRunDisclosure) => void;
    onDisclosureUnavailable?: (reason: string) => void;
    onIdempotencyKey?: (key: string) => void;
    /** The case rows this launch runs: the file's enabled cases, or `--case`. */
    onRunCases?: (caseIds: string[]) => void;
  },
  params: {
    source: { text: string; bytes: number; buffer: Uint8Array };
    label: string;
    knobs: EvalRunFileKnobs;
    projectSelector?: string;
  }
): Promise<RunEvalSuiteResult> {
  const page = await context.client.listProjects(
    {},
    { signal: context.signal }
  );
  const resolution = resolveProject(page.items, params.projectSelector);
  if (!resolution.ok) {
    throw projectResolutionError(resolution.message);
  }
  const project = resolution.project;

  // Which vocabulary this deployment speaks, asked ONCE, before anything is
  // written: every request from here on goes through `negotiated.client`, so
  // the suite sync, the case sync and the run launch all speak the same one.
  const negotiated = await negotiateEvalVocabulary(context.client, {
    projectId: project.id,
    signal: context.signal,
  });

  if (looksLikeCreateEvalApiJson(params.source.text)) {
    throw usageError(
      "That looks like an eval create API body, not a versioned suite file. Use `eval create --file` to author a suite from that JSON."
    );
  }

  const loaded = loadEvalSuiteFile(params.source.text, {
    byteLength: params.source.bytes,
  });
  if (!loaded.ok) {
    throw suiteFileLoadError(params.label, loaded);
  }

  refuseRepetitions(loaded);
  refuseEmptyEnabledSet(loaded);
  refuseUnsupportedHostedSemantics(loaded);
  const knobs = params.knobs;

  if (loaded.authored.target.environment && knobs.server?.length) {
    throw cliError(
      "ENVIRONMENT_SERVERS_NOT_OVERRIDABLE",
      `Suite file targets environment "${loaded.authored.target.environment}", which owns its closed server set; --server cannot override it. Use the environment as declared, or create a separate suite file without target.environment for an explicit --server run.`,
      SUITE_FILE_RUN_INVALID_EXIT_CODE,
      { environment: loaded.authored.target.environment }
    );
  }

  const sourceHash = sha256HexOfBuffer(params.source.buffer);
  const authored = loaded.authored;

  // A resume runs on the source run's own target and reruns only its
  // unfinished cases, so the live check and the approvals both read it.
  const sourceRun = knobs.resumeFromRunId
    ? await negotiated.client.getEvalRun(
        { projectId: project.id, runId: knobs.resumeFromRunId },
        { signal: context.signal }
      )
    : undefined;
  const sourceEnvironmentId = sourceRun?.environment?.id;

  // MANDATORY, and BEFORE the first write.
  //
  // Not opt-in: a converted case whose deterministic tool does not exist fails
  // every iteration it is billed for, and the failure looks like a product bug
  // rather than a conversion that lost a name. Placed above the suite write so
  // a refusal costs nothing and leaves nothing half-synced.
  const liveCheck = await validateImportToolReferences(context.client, {
    project,
    resolved: loaded.resolved,
    knobs: sourceEnvironmentId
      ? { ...knobs, environment: [sourceEnvironmentId] }
      : knobs,
    signal: context.signal,
  });
  refuseTargetProblems(liveCheck.targetFindings);
  const selection = selectedAuthoredCaseIds(loaded.resolved.cases, knobs.case);
  const outgoingCases = applyUnresolvedReferences({
    cases: loaded.resolved.cases,
    findings: liveCheck.findings,
    selectedCaseIds: selection.ids,
  });
  // Against the OUTGOING cases, not the authored ones: a case whose claim the
  // live check just rewrote to `unresolved` cannot be approved as an
  // approximation, and reading the pre-rewrite claim would let it through on
  // the strength of a status that is no longer true.
  assertApprovalsApplyToRun({
    cases: outgoingCases,
    selectedCaseIds: selection.ids,
    selectionIsExact: !selection.indeterminate,
    approvals: knobs.approvals,
  });

  const servers = authored.target.servers ?? [];
  // The from-file route speaks the suite's RAW storage names
  // (`verdictPolicyDefaults.repetitions`, `minIterations`) under every
  // vocabulary — its body is not one the negotiation re-spells — so this body
  // is the same in both. Only its RESPONSE follows the header, hence the
  // projection below.
  const syncedOnWire = await negotiated.client.syncFileOwnedEvalSuite(
    {
      projectId: project.id,
      body: {
        judge: authored.defaults.judge ?? null,
        ...declaredCodeGrading(authored.defaults),
        declaredSuiteId: authored.suite.id,
        name: authored.suite.name,
        ...(authored.suite.description !== undefined
          ? { description: authored.suite.description }
          : {}),
        sourceHash,
        ...(authored.provenance ? { provenance: authored.provenance } : {}),
        verdictPolicyVersion: 2,
        verdictPolicyDefaults: {
          repetitions: loaded.resolved.defaults.iterations,
          passThreshold: loaded.resolved.defaults.passThreshold,
          // The AUTHORED shape, never the resolved one. `resolved.validity`
          // carries a `coverage` union that exists only in memory — the route's
          // body validator is strict and refuses it, so sending it rejected
          // every upload regardless of what the file declared.
          validity: declareEvalSuiteFileValidity(
            loaded.resolved.defaults.validity
          ),
        },
        environment: {
          servers: servers.map((server) => server.name),
          ...(servers.some((server) => server.id)
            ? {
                serverBindings: servers
                  .filter((server) => server.id)
                  .map((server) => ({
                    serverName: server.name,
                    projectServerId: server.id,
                  })),
              }
            : {}),
        },
        defaultConfig: {
          modelId: authored.defaults.model,
          ...(authored.defaults.systemPrompt !== undefined
            ? { systemPrompt: authored.defaults.systemPrompt }
            : {}),
          ...(authored.defaults.temperature !== undefined
            ? { temperature: authored.defaults.temperature }
            : {}),
        },
      },
    },
    { signal: context.signal }
  );
  // EFTW-90: clear what the file no longer declares (see the module).
  const staleGrading = staleCodeGrading(authored.defaults, syncedOnWire.suite);
  if (staleGrading) {
    await negotiated.client.syncFileOwnedEvalSuite(
      { projectId: project.id, body: { declaredSuiteId: authored.suite.id, name: authored.suite.name, sourceHash, ...staleGrading } },
      { signal: context.signal }
    );
  }
  const synced = {
    ...syncedOnWire,
    suite: suiteDetailFromWire(negotiated.vocabulary, syncedOnWire.suite),
  };

  const syncedCases = await syncFileOwnedCases(negotiated.client, {
    projectId: project.id,
    suiteId: synced.suite.id,
    cases: outgoingCases,
    declaredCaseIds: new Set(outgoingCases.map((testCase) => testCase.id)),
    // The suite is CI-owned by virtue of this very id, so every write below
    // has to name it. See `syncFileOwnedCases`.
    declaredSuiteId: authored.suite.id,
    vocabulary: negotiated.vocabulary,
    signal: context.signal,
  });

  // A resume runs on the source run's own target, so the file's target is
  // neither written to the suite nor sent beside it.
  const hasExplicitTarget = Boolean(
    knobs.environment?.length ||
      knobs.host?.length ||
      knobs.allTargets ||
      knobs.requireNoAttachments ||
      knobs.server?.length ||
      knobs.compose ||
      knobs.resumeFromRunId
  );
  const fileEnvironment =
    !hasExplicitTarget && authored.target.environment
      ? authored.target.environment
      : undefined;
  const fileHosts =
    !hasExplicitTarget && !fileEnvironment
      ? authored.target.hosts?.map((host) => host.id ?? host.name)
      : undefined;
  if (!hasExplicitTarget && authored.target.hosts) {
    await updateEvalSuiteOperation.execute(
      {
        project: project.id,
        suite: synced.suite.id,
        declaredSuiteId: authored.suite.id,
        hosts: authored.target.hosts.map((host) => ({
          host: host.id ?? host.name,
          ...(host.servers
            ? {
                servers: host.servers.map((server) => server.id ?? server.name),
              }
            : {}),
        })),
      },
      { client: negotiated.client, signal: context.signal }
    );
  }
  if (fileEnvironment) {
    await setEvalSuiteEnvironmentsOperation.execute(
      {
        project: project.id,
        suite: synced.suite.id,
        declaredSuiteId: authored.suite.id,
        environments: [fileEnvironment],
      },
      { client: negotiated.client, signal: context.signal }
    );
  }
  const runCases = selectEnabledRunCases(
    syncedCases.enabledCases,
    outgoingCases,
    knobs.case
  );
  context.onRunCases?.(runCases);

  const mappedApprovals = mapApprovalsToHostedCases({
    approvals: knobs.approvals,
    enabledCases: syncedCases.enabledCases,
  });
  // A resume reruns only the source run's unfinished cases, and the backend
  // refuses an approval for a case the run will not execute.
  const resumeReruns =
    mappedApprovals && sourceRun
      ? await resumeRerunsCase(
          negotiated.client,
          context.signal,
          project.id,
          sourceRun
        )
      : undefined;
  const importApprovals = resumeReruns
    ? mappedApprovals?.filter((approval) => resumeReruns(approval.testCaseId))
    : mappedApprovals;

  const idempotencyKey = resolveFileRunIdempotencyKey(knobs.idempotencyKey);

  // Keep the retry handle visible if the network drops after the launch. It
  // goes to stderr so JSON and reporter output on stdout stays valid.
  context.onIdempotencyKey?.(idempotencyKey);
  let result: RunEvalSuiteResult;
  try {
    result = await runEvalSuiteOperation.execute(
      {
        project: project.id,
        suite: synced.suite.id,
        sourceHash,
        idempotencyKey,
        ...(knobs.server ? { servers: knobs.server } : {}),
        ...(knobs.accounts ? { accounts: knobs.accounts } : {}),
        ...(knobs.environment?.length === 1
          ? { environment: knobs.environment[0] }
          : knobs.environment?.length
          ? { environments: knobs.environment }
          : fileEnvironment
          ? { environment: fileEnvironment }
          : {}),
        ...(knobs.host?.length === 1
          ? { host: knobs.host[0] }
          : knobs.host?.length
          ? { hosts: knobs.host }
          : fileHosts?.length === 1
          ? { host: fileHosts[0] }
          : fileHosts?.length
          ? { hosts: fileHosts }
          : {}),
        ...(knobs.allTargets ? { allAttached: true } : {}),
        ...(knobs.requireNoAttachments ? { requireNoAttachments: true } : {}),
        ...(knobs.iterations !== undefined || knobs.repetitions !== undefined
          ? { iterations: knobs.iterations ?? knobs.repetitions }
          : {}),
        // A resume runs the source run's unfinished cases, and the backend
        // refuses a case list beside it.
        ...(knobs.resumeFromRunId ? {} : { cases: runCases }),
        ...(knobs.excludeSkills ? { excludeSkills: true } : {}),
        ...(knobs.refreshSnapshot ? { refreshSnapshot: true } : {}),
        ...(knobs.notes !== undefined ? { notes: knobs.notes } : {}),
        ...(knobs.minPassRate !== undefined
          ? { minPassRate: knobs.minPassRate }
          : {}),
        ...(knobs.matchOptions ? { matchOptions: knobs.matchOptions } : {}),
        ...(knobs.resumeFromRunId
          ? { resumeFromRunId: knobs.resumeFromRunId }
          : {}),
        ...(knobs.compose ? { compose: knobs.compose } : {}),
        ...(knobs.mode ? { mode: knobs.mode } : {}),
        ...(importApprovals?.length ? { importApprovals } : {}),
      },
      {
        client: negotiated.client,
        signal: context.signal,
        onDisclosure: context.onDisclosure,
        onDisclosureUnavailable: context.onDisclosureUnavailable,
      }
    );
  } catch (error) {
    // A platform refusal keeps its wire code (RATE_LIMITED, FORBIDDEN, ...),
    // its retry hint and `details`, where a credit refusal carries its
    // recovery: the generic normalizer files every one as INTERNAL_ERROR.
    const normalized = isPlatformApiError(error)
      ? toCliError(error, { command: "cloud eval run" })
      : normalizeCliError(error);
    // The suite is already written, so a resume names it by id rather than
    // reading the file (or consumed stdin) again.
    const launch = { idempotencyKey, suiteId: synced.suite.id };
    const details =
      normalized.details &&
      typeof normalized.details === "object" &&
      !Array.isArray(normalized.details)
        ? { ...normalized.details, ...launch }
        : {
            ...launch,
            ...(normalized.details !== undefined
              ? { cause: normalized.details }
              : {}),
          };
    // A credit block prints its own one step and resume command; retry advice
    // beside it would be a second action.
    const retryAdvice = isCreditBlock(creditRecoveryOfRefusal(details))
      ? ""
      : `\nRetry this launch with --idempotency-key ${idempotencyKey}.`;
    throw new CliError(
      normalized.code,
      `${normalized.message}${retryAdvice}`,
      normalized.exitCode,
      details
    );
  }
  return { ...result, idempotencyKey };
}
