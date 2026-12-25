/**
 * One translator from a Convex write failure to a v1 HTTP error.
 *
 * Every write router grew its own near-copy of this — `hosts.ts`, `images.ts`,
 * `environments.ts`, and (before this module) the new `projects.ts` and
 * `servers.ts`. Five copies meant five different answers to the same question:
 * whether a permission failure is a 403 or a 404, whether a Convex timeout is
 * reported to the caller as bad input, and how much of Convex's own error prose
 * leaks into a public response.
 *
 * The rules, in one place:
 *
 *   - **Structured first.** A backend mutation raising
 *     `ConvexError({ code, message })` is authoritative: CONFLICT → 409,
 *     VALIDATION → 400, NOT_FOUND → 404, FORBIDDEN → see below. Prose sniffing
 *     is the mixed-version fallback for a deployment that predates the
 *     structured throw, not the primary path.
 *   - **FORBIDDEN answers 404 unless it is explicitly about admin rights.**
 *     Telling an outsider "you are not an admin here" confirms the resource
 *     exists. Only a message that names the admin requirement — which the caller
 *     can only reach if they are already a member — earns a 403.
 *   - **`kind: 'forbidden'` is an authorization refusal and answers 403.** A
 *     different shape from the `FORBIDDEN` code above: the backend raises it
 *     for eval tier denials, and through `opaqueRefusal` at the chokepoints
 *     that already answer "missing" and "not yours" identically (a server
 *     create, a chat session lookup). Stating it is the backend's decision.
 *     Still subject to `adminFailureIsForbidden` for the resources that
 *     deliberately hide their gate.
 *   - **The role helpers are NOT that shape.** `requireProjectRole` and
 *     `requireWorkspaceRole` throw a plain `Error`, which a production
 *     deployment masks to `Server Error` with no data, exactly like the plain
 *     "not found" throws beside them. Nothing here can tell that apart from a
 *     crash, so it reaches the terminal 500 below. A route addressing one
 *     resource it can look up resolves that with
 *     `translateAddressedConvexWriteError`: a failed write to something the
 *     caller cannot see answers the same 404 a read of it would.
 *   - **Infrastructure failures are 5xx.** A timeout or a reset socket is not
 *     the caller's bad input; those defer to `mapRuntimeError` so a transient
 *     outage is not reported as a validation error.
 *   - **A structured code with no branch of its own still answers 400**, with
 *     the backend's own message and its code in `details`. A `ConvexError`
 *     carrying `{ code, message }` is a refusal somebody wrote down; the coded
 *     branches above give the ones we know a better status, and this keeps the
 *     rest actionable instead of collapsing them into the 500 below. It sits
 *     BEHIND every coded branch and AHEAD of the prose sniffing, because those
 *     patterns read `error.message` — Convex's framing wrapped around the JSON
 *     of the payload, the backend's own sentence included — so a refusal whose
 *     copy says "not found" would otherwise be answered as one. It is logged,
 *     to Axiom only, so a code that deserves its own branch is still
 *     discoverable once it stops reaching the 500. See
 *     `translateStructuredConvexRefusal` at the foot of this file for the v1
 *     error BOUNDARY's use of the same rule.
 *   - **An unrecognized failure is a 500, and it is logged.** Everything above
 *     is a recognized outcome; what falls past all of it is a write path we do
 *     not understand, which is ours. It used to answer 400 with Convex's prose
 *     and no log at all — a broken write path reporting itself as the caller's
 *     mistake, below every 5xx monitor and invisible in Sentry.
 *   - **Convex's prose is scrubbed** of `[Request ID: …]`, `Server Error` and
 *     `Uncaught ConvexError:` before it can reach a public response body, and
 *     is not forwarded at all on the 500.
 *
 * `resource` names what the caller was addressing, so a not-found reads
 * "Server not found" rather than every router borrowing whichever noun the
 * copy it was forked from happened to use.
 */
import { ErrorCode, WebRouteError, mapRuntimeError } from "../web/errors.js";
import { logger } from "../../utils/logger.js";
import { redactForLog } from "./redact-log-message.js";
import { NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE } from "@/shared/native-harness-trial";
import { backendMockRunRefusal } from "./mock-sign-in-refusal.js";
import { V1_ERROR_STATUS } from "./contract.js";
import { v1EvalLaunchRefusal } from "./eval-launch-refusal.js";

type ConvexErrorData = {
  code?: unknown;
  message?: unknown;
  kind?: unknown;
  /** The stable sub-code a coded refusal carries alongside its prose. */
  reason?: unknown;
  /** The gated feature's key, on a `FEATURE_UNAVAILABLE` refusal. */
  feature?: unknown;
  /** The billing page that lifts a native harness trial refusal. */
  upgradeUrl?: unknown;
};

/**
 * The five `gate_waiver_*` refusal codes, mirrored from `GATE_WAIVER_REFUSAL`
 * in mcpjam-backend `convex/lib/gateWaivers.ts`.
 *
 * Enumerated rather than matched with a `gate_waiver_` prefix test. A prefix
 * would silently adopt every future code the backend adds under that
 * namespace, mapping it to 400 before anyone here decided that is right — the
 * "a predicate over names exempts whatever it did not anticipate" failure,
 * running in the other direction. An unlisted code falls through to the
 * translator's terminal 500, which is logged, which is how we would find out.
 */
/**
 * The backend's refusal code for a write to a CI-owned suite. Spelled here
 * rather than imported: this repo does not depend on the backend's source, and
 * a hand-mirrored constant with the reason written down beats a string literal
 * buried in a conditional.
 */
const CI_OWNED_SUITE_READ_ONLY_CODE = "CI_OWNED_SUITE_READ_ONLY";

/**
 * The backend's refusal copy (`CI_OWNED_REFUSAL_MESSAGE` there), mirrored for
 * the same reason as the code: the v1 pre-check in `ci-owned-suite.ts` answers before
 * the backend is asked, so it has to say what the backend would have said.
 */
const CI_OWNED_SUITE_READ_ONLY_MESSAGE =
  "This suite is managed in code. Edit the test file in your repository and run it again, or duplicate the suite to get an editable copy.";

/**
 * The backend's refusal of a marker on a suite SDK ingest created, which has
 * no suite file to name, mirrored for the same reason. The pre-check uses it
 * for every write to such a suite (PLB-458): the generic copy above sends the
 * caller to a test file that does not exist.
 */
export const SDK_SUITE_READ_ONLY_MESSAGE =
  "This suite was created by the MCPJam SDK and has no suite file to declare. Report changes through the SDK, or duplicate the suite to get an editable copy.";

/**
 * The one 409 a configuration write to a CI-owned suite answers with, whether
 * the route refused it up front (`assertSuiteWritableViaApi` in `ci-owned-suite.ts`)
 * or the backend did (the translator below). One builder, so the two cannot
 * drift into different shapes.
 *
 * 409 rather than 403, because this is NOT a permission problem: the caller's
 * role is fine and no amount of privilege changes the answer. What changes it
 * is editing the source of truth, or taking a copy. A 403 would send someone
 * to ask their admin for access they already have.
 *
 * The message names the remedies anyone has. `fileSyncHint` adds the one only
 * a suite-file sync has, writing AS the file, and is set only where it can
 * work: a route that takes `declaredSuiteId`, on a suite that has a file.
 */
export function ciOwnedSuiteReadOnlyError(
  options: { message?: string; fileSyncHint?: boolean } = {},
): WebRouteError {
  return new WebRouteError(
    409,
    ErrorCode.CONFLICT,
    options.message ?? CI_OWNED_SUITE_READ_ONLY_MESSAGE,
    {
      reason: CI_OWNED_SUITE_READ_ONLY_CODE,
      ...(options.fileSyncHint
        ? {
            hint: "To write this suite as its suite file, send the file's suite.id in the declaredSuiteId query parameter.",
          }
        : {}),
    },
  );
}

const GATE_WAIVER_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "gate_waiver_unscoped_suite",
  "gate_waiver_reason_empty",
  "gate_waiver_reason_too_long",
  "gate_waiver_expiry_not_future",
  "gate_waiver_expiry_too_far",
]);

/**
 * The structured payload a `ConvexError` carried, THROUGH any wrapper.
 *
 * `CaseBatchPartialFailureError` (and anything else that adds context by
 * rethrowing) copies the message but not the `data` — `super(cause.message)`
 * loses the payload — so a coded refusal reaching this file inside a wrapper
 * matched no branch below and fell all the way to the terminal 500. That is
 * exactly backwards: a wrapper exists to ADD what landed, not to erase why it
 * did not. So the `cause` chain is walked, nearest first.
 *
 * Bounded, and by depth rather than by a seen-set: a self-referential `cause`
 * is a bug worth surviving, and three links is already more nesting than any
 * path here has.
 */
export function convexErrorData(error: unknown): ConvexErrorData | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const data = (current as { data?: unknown }).data;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return data as ConvexErrorData;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** Strip Convex's own framing so it cannot reach a public response body. */
function cleanConvexMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/\[Request ID:[^\]]*\]\s*/g, "")
    .replace(/^Server Error\s*/i, "")
    .replace(/Uncaught (Error|ConvexError):\s*/i, "")
    .split("\n")[0]!
    .trim();
}

export interface TranslateConvexWriteErrorOptions {
  /** The noun for not-found copy — "Server", "Project", "Host". */
  resource: string;
  /**
   * Copy for the two cases with no better wording: a structured `VALIDATION`
   * throw that carried no message (400), and the terminal unrecognized-failure
   * branch (500). Keep it neutral about fault — it is the only thing the caller
   * sees in both, and the second one is ours, not theirs.
   */
  fallbackMessage?: string;
  /** Copy for a 404 that may equally be a missing parent or no access. */
  notFoundMessage?: string;
  /**
   * Whether a structured `NOT_FOUND` keeps the backend's own message or
   * collapses to `notFoundMessage` (default `false` so other routes keep their
   * own neutral resource copy).
   */
  preserveNotFoundMessage?: boolean;
  /** Copy for a 409 when the backend sent none. */
  conflictMessage?: string;
  /**
   * Whether an admin-gate failure may answer 403 (default) or must collapse
   * into the same neutral 404 as everything else.
   *
   * Genuinely per-resource, not a style choice. Environments SURFACE the admin
   * gate: you are already a member, so "requires admin" tells you something
   * actionable and reveals nothing you could not see. Sandbox images HIDE it:
   * their gate also guards shared environments, and there a 403 would confirm
   * the resource exists to somebody who cannot otherwise see it. When in doubt
   * leave it hidden.
   */
  adminFailureIsForbidden?: boolean;
}

/**
 * The actionable fields off a billing ConvexError, forwarded as `details`.
 *
 * `limit` says WHICH cap, `plan` and `upgradePlan` say what would lift it, and
 * `currentValue`/`allowedValue` say by how much. Without them a caller gets
 * "Plan limit reached" and has to guess — and an agent has nothing to tell a
 * human beyond that something is capped.
 *
 * Copied field by field rather than passed through: the payload is the
 * backend's internal error shape, and spreading it would publish whatever it
 * gains next without anyone deciding to.
 */
/**
 * The current value a compare-and-set precondition disagreed with.
 *
 * Forwarded so a 409 is RECOVERABLE without a second round-trip: a caller that
 * sent a stale `expectedConfigId` gets the live one back and can decide whether
 * to re-read and retry. Copied key by key rather than spread, for the same
 * reason as `billingDetails` — the payload is the backend's internal error
 * shape, and spreading it would publish whatever it gains next without anyone
 * deciding to.
 *
 * `currentImpact` is a small object of counts rather than a scalar, and it is
 * forwarded whole: an agent proposal that conflicted on impact needs to know
 * WHICH consumer count moved to describe the edit honestly the second time.
 *
 * A directory submission's revision guard puts `currentRevision` and
 * `conflictingKeys` beside its code rather than under `data`; the keys that
 * conflicted are what lets a writer reapply only its own change.
 */
function preconditionDetails(
  data: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  const details: Record<string, unknown> = {};
  const payload = data?.data;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const source = payload as Record<string, unknown>;
    for (const key of ["currentConfigId", "currentName", "currentImpact"]) {
      if (source[key] !== undefined) details[key] = source[key];
    }
  }
  for (const key of ["currentRevision", "conflictingKeys"]) {
    if (data?.[key] !== undefined) details[key] = data[key];
  }
  return Object.keys(details).length > 0 ? details : undefined;
}

function billingDetails(
  data: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  if (!data) return undefined;
  const details: Record<string, unknown> = {};
  for (const key of [
    "limit",
    "gateKey",
    "plan",
    "upgradePlan",
    "currentValue",
    "allowedValue",
    // WHEN the cap lifts — epoch ms of the UTC midnight a daily limit rolls
    // at. Documented on `BILLING_LIMIT_REACHED` in `web/errors.ts` since that
    // code existed, and dropped here the whole time, which left "Plan limit
    // reached" as advice a caller could act on only by guessing. It is also
    // the input the 429 below turns into `Retry-After`, so dropping it cost
    // the header as well as the field.
    "resetsAt",
    "refusal",
  ]) {
    if (data[key] !== undefined) details[key] = data[key];
  }
  return Object.keys(details).length > 0 ? details : undefined;
}

/**
 * Ceiling on an advertised wait, in seconds — one day.
 *
 * `Number.isFinite` is not enough on its own. `Number.MAX_VALUE` is finite,
 * and `String(Math.ceil(Number.MAX_VALUE / 1000))` is `1.797...e+305`, which
 * `Headers` accepts and every client parses as `NaN`. That is the failure the
 * junk-metadata guard was written to prevent, arriving through the one input
 * shape it does not reject — so the magnitude is clamped as well as the type.
 *
 * A day is the longest wait worth advertising: past that a `Retry-After` reads
 * as "this endpoint is gone" rather than "come back later", and the caps this
 * serves all roll at UTC midnight anyway.
 */
const MAX_RETRY_AFTER_SECONDS = 86_400;

/** Whole seconds, floored at 1 and capped at a day. Always an integer string. */
function formatRetryAfterSeconds(deltaMs: number): string {
  const seconds = Math.ceil(deltaMs / 1000);
  if (!Number.isFinite(seconds)) return String(MAX_RETRY_AFTER_SECONDS);
  return String(Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, seconds)));
}

/** Seconds-until, floored at 1 — the `Retry-After` value from an instant. */
function retryAfterFromResetsAt(
  resetsAt: unknown,
  now: number = Date.now()
): string | undefined {
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) {
    return undefined;
  }
  // A reset already in the past means the window rolled between the backend
  // raising this and us serializing it. Advertise the floor rather than
  // omitting the header: the caller's next attempt will succeed, and "1" says
  // so more usefully than silence.
  return formatRetryAfterSeconds(resetsAt - now);
}

/** Same, from a duration a token bucket measured directly. */
export function retryAfterFromMs(retryAfterMs: unknown): string | undefined {
  if (typeof retryAfterMs !== "number" || !Number.isFinite(retryAfterMs)) {
    return undefined;
  }
  return formatRetryAfterSeconds(retryAfterMs);
}

/**
 * An import-ineligibility refusal, translated — or `undefined` for anything else.
 *
 * A launch that refuses a selected `approximated`, `unsupported` or
 * `unresolved` case is the one refusal in this feature a CALLER can act on:
 * approve the case for this run, or exclude it. Rethrown raw, it reaches the
 * application-level handler as a 500 on the single route and is flattened to
 * `INTERNAL_ERROR` by `describeLaunchFailure` on the grouped one, so the person
 * who could fix it is told the server broke instead.
 *
 * Deliberately NARROW. Running every launch failure through the full
 * translator would re-status unrelated errors that the launch paths have
 * always surfaced their own way; this touches exactly the code that was
 * unreachable.
 */
export function translateImportIneligibleError(
  error: unknown
): WebRouteError | undefined {
  const data = convexErrorData(error);
  if (data?.code !== "IMPORT_INELIGIBLE") return undefined;
  // `resource` is unused on this path — the IMPORT_INELIGIBLE branch returns
  // before any not-found copy — but the option is required, so name the thing
  // the caller was trying to start rather than leaving it meaningless.
  return translateConvexWriteError(error, { resource: "Eval run" });
}

/**
 * The 500s the terminal branch of `translateConvexWriteError` produced, and
 * only those.
 *
 * A timeout or a dead socket can also come back as a 5xx (through
 * `mapRuntimeError`), and a route may throw its own `WebRouteError(500)`; none
 * of those is "the backend refused and said nothing", so none of them may be
 * re-read as a refusal. Membership in this set is the one marker that cannot
 * be produced any other way.
 */
const UNRECOGNIZED_WRITE_FAILURES = new WeakSet<WebRouteError>();

export function translateConvexWriteError(
  error: unknown,
  options: TranslateConvexWriteErrorOptions
): WebRouteError {
  // A route that already decided (a project-scope guard, a bad body) wins.
  if (error instanceof WebRouteError) return error;

  const {
    resource,
    fallbackMessage = `${resource} write rejected by the platform`,
    notFoundMessage = `${resource} not found`,
    preserveNotFoundMessage = false,
    conflictMessage = `${resource} changed since you loaded it.`,
    adminFailureIsForbidden = true,
  } = options;

  const data = convexErrorData(error);
  const code = typeof data?.code === "string" ? data.code : undefined;
  // A blank message is no copy: every branch then uses its own fallback.
  const structuredMessage =
    typeof data?.message === "string" && data.message.trim()
      ? data.message
      : undefined;
  const kind = typeof data?.kind === "string" ? data.kind : undefined;

  // ── The eval tier denial (mcpjam-backend lib/evalPermissions.ts) ─────────
  //
  // `EvalAccessDeniedError` reaches us as
  // `ConvexError({ kind: 'forbidden', action, message })` — with NO `code`
  // field at all. So it matches none of the coded branches below, none of the
  // prose patterns (its message is "Insufficient permissions for <action>:
  // requires <tier>", which the `insufficient .* permissions` pattern does not
  // match — that alternative needs a second space-delimited word between the
  // two), and not the string-data branch either, since its data is an object.
  // It therefore fell all the way to the terminal 500: a deliberate,
  // well-formed refusal reported as our own bug, paged for, and handed to the
  // caller as a generic internal error.
  //
  // 403 rather than the neutral 404 the generic `FORBIDDEN` branch gives, and
  // the backend is explicit about why: "not found" would send a legitimate
  // member hunting for a run sitting in front of them. The same shape comes
  // from the backend's `opaqueRefusal`, raised only where "missing" and "not
  // yours" already leave by the same door, and that answers 403 too (MJ-020,
  // MJ-021) — the backend chose to state those refusals as refusals, and it
  // owns that decision. The project and workspace role helpers do not raise
  // it: they throw a plain `Error`, masked in production, which lands on the
  // terminal 500 (see `translateAddressedConvexWriteError`).
  //
  // No `/admin/i` message test, unlike the generic `FORBIDDEN` branch. That
  // test exists there because the `FORBIDDEN` code also covers membership
  // denials the backend wants hidden; this `kind` is the one it raises when it
  // does not.
  //
  // `adminFailureIsForbidden` is still honored. A route that deliberately
  // HIDES its permission gate (sandbox images, whose gate also guards shared
  // environments) asked for that, and a new branch that overrode the knob
  // would quietly reopen the existence oracle the knob was added to close.
  //
  // Placed before the coded branches for the same reason `FEATURE_UNAVAILABLE`
  // is: it is a recognized refusal that must keep its own status and its own
  // message, and anything downstream would take one or both away.
  if (code === "account_suspended") {
    return new WebRouteError(403, ErrorCode.FORBIDDEN, structuredMessage ?? "Account suspended. Contact support.", { code });
  }
  // The Free plan's native harness trial is used up, so the backend refused
  // to put a client on its native harness. The same FORBIDDEN a refused native
  // turn answers, with the reason a program branches on and the billing page
  // the backend named.
  if (code === NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE) {
    const upgradeUrl = data?.upgradeUrl;
    return new WebRouteError(
      403,
      ErrorCode.FORBIDDEN,
      structuredMessage ??
        "This organization has used its free native harness turns. Upgrade to keep using them.",
      {
        reason: code,
        ...(typeof upgradeUrl === "string" && upgradeUrl ? { upgradeUrl } : {}),
      },
    );
  }
  if (kind === "forbidden") {
    return adminFailureIsForbidden
      ? new WebRouteError(
          403,
          ErrorCode.FORBIDDEN,
          structuredMessage ?? "You do not have permission to do that."
        )
      : new WebRouteError(404, ErrorCode.NOT_FOUND, notFoundMessage);
  }

  const launchRefusal = structuredMessage ? v1EvalLaunchRefusal(code) : undefined;
  if (launchRefusal) {
    const { code, message, details } = launchRefusal;
    return code === ErrorCode.FORBIDDEN && !adminFailureIsForbidden
      ? new WebRouteError(404, ErrorCode.NOT_FOUND, notFoundMessage)
      : new WebRouteError(V1_ERROR_STATUS[code], code, message, details);
  }

  // ── Gate-waiver refusals (mcpjam-backend lib/gateWaivers.ts) ─────────────
  //
  // All five are 400s the CALLER can fix, and every message is customer-facing
  // copy written deliberately — the unscoped-suite one in particular names the
  // condition AND the remedy, because a caller cannot otherwise tell it apart
  // from a permission problem. Forwarded verbatim.
  //
  // Handled explicitly rather than left to fall through: an unrecognized code
  // matches none of the coded branches, and the prose fallbacks below sniff
  // `error.message`, which for a ConvexError is the JSON of its data. That
  // path either loses the message on the terminal 500 or, worse, matches a
  // pattern by accident and answers with the wrong status.
  if (GATE_WAIVER_REFUSAL_CODES.has(code ?? "")) {
    return new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      structuredMessage ?? fallbackMessage
    );
  }

  // ── The CI-owned suite lock (mcpjam-backend lib/evalPermissions.ts) ──────
  //
  // A suite whose configuration lives in a repository — a committed suite file,
  // or SDK ingest — refuses configuration writes from the app and from this
  // API. The v1 routes refuse the predictable case before asking (PLB-238);
  // what reaches here is a refusal the route's copy of the rule did not
  // predict — a marker naming the wrong id, a locked action it does not know
  // — and it lands as the same 409, with the backend's `message` (which can
  // name the mismatched ids) forwarded verbatim.
  //
  // Handled explicitly rather than left to fall through, for the same reason
  // the two branches around it are: an unrecognized code reaches the prose
  // sniffing below, which reads `error.message` — the JSON of a ConvexError's
  // data — and either loses the message on a 500 or matches a pattern by
  // accident and answers with the wrong status.
  //
  // No file-sync hint here: this branch cannot tell which route or kind of
  // suite it serves, so it could suggest `declaredSuiteId` where that never
  // works. The backend's message already says what is wrong; a wrong marker
  // gets one that names both ids.
  if (code === CI_OWNED_SUITE_READ_ONLY_CODE) {
    return ciOwnedSuiteReadOnlyError({ message: structuredMessage });
  }

  // ── Import eligibility (mcpjam-backend lib/evalImportEligibility.ts) ─────
  //
  // A launch refused because an imported case in it cannot run: an
  // approximation with no approval, an approval naming a case the run does not
  // execute, an `unsupported` or `unresolved` case among the selected ones.
  // Every one of them is the caller's to fix — approve it, deselect it, or fix
  // the file — so 400 rather than the terminal 500 an unrecognized code gets.
  //
  // The backend's `message` is customer-facing copy naming the case AND the
  // remedy, and `reason` is the stable code a program branches on. Both are
  // forwarded; nothing else from the payload is, because the rest of it is the
  // backend's internal shape and spreading it would publish whatever it gains
  // next without anybody deciding to.
  //
  // Handled explicitly for the same reason the waiver codes above are: an
  // unrecognized code falls through to prose sniffing over `error.message`,
  // which for a ConvexError is the JSON of its data — so it either loses the
  // message on a 500 or matches a pattern by accident and answers with the
  // wrong status.
  if (code === "IMPORT_INELIGIBLE") {
    const reason = data?.reason;
    return new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      structuredMessage ?? fallbackMessage,
      typeof reason === "string" && reason.length > 0 ? { reason } : undefined
    );
  }

  // A beta feature gate (mcpjam-backend lib/featureGates.ts).
  //
  // Handled BEFORE the generic branches, and given a real 403 with the real
  // message, because the default treatment would be actively misleading: the
  // gate throws a ConvexError whose `code` would otherwise fall through to
  // the FORBIDDEN branch below, which collapses to 404 so a non-member cannot
  // probe for existence. That rule is right for membership and wrong here — a
  // flagged-off customer would be told their own project does not exist,
  // rather than that a feature is not available to them yet.
  //
  // The message is the backend's, forwarded verbatim: it is already
  // customer-facing, already feature-parameterized, and re-writing it here
  // would create a second place to keep that copy correct.
  //
  // `details.code` keeps the reason a program branches on, since the public
  // code is the generic FORBIDDEN, and `details.feature` names the gated
  // feature when the backend sent one. That is the shape the backend's own
  // `/v1` returns for the same refusal, and what the SDK's
  // `isFeatureUnavailable` reads.
  if (code === "FEATURE_UNAVAILABLE") {
    const feature = data?.feature;
    return new WebRouteError(
      403,
      // FORBIDDEN, not FEATURE_NOT_SUPPORTED, and the distinction is not
      // cosmetic: the canonical contract maps FEATURE_NOT_SUPPORTED to **422**
      // (unprocessable content), which describes a malformed request. This is
      // a well-formed request the server refuses to authorize for this
      // organization — 403, exactly what FORBIDDEN means. What makes it safe to
      // reuse the code here is that this branch runs BEFORE the generic
      // FORBIDDEN one, so it keeps the real message and its 403 instead of
      // being collapsed into the neutral 404.
      ErrorCode.FORBIDDEN,
      structuredMessage ??
        "This feature is not available for your organization.",
      {
        code: "FEATURE_UNAVAILABLE",
        ...(typeof feature === "string" && feature ? { feature } : {}),
      },
    );
  }

  // An anonymous guest tried to author something that needs an account
  // (mcpjam-backend lib/signInRequired.ts, REEV-6).
  //
  // Here for the same reason as `FEATURE_UNAVAILABLE` directly above — the
  // generic FORBIDDEN branch would collapse this to a 404 and tell the caller
  // their own project does not exist — but mapped to **401, not 403**. The
  // distinction is the whole point of the backend emitting a separate code:
  // 403 says "you may not do this", which for a guest is wrong and unhelpful,
  // while 401 says "authenticate", which is exactly the remedy and is what a
  // client library will already be wired to act on.
  //
  // Message forwarded verbatim: it names the surface ("Sign in to use
  // Swarms"), and rewriting it here would put that copy in two places.
  if (code === "SIGN_IN_REQUIRED") {
    return new WebRouteError(
      401,
      ErrorCode.UNAUTHORIZED,
      structuredMessage ?? "Sign in to use this feature."
    );
  }

  // ── Baseline selection refusals (mcpjam-backend convex/testSuites.ts) ────
  //
  // `compareTestSuiteRuns` refuses two malformed baseline selections with
  // structured codes. Handled HERE, before the generic branches, for the same
  // reason `FEATURE_UNAVAILABLE` is: an unrecognized code matches none of the
  // `code === "..."` branches below, so it falls past all of them, past the
  // prose sniffing (which only inspects STRING `data`, and these carry an
  // object), and lands on the terminal 500 — where the message is dropped on
  // purpose and the failure is logged as OUR bug. Both of these are the
  // caller's malformed input, so that outcome would be wrong twice: a 500 for
  // a 400, and an on-call page for a usage error.
  //
  // The backend's message is forwarded verbatim because it is already
  // customer-facing and already names which of the two mutually exclusive
  // selectors was the problem — rewriting it here would create a second place
  // to keep that copy correct.
  //
  // NOT to be confused with a baseline that resolved to nothing: an
  // unresolvable SHA is the `baseline_not_found` ENVELOPE status, not a throw,
  // and must keep mapping to 404 + `reason: "BASELINE_NOT_FOUND"` so the CLI
  // reports exit 3 ("we looked and established nothing") rather than a
  // regression nobody observed.
  if (
    code === "EVAL_COMPARE_BASELINE_CONFLICT" ||
    code === "EVAL_COMPARE_BASELINE_INVALID"
  ) {
    return new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      structuredMessage ??
        (code === "EVAL_COMPARE_BASELINE_CONFLICT"
          ? "Pass either a baseline run id or a baseline commit SHA, not both."
          : "The baseline commit SHA must not be blank.")
    );
  }

  // ── Billing gates (mcpjam-backend lib/entitlements.ts) ──────────────────
  //
  // See `billingDetails` below for what travels with them.
  //
  // These arrive as ConvexErrors whose `code` is one of the `billing_*`
  // literals, and without these branches every one of them falls through to
  // the generic 400 at the bottom — a plan limit reported as a malformed
  // request, which tells a caller to fix their input when the input was fine.
  //
  // The split matters as much as the mapping. A DAILY LIMIT is a 429: wait, or
  // stop asking so often. A FEATURE NOT IN THE PLAN is a 403: waiting will
  // never help, and someone has to change the plan. Collapsing them would send
  // a customer who hit today's insight cap to a sales page for a plan they
  // already have — the shared `insightsPerDay` ledger makes that reachable on
  // an ordinary Tuesday, from either the swarms or the user-testing surface.
  // A BURST BRAKE, distinct from the daily cap below. The backend's
  // per-category token buckets (`lib/expensiveWriteRateLimit.ts`) refuse with
  // this code and a measured `retryAfterMs`; without this branch it falls all
  // the way to the terminal 500 — a refusal we deliberately raised, reported
  // as our own bug and paged for. The wait it carries is seconds, not hours:
  // the only correct client response is to retry, which is exactly what the
  // header tells a generic one to do.
  if (code === "rate_limited") {
    const rawRetryAfterMs = (data as Record<string, unknown> | null)
      ?.retryAfterMs;
    const retryAfter = retryAfterFromMs(rawRetryAfterMs);
    // Published only when it is a number we would also put in the header.
    // Copying the raw value through would put `"soon"` or `NaN` on a public
    // 429 while the header correctly omitted it — a caller reading the body
    // for the same answer deserves the same guard.
    const retryAfterMs =
      typeof rawRetryAfterMs === "number" && Number.isFinite(rawRetryAfterMs)
        ? rawRetryAfterMs
        : undefined;
    const error = new WebRouteError(
      429,
      ErrorCode.RATE_LIMITED,
      structuredMessage ?? "Too many requests. Slow down and retry.",
      retryAfterMs !== undefined ? { retryAfterMs } : undefined
    );
    return retryAfter
      ? error.withHeaders({ "Retry-After": retryAfter })
      : error;
  }

  if (code === "billing_limit_reached") {
    const details = billingDetails(data as Record<string, unknown> | null);
    const error = new WebRouteError(
      429,
      ErrorCode.RATE_LIMITED,
      structuredMessage ?? "Plan limit reached.",
      // The backend's payload names the cap, the plan and the upgrade target.
      // Dropping it leaves a caller with "Plan limit reached" and no way to
      // say WHICH limit or what to do about it.
      details
    );
    // A daily cap knows the INSTANT it lifts (UTC midnight), not a duration —
    // so the header is computed here rather than read off the payload. Absent
    // when the backend sent no `resetsAt`, which is the honest answer: a cap
    // with no known reset should not invite a timed retry.
    const retryAfter = retryAfterFromResetsAt(details?.resetsAt);
    return retryAfter
      ? error.withHeaders({ "Retry-After": retryAfter })
      : error;
  }
  if (code === "billing_feature_not_included") {
    return new WebRouteError(
      403,
      ErrorCode.FORBIDDEN,
      structuredMessage ?? "This feature is not included in your plan.",
      billingDetails(data as Record<string, unknown> | null)
    );
  }
  if (code === "ORGANIZATION_SPEND_BUDGET_REACHED") {
    return new WebRouteError(
      429,
      ErrorCode.RATE_LIMITED,
      structuredMessage ?? "This organization's spend budget is reached.",
      billingDetails(data as Record<string, unknown> | null)
    );
  }

  if (code === "CONFLICT") {
    return new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      structuredMessage ?? conflictMessage,
      preconditionDetails(data as Record<string, unknown> | null)
    );
  }
  if (code === "VALIDATION") {
    return new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      structuredMessage ?? fallbackMessage
    );
  }
  if (code === "NOT_FOUND") {
    return new WebRouteError(
      404,
      ErrorCode.NOT_FOUND,
      (preserveNotFoundMessage ? structuredMessage : undefined) ??
        notFoundMessage
    );
  }
  if (code === "FORBIDDEN") {
    if (
      adminFailureIsForbidden &&
      structuredMessage &&
      /admin/i.test(structuredMessage)
    ) {
      return new WebRouteError(403, ErrorCode.FORBIDDEN, structuredMessage);
    }
    return new WebRouteError(404, ErrorCode.NOT_FOUND, notFoundMessage);
  }

  // A mock's run refusal keeps its details, which name the mock to sign in to.
  const mockRunRefusal = backendMockRunRefusal(code, structuredMessage, data);
  if (mockRunRefusal) return mockRunRefusal;

  // ── A structured code with no branch of its own. ─────────────────────────
  //
  // The backend raised `ConvexError({ code, message })` DELIBERATELY: it chose
  // a machine code and wrote a sentence for the caller. Every branch above
  // claims a code it knows; what reaches here is a refusal shipped by the
  // backend that nobody has taught this table about yet — and until this
  // branch existed, that meant the terminal 500 below, which drops the message
  // on purpose and pages the on-call. Production hit exactly that with
  // `ENV_MATERIALIZED_SECRETS_UNSUPPORTED` (mcpjam-backend
  // `convex/journeyRuns.ts`): a launch refusal naming the remedy, delivered to
  // the customer as `INTERNAL_ERROR: Server Error` and discoverable only by
  // tailing `convex logs --prod`.
  //
  // 400, because the caller has something to change: a refusal that carries
  // customer-facing prose is by construction about the request, and a code
  // that deserves a different status (a 409 conflict, a 429 cap) earns an
  // explicit branch above — that is what the branches are for. The generic
  // answer only has to be honest and actionable, not perfectly specific.
  //
  // BOTH fields are required, and both must be non-blank once trimmed. `code`
  // is what marks the throw as deliberate; `message` is the only prose allowed
  // out, because a ConvexError's `error.message` is the JSON of its data
  // wrapped in Convex's own framing — request ids, function names,
  // argument-validator output with the arguments in it. Nothing here reads
  // `error.message`, so an unstructured throw cannot reach a caller through
  // this branch: it falls to the 500 below, exactly as before. A blank
  // `message` would answer 400 with an empty sentence and swallow the log
  // that says nobody understood the failure, so it is not eligible either —
  // the same gate `translateStructuredConvexRefusal` applies at the boundary,
  // which is what keeps the two entry points from disagreeing about the same
  // payload.
  //
  // ── ORDERING: ahead of the prose fallbacks, behind every coded branch. ───
  //
  // Behind the coded branches because those are canonical: a billing cap is a
  // 429 and a precondition failure is a 409, and a generic 400 in front of
  // them would flatten both.
  //
  // AHEAD of the prose fallbacks because those sniff `error.message`, which
  // for a `ConvexError` is Convex's framing wrapped around the JSON of its
  // data — the backend's own `message` INCLUDED. So a deliberate refusal that
  // happens to say "not found", "already exists" or "timed out" in its
  // customer copy matched a prose pattern on the strength of its own prose,
  // and answered 404/409/503 with the route's generic noun, dropping both the
  // message and `details.code`. The same hazard is why `FEATURE_UNAVAILABLE`,
  // the gate-waiver codes and `IMPORT_INELIGIBLE` are all handled above the
  // prose block rather than left to fall into it; this is that rule applied
  // to the codes we have not enumerated yet, which is exactly the population
  // that cannot get an explicit branch in advance.
  //
  // Nothing that reached the prose block WITHOUT `{ code, message }` moves:
  // an uncoded ConvexError, a string-data refusal, a dead socket and a
  // validator rejection all still fall through to the same branches in the
  // same order.
  if (code?.trim() && structuredMessage?.trim()) {
    // The unclassified refusal stays VISIBLE. The terminal 500 below used to
    // be where a never-before-seen code showed up, and its log is how we
    // would learn a code deserves a branch of its own; answering 400 takes it
    // out of the 5xx monitors, so the discovery signal has to be replaced
    // rather than dropped. `logger.warn` is Axiom-only — it deliberately does
    // NOT capture to Sentry — so this is a queryable record, not a page, which
    // is the right weight for a refusal that IS being answered correctly.
    logger.warn(`[v1.convexWrite] unclassified ${resource} structured refusal`, {
      resource,
      code: code.trim(),
      detail: redactForLog(error),
    });
    // `code` travels in `details` rather than as the public error code: the v1
    // union is CLOSED (see `contract.ts`), so a backend code that is not in
    // `INTERNAL_TO_V1_CODE` has no public member to become. `details.code` is
    // the same channel `translateResolveError` (environments.ts) and the
    // registry install family already publish theirs on.
    return new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      structuredMessage.trim(),
      { code: code.trim() },
    );
  }

  // ── Mixed-version fallbacks: a deployment that still throws prose. ────────
  const raw = error instanceof Error ? error.message : String(error);
  if (/already exists|name conflict|duplicate/i.test(raw)) {
    return new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      cleanConvexMessage(error)
    );
  }
  if (/not found|unauthorized|not a member/i.test(raw)) {
    return new WebRouteError(404, ErrorCode.NOT_FOUND, notFoundMessage);
  }
  if (
    /requires admin|only .* admins|insufficient .* permissions|cannot manage/i.test(
      raw
    )
  ) {
    return adminFailureIsForbidden
      ? new WebRouteError(403, ErrorCode.FORBIDDEN, cleanConvexMessage(error))
      : new WebRouteError(404, ErrorCode.NOT_FOUND, notFoundMessage);
  }
  if (
    /timed out|timeout|fetch failed|network|ECONNRESET|ECONNREFUSED|ENOTFOUND|socket hang up/i.test(
      raw
    )
  ) {
    return mapRuntimeError(error);
  }

  // ── A DELIBERATE prose refusal keeps its 400 and its message. ────────────
  //
  // The backend's mutations throw `new ConvexError('A journey needs a goal')`
  // — string data, no `{code}` — as their ordinary user-facing refusals, and
  // `ConvexError` data is the one thing Convex's production redaction
  // preserves, which is exactly why the backend puts customer copy there. So
  // string data IS the recognition: someone chose this message for the
  // caller. Routing these into the 500 below would page the on-call every
  // time a user submits a journey with no goal, and hand that user a generic
  // error in place of the sentence written to help them. The structured
  // branches above stay first so a string that happens to say "not found"
  // still cannot bypass the coded mappings — this branch only sees errors no
  // prose pattern claimed.
  const proseData = (error as { data?: unknown } | null)?.data;
  if (typeof proseData === "string" && proseData.trim().length > 0) {
    return new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      proseData.trim()
    );
  }

  // ── Nothing recognized it. That is OUR bug, and it answers 500. ──────────
  //
  // This used to be a 400 VALIDATION_ERROR carrying Convex's prose, which got
  // the reporting exactly backwards. Every branch above is a recognized
  // outcome: a structured `ConvexError` code, string-data prose the backend
  // wrote for the caller, or one of the prose shapes a mixed-version
  // deployment still throws. An error that matches NONE of them is a write
  // path we do not understand — a mutation throwing a new code, a renamed or
  // undeployed function, a broken deploy — and none of those are the
  // caller's malformed input.
  //
  // Reporting them as 400 was invisible twice over: no 5xx monitor counts a
  // 400, and this function had no logger at all, so a wholly broken write path
  // could answer "your request was invalid" to every caller and emit nothing
  // anywhere. 500 puts it back in the range the monitors watch, and the log
  // line below is what names it once it is there.
  //
  // The message stops being forwarded for the same reason the read translator
  // never forwards its upstream text: it is written for us, it can carry
  // function names, argument-validator output with the arguments in it, and
  // request ids — a free read of our internals for anyone who can reach the
  // route. The detail goes to the log; the caller gets the route's own copy.
  // `logger.warn`, NOT `logger.error`, and the difference is one Sentry event
  // rather than two. Every caller THROWS the `WebRouteError` this returns, so
  // `v1OnError` maps it — 500 + INTERNAL_ERROR, exactly what the
  // `mcpjam_internal` boundary promotes — and captures it there. A
  // `logger.error` here would capture a *different* object (the redacted
  // Error) which carries no stamp of its own, so the same failure would arrive
  // in Sentry twice, under two fingerprints. This log is the Axiom record; the
  // capture belongs to the envelope that owns the boundary declaration.
  //
  // The detail goes under `detail`, not `message`: `ingestToAxiom` spreads the
  // context and THEN sets `message` from its first argument, so a `message`
  // key here would be silently overwritten and the diagnosis lost.
  logger.warn(`[v1.convexWrite] unrecognized ${resource} write failure`, {
    resource,
    detail: redactForLog(error),
  });
  const unrecognized = new WebRouteError(
    500,
    ErrorCode.INTERNAL_ERROR,
    fallbackMessage
  );
  UNRECOGNIZED_WRITE_FAILURES.add(unrecognized);
  return unrecognized;
}

/**
 * `translateConvexWriteError` for a write addressed at ONE resource the
 * caller could also read — `PATCH`/`DELETE` on `/servers/:serverId`.
 *
 * A production deployment masks a plain backend throw to `Server Error`, and
 * the backend's "not found" and role-check refusals on these paths are plain
 * throws. So an update or delete of a resource in a project the caller does
 * not belong to, and one of an id that does not exist, both arrive here with
 * nothing to classify and fall to the terminal 500.
 *
 * Only on that branch, `isVisible` is asked whether the caller can see the
 * resource at all, using the same read a `GET` of it answers from:
 *
 *   - not visible → the same 404 the `GET` gives. One answer for "missing"
 *     and "not yours", so it confirms nothing the read does not;
 *   - visible → the 500 stands. The caller can see the thing and the write
 *     still failed, so the failure is ours, and it stays in the 5xx range the
 *     monitors watch;
 *   - the lookup itself fails → the 500 stands, rather than guessing.
 *
 * Every classified outcome — a coded refusal, `kind: 'forbidden'`, a timeout
 * — is returned exactly as `translateConvexWriteError` gave it, without the
 * extra read.
 */
export async function translateAddressedConvexWriteError(
  error: unknown,
  options: TranslateConvexWriteErrorOptions,
  isVisible: () => Promise<boolean>
): Promise<WebRouteError> {
  const translated = translateConvexWriteError(error, options);
  if (!UNRECOGNIZED_WRITE_FAILURES.has(translated)) return translated;
  let visible: boolean;
  try {
    visible = await isVisible();
  } catch {
    return translated;
  }
  if (visible) return translated;
  return new WebRouteError(
    404,
    ErrorCode.NOT_FOUND,
    options.notFoundMessage ?? `${options.resource} not found`
  );
}

/**
 * A DELIBERATELY structured Convex refusal, translated — or `undefined` for
 * anything else. The v1 ERROR BOUNDARY's view of the table above.
 *
 * Twenty-odd write routes call `translateConvexWriteError` themselves. The
 * ones that do not — the eval-run launch is the one that cost an hour of
 * production debugging — let a `ConvexError` escape to `v1OnError`, where the
 * runtime classifier has nothing to key on and answers
 * `500 INTERNAL_ERROR: Server Error`. The backend had already done the work:
 * a machine code, and a sentence naming the remedy. Only the last hop threw it
 * away.
 *
 * The gate is `{ code, message }` both being non-empty strings, and that is
 * the whole safety argument:
 *
 *   - a `ConvexError` is not an accident — the backend imported a class and
 *     handed it an object;
 *   - a `code` on it is a machine contract someone wrote down;
 *   - a `message` on it is prose written FOR the caller (Convex's production
 *     redaction preserves `ConvexError` data and nothing else, which is why
 *     the backend puts customer copy there).
 *
 * The one other shape admitted is `kind: 'forbidden'`, the backend's
 * authorization refusal, which carries no `code`: it is just as deliberate, and
 * its only copy is the optional `message` the backend chose to send.
 *
 * Anything without both — a `TypeError`, a dead socket, a Convex validator
 * rejection, a plain `throw new Error(...)` whose text may name our internals
 * — returns `undefined` here and keeps its opaque 500. This function never
 * reads `error.message`.
 *
 * Copy is deliberately GENERIC: at the boundary there is no route to say which
 * noun was addressed, so a 404 reads "Not found" rather than borrowing a wrong
 * one. A route that wants better copy calls the translator directly and gets
 * its own `resource`.
 */
export function translateStructuredConvexRefusal(
  error: unknown,
): WebRouteError | undefined {
  // A route that already decided owns the answer; the boundary maps it as-is.
  if (error instanceof WebRouteError) return undefined;
  const data = convexErrorData(error);
  const code = typeof data?.code === "string" ? data.code.trim() : "";
  const message = typeof data?.message === "string" ? data.message.trim() : "";
  // `kind: 'forbidden'` is the backend's authorization refusal, and it carries
  // no `code` — without this it would reach the caller as a 500 from every
  // route that does not translate its own writes (MJ-020, MJ-021).
  const forbidden = data?.kind === "forbidden";
  if (!forbidden && (!code || !message)) return undefined;
  return translateConvexWriteError(error, {
    resource: "Resource",
    fallbackMessage: "The platform refused this request.",
    notFoundMessage: "Not found",
    conflictMessage: "This resource changed since you loaded it.",
  });
}
