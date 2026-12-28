import { looksLikeErrorPage } from "./error-page.js";
/**
 * Turning a swarm attempt's raw failure into something a developer can act on.
 *
 * `journeyRunAttempts.errorMessage` is specified as "a capped +
 * credential-redacted human string. Never a raw provider payload" — but the
 * runner was storing the thrown `SwarmAgentError.message` verbatim, which looks
 * like this:
 *
 *   swarm-agent https://<deployment>.convex.site/journey-execution/
 *   persona-next-turn failed (429): {"ok":false,"code":"user_rate_limit",
 *   "error":"Daily MCPJam model limit reached. Use BYOK or try again
 *   tomorrow.","retryAfter":9259503,"details":"Try again in 155 minutes."}
 *
 * Everything a user needs is in there, and none of it is readable. Worse, the
 * URL embeds the deployment name, which is exactly the kind of internal detail
 * the field contract exists to keep out.
 *
 * This module is the ONE implementation, shared by both sides:
 *  - the runner calls it BEFORE reporting, so stored rows are clean going
 *    forward (sanitize at the producer);
 *  - the UI calls it when RENDERING, so rows already written in the old format
 *    still read well without a backfill.
 *
 * Idempotent by construction: an already-clean string parses to itself.
 */
import {
  isRerunnableXaaFailure,
  isXaaConnectFailureReason,
  XaaConnectFailureReason,
} from "./xaa-connect-failure.js";
import {
  AI_RETRYABLE_REFUSAL_CODES,
  isOrgKeyPolicyRefusalCode,
} from "./ai-execution-refusal.js";
import { describeAiRefusal } from "./ai-refusal-copy.js";
import {
  formatCreditRecovery,
  parseCreditRecovery,
  type CreditRecovery,
} from "@mcpjam/sdk/contract";
import {
  describeMcpQueueWait,
  isMcpQueueWaitExhausted,
  MCP_QUEUE_WAIT_EXHAUSTED_CODE,
} from "./mcp-queue-wait.js";

/** Matches the `SwarmAgentError` message envelope the runner throws. */
const AGENT_ERROR_ENVELOPE =
  /^(?:swarm-agent\s+\S+\s+failed\s+\((\d{3})\):|Backend stream error:\s*(\d{3}))\s*/i;

/** Belt-and-braces: never let a URL reach a stored/rendered message. */
const URL_PATTERN = /https?:\/\/\S+/g;

/**
 * The detail `drainAssistantTurn` appends to an engine error:
 * "<message> (provider_error)", "<message> (user_rate_limit, HTTP 429)" or
 * "<message> (HTTP 502)". The code must contain an underscore so an ordinary
 * trailing parenthetical like "(timeout)" stays part of the sentence.
 *
 * Anchored at the "(" with no leading `\s*`: that prefix is retried from every
 * position in a whitespace run, which is quadratic on a long raw error. The
 * space left before the match is trimmed by `scrub`.
 */
const ENGINE_DETAIL_SUFFIX =
  /\((?:([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?:, HTTP (\d{3}))?|HTTP (\d{3}))\)$/;

/**
 * The AI SDK's `NoSuchToolError` text, as it arrives inside an empty-step
 * failure: the model called a tool name the host never offered. The raw form
 * buries this behind "Backend step returned no content" and a truncated list
 * of every available tool.
 */
const UNAVAILABLE_TOOL_CALL = /Model tried to call unavailable tool '([^']+)'/;
const STORED_UNAVAILABLE_TOOL_CALL =
  /^The model called `([^`]+)`, which was unavailable in this step\.$/;

export const SPEND_REFUSAL_REASONS = [
  "holds_committed",
  "wallet_locked",
  "budget_reached",
  "allowance_exhausted",
  "admission_invalid",
  "insufficient_for_request",
  "auto_topup_declined",
] as const;

/**
 * The backend's sentence for a `holds_committed` refusal
 * (`buildSpendRefusalBody` in the backend's `convex/lib/spendRefusal.ts`):
 * "MCPJam model limit reached for the moment: 2 in-flight request(s) hold the
 * remaining credits and release them as they finish."
 *
 * A stored attempt row keeps that sentence and the generic `user_rate_limit`
 * code, but not the `refusalReason`, so on a row the sentence is the only
 * signal left that the credits were HELD rather than spent. Anchored on the
 * backend's own words: "in-flight" alone turns up in unrelated text.
 */
const HOLDS_COMMITTED_SENTENCE =
  /MCPJam model limit reached for the moment\b|in-flight request\(s\) hold the remaining credits/i;

/**
 * The whole held-credits sentence, for taking it OUT of a text so what is left
 * can be read for anything else the text says.
 */
const HOLDS_COMMITTED_SENTENCE_TEXT =
  /MCPJam model limit reached for the moment\b[^.]*\.?|in-flight request\(s\) hold the remaining credits[^.]*\.?/gi;

/** `text` without the backend's held-credits sentence. */
export function withoutHeldCreditsSentence(text: string): string {
  return text.replace(HOLDS_COMMITTED_SENTENCE_TEXT, " ");
}

/** An exhaustion in MCPJam's own words, which no vendor's limit uses. */
const MCPJAM_EXHAUSTION_PHRASES: readonly RegExp[] = [
  /mcpjam[\w\s-]{0,40}model limit/i,
  /\b(?:daily|monthly) (?:MCPJam )?credit limit reached\b/i,
  /\bThis request needs about \d+ MCPJam credits\b/i,
];

/**
 * What an exhaustion SAYS, in words. Kept apart from the codes because the
 * codes also ride a hold (`user_rate_limit` is the generic code for both), so
 * only these phrases can tell a text that also states an exhaustion from a text
 * that is only a hold.
 */
export const EXHAUSTION_PHRASES: readonly RegExp[] = [
  ...MCPJAM_EXHAUSTION_PHRASES,
  /\b(?:out of (?:MCPJam )?credits|insufficient credits|credits? (?:balance )?(?:exhausted|depleted)|credit limit (?:was )?(?:reached|exceeded))\b/i,
];

/**
 * MCPJam's own credit and spend refusals in its own words, codes aside: what
 * tells MCPJam's limit from a vendor's that words its own limits alike.
 */
export const MCPJAM_LIMIT_PHRASES: readonly RegExp[] = [
  ...MCPJAM_EXHAUSTION_PHRASES,
  /\bout of MCPJam credits\b/i,
  /\bspend budget (?:is )?reached\b/i,
];

/**
 * The exhaustion codes that never ride a hold. A hold answers with the generic
 * `user_rate_limit` (`buildSpendRefusalBody`), so that one says nothing next to
 * the sentence; these three do.
 */
const EXHAUSTION_ONLY_CODES =
  /\b(?:org_rate_limit|billing_limit_reached)\b/i;

/**
 * Does this text state an exhaustion once the held-credits sentence is taken
 * out of it? The sentence is a hold; what is left may not be.
 */
export function statesExhaustion(text: string): boolean {
  const rest = withoutHeldCreditsSentence(text);
  return (
    EXHAUSTION_PHRASES.some((phrase) => phrase.test(rest)) ||
    EXHAUSTION_ONLY_CODES.test(rest)
  );
}

/**
 * Codes that name a refusal other than a hold. A hold answers with the generic
 * `user_rate_limit` (not here); a flattened message has no code at all, and a
 * stored row can carry the runner's own generic code (`rate_limited`,
 * `session_failed`) when the backend's was lost. None of those rules a hold
 * out. These do: a locked wallet answers `wallet_locked` with the same
 * sentence, and the rest are an exhaustion in their own right or a limit no
 * purchase of credits lifts.
 */
const NON_HOLD_CODES: ReadonlySet<string> = new Set([
  "wallet_locked",
  "spend_budget_reached",
  "organization_spend_budget_reached",
  "platform_free_budget_exhausted",
  "platform_capacity",
  "account_suspended",
  "agent_turn_limit",
  "agent_billing_rejected",
  "mcpjam_rate_limit",
  "org_rate_limit",
  "billing_limit_reached",
]);

/** The code names a refusal other than a hold; see {@link NON_HOLD_CODES}. */
export function namesAnotherRefusal(code?: string | null): boolean {
  return !!code && NON_HOLD_CODES.has(code.toLowerCase());
}

/**
 * `holds_committed`: other in-flight requests hold the last credits and
 * release them as they finish.
 *
 * This is the one reading of a hold: the card, the retry, the describer and the
 * dialog all come through it (the dialog by way of `isHoldRefusal`, which reads
 * a refusal's fields and calls this).
 *
 * - A code that names a different refusal rules it out first (see
 *   {@link namesAnotherRefusal}): a locked wallet answers `wallet_locked` with
 *   the same sentence, and can carry the structured reason too.
 * - A structured `refusalReason` is the backend's own verdict and decides alone:
 *   the sentence is only a fallback for a stored attempt row, which keeps the
 *   sentence and loses the reason. Reading the sentence first would let a
 *   refusal that quotes one (or aggregates several) outvote its own reason.
 * - The sentence is anchored on the backend's own words, and a text that also
 *   states an exhaustion is an exhaustion: the hold must not hide it.
 *
 * Split from {@link isTransientSpendRefusal} because a hold and a busy
 * reservation are both waits but read differently to the user: a hold is about
 * credits, a busy reservation is not.
 */
export function isHeldCreditsRefusal(
  code?: string | null,
  refusalReason?: string | null,
  message?: string | null,
): boolean {
  if (namesAnotherRefusal(code)) return false;
  if (refusalReason) return refusalReason === "holds_committed";
  return (
    !!message &&
    HOLDS_COMMITTED_SENTENCE.test(message) &&
    !statesExhaustion(message)
  );
}

/**
 * The backend's sentence when a declined card paused auto-reload
 * (`buildSpendRefusalBody`). A stored attempt row keeps it and loses the
 * `refusalReason`, as with a hold.
 */
const DECLINED_CARD_SENTENCE =
  /\bcard was declined, so auto-reload is paused\b/i;

/**
 * The backend's sentence as a text's own opening, not quoted later in it: how
 * a plain-text error that is only the refusal's words is told apart from
 * another error that cites one.
 */
export function opensWithDeclinedCardSentence(text: string): boolean {
  const match = DECLINED_CARD_SENTENCE.exec(text);
  return !!match && /^\s*(?:your\s+)?$/i.test(text.slice(0, match.index));
}

/** `auto_topup_declined`: the card that refills the credits was declined. */
export function isDeclinedCardRefusal(
  refusalReason?: string | null,
  message?: string | null,
): boolean {
  if (refusalReason) return refusalReason === "auto_topup_declined";
  return !!message && DECLINED_CARD_SENTENCE.test(message);
}

/**
 * `spending_reservation_busy` (503): MCPJam's own reservation lost its
 * concurrency race on every retry and committed nothing, so the model was not
 * called, so asking again is safe (`runSpendingReservationWithOccRetry` in the
 * backend's `convex/lib/occRetry.ts`).
 *
 * A wait on MCPJam's side: no provider throttled anything and no purchase
 * helps, so a surface must not call it either.
 */
export function isBusyReservation(code?: string | null): boolean {
  return code === "spending_reservation_busy";
}

/** The sentence MCPJam words a busy reservation with. */
export const BUSY_RESERVATION_MESSAGE =
  "MCPJam is temporarily busy reserving spending capacity. Retry this attempt.";

/**
 * The busy reservation's own sentences: the backend's ("could not reserve
 * spending capacity because ...", and its older "spend capacity" and "MCPJam
 * is temporarily busy" wordings) and the one {@link humanizeSwarmAttemptError}
 * words it with. All of them say MCPJam is the one waiting.
 */
const BUSY_RESERVATION_SENTENCE =
  /\bcould not reserve (?:spend|spending) capacity\b|\bMCPJam is temporarily busy\b|\btemporarily busy reserving spending capacity\b/i;

/**
 * A busy reservation by its code, or by its own sentence when the code was
 * lost: a live event carries only the humanized message, and a stored row can
 * carry the runner's generic code (or, from before the runner kept the busy
 * code, the credit denial) beside it. The same fallback a hold has.
 *
 * A code that names a different refusal rules the sentence out, and a text
 * that also states an exhaustion is an exhaustion.
 */
export function isBusyReservationRefusal(
  code?: string | null,
  message?: string | null,
): boolean {
  if (isBusyReservation(code)) return true;
  return (
    !!message &&
    !namesAnotherRefusal(code) &&
    BUSY_RESERVATION_SENTENCE.test(message) &&
    !statesExhaustion(message)
  );
}

/**
 * A refusal that lifts in seconds on its own: a wait, never an exhausted
 * wallet.
 *
 * - `holds_committed`: see {@link isHeldCreditsRefusal}.
 * - A busy reservation: see {@link isBusyReservation}.
 */
export function isTransientSpendRefusal(
  code?: string | null,
  refusalReason?: string | null,
  message?: string | null,
): boolean {
  return (
    isBusyReservation(code) ||
    isHeldCreditsRefusal(code, refusalReason, message)
  );
}

export const MAX_ATTEMPT_ERROR_CHARS = 500;
const COULD_NOT_RUN = "The session could not run.";

export type SwarmAttemptErrorInfo = {
  /** Cleaned error text. Always non-empty. */
  message: string;
  /** The humanizer supplied the wording itself. */
  hasUserFacingMessage?: true;
  /**
   * The failure is a handshake to re-run, not a breakage to investigate (an
   * expired sign-in in front of an XAA-protected server). Surfaces use it to
   * pick a calm treatment: red is for what the user must go and fix.
   */
  rerunnable?: boolean;
  /** Machine tag from the provider envelope, when it carried one. */
  code?: string;
  /** Milliseconds until the limit resets, when known. */
  retryAfterMs?: number;
  /** The user can lift this themselves by purchasing credit. */
  canTopUp?: boolean;
  refusalReason?: string;
  isRetryable?: boolean;
  outstandingHolds?: number;
  /** HTTP status from the failing call, when the envelope carried one. */
  httpStatus?: number;
  /**
   * MCPJam's structured credit recovery, when the refusal carried one. The
   * prose scrubber strips the link from {@link message}, so this is where the
   * link survives for a surface that renders the step as an action.
   */
  recovery?: CreditRecovery;
};

/**
 * The JSON object an error string wraps. Error envelopes often prefix the
 * response body with a URL and a status, so this starts at the first `{`.
 */
export function parseJsonEnvelope(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    const parsed: unknown = JSON.parse(text.slice(start));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  return trimmed.startsWith("{") ? parseJsonEnvelope(trimmed) : null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * A colon that introduced a URL goes with it, and the sentence's own closing
 * punctuation stays: the backend's credit refusal reads "Upgrade to Pro to
 * keep going: <url>. BYOK …", which scrubbed to "keep going: BYOK …".
 */
const INTRODUCED_URL_PATTERN = /:\s*https?:\/\/\S+?([.,;]?)(?=\s|$)/g;

function scrub(text: string): string {
  return text
    .replace(INTRODUCED_URL_PATTERN, "$1")
    .replace(URL_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The length a row stores, without a space left where the cut fell. */
const capped = (text: string): string =>
  text.slice(0, MAX_ATTEMPT_ERROR_CHARS).trim();

/**
 * Compose the sentence. `error` is the headline ("Daily MCPJam model limit
 * reached…"); `details` is the actionable remainder ("Try again in 155
 * minutes."). Joined only when `details` adds something the headline doesn't
 * already say, so we never emit "…try again tomorrow. Try again in 155
 * minutes." as one breath.
 */
function compose(headline: string, details?: string): string {
  if (!details) return headline;
  if (headline.toLowerCase().includes(details.toLowerCase())) return headline;
  const separator = /[.!?]$/.test(headline) ? " " : ". ";
  return `${headline}${separator}${details}`;
}

/**
 * Cloud-sandbox failure codes (`journeyRunAttempts.errorCode`, written by the
 * runner's sandbox path) → user-facing sentences. Framed around "MCPJam
 * cloud" because the stored messages talk about data planes and control
 * planes — accurate for operators, opaque for the person whose swarm just
 * didn't run. Keyed by the exact literals the runner reports
 * (`swarm-runner.ts` / `swarm-sandbox.ts`).
 */
const SANDBOX_ERROR_CODE_MESSAGES: Record<string, string> = {
  sandbox_unavailable:
    "This session needed an MCPJam cloud sandbox for its computer commands, but this inspector can't run cloud sandboxes — the session could not execute commands.",
  sandbox_at_capacity:
    "MCPJam cloud is at capacity right now — try the run again in a few minutes.",
  sandbox_error:
    "The cloud sandbox for this session hit an error while starting — try the run again.",
};

/**
 * Connect-time XAA failure reasons (`journeyRunAttempts.errorCode`, written by
 * the runner from the thrown route error's `details.reason`) → the sentence to
 * show if the row somehow carries no message. The server already writes a
 * server-named, one-action sentence for these, so the stored message WINS —
 * these are the floor, not a replacement, and they exist because "The session
 * failed for an unknown reason" is the one thing a swarm must never say about
 * an authorization handshake it can name.
 */
const XAA_REASON_FALLBACK_MESSAGES: Record<XaaConnectFailureReason, string> = {
  [XaaConnectFailureReason.REAUTH_REQUIRED]:
    "Your sign-in expired before this server's enterprise access token could be issued — sign in again, then re-run.",
  [XaaConnectFailureReason.AUTHORIZATION_SERVER_UNKNOWN]:
    "MCPJam couldn't find the authorization server protecting this server — set its issuer in the server's auth settings.",
  [XaaConnectFailureReason.NOT_SUPPORTED_HERE]:
    "This server's enterprise authorization mode can't run on this deployment — use pre-registered credentials in the server's auth settings.",
  [XaaConnectFailureReason.AUTHORIZATION_REJECTED]:
    "The authorization server rejected MCPJam's access request. Check the server's auth settings.",
  [XaaConnectFailureReason.CONFIGURATION_INVALID]:
    "This server isn't fully configured for enterprise-managed authorization — finish its XAA settings, or set an explicit auth method.",
  [XaaConnectFailureReason.HANDSHAKE_FAILED]:
    "This server couldn't complete its enterprise authorization handshake — try again, and check its auth settings if it keeps failing.",
};

/**
 * A refusal by the organization's AI-key policy ("Use your keys for all AI
 * features"), in plain words. The backend's own sentence is written for the
 * request, not for the person reading a session row, and a configuration
 * refusal must read as one — "add or configure an organization provider",
 * never a wait or a credit problem — so the shared copy wins. Member
 * audience: the row is read by whoever opens the run, and the member copy
 * points at an admin rather than at settings the reader may not have.
 *
 * `isRetryable` is the policy's own verdict: only the two transient refusals
 * lift on their own; every configuration refusal stops retrying.
 */
function orgKeyPolicyRefusalInfo(
  code: string,
  httpStatus?: number,
): SwarmAttemptErrorInfo {
  const normalized = code.trim().toLowerCase();
  return {
    code: normalized,
    message: describeAiRefusal(normalized, "member").body,
    isRetryable: AI_RETRYABLE_REFUSAL_CODES.has(normalized),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
  };
}

/**
 * Extract a clean message + structured hints from whatever the runner caught.
 *
 * Never throws and never returns an empty message — an unparseable input is
 * scrubbed and passed through, because a slightly ugly real error beats a
 * confident "Unknown error".
 *
 * `errorCode` is the attempt row's structured code, when the caller has one.
 * A recognized sandbox code wins over the stored message: those messages are
 * operator-framed ("not configured to provision disposable sandboxes"), and
 * the code says precisely what a user can act on.
 */
export function humanizeSwarmAttemptError(
  raw: string | undefined | null,
  errorCode?: string | null,
): SwarmAttemptErrorInfo {
  if (errorCode === "stale_runner") {
    return {
      code: errorCode,
      hasUserFacingMessage: true,
      message:
        "The runner stopped reporting progress, so this run was marked interrupted. Sessions may have run before the interruption; inspect their saved traces. The reason contact was lost was not recorded.",
    };
  }
  if (errorCode === "persona_approval_unavailable") {
    return {
      code: errorCode,
      hasUserFacingMessage: true,
      message:
        "Swarms can't answer this client's tool approval prompts for your account yet. Turn off Require tool approval for this client, then run the swarm again.",
    };
  }
  if (errorCode && isOrgKeyPolicyRefusalCode(errorCode)) {
    return orgKeyPolicyRefusalInfo(errorCode);
  }
  const sandboxMessage = errorCode
    ? SANDBOX_ERROR_CODE_MESSAGES[errorCode]
    : undefined;
  if (sandboxMessage && errorCode) {
    return {
      message: sandboxMessage,
      code: errorCode,
      hasUserFacingMessage: true,
    };
  }
  const input = (raw ?? "").trim();
  if (
    /Harness session \S+ has an unfinished turn and must be continued before accepting a new prompt\./.test(
      input,
    )
  ) {
    return {
      code: "unfinished_turn",
      message: capped(scrub(input)),
    };
  }
  if (errorCode === "spending_reservation_busy") {
    return {
      code: errorCode,
      hasUserFacingMessage: true,
      message: BUSY_RESERVATION_MESSAGE,
    };
  }
  // Older backend failures were truncated JSON envelopes. Recognize this
  // specific reservation conflict even when the JSON can no longer be parsed.
  if (
    input.includes("streamSpendingReservations") &&
    input.includes("changed while this mutation was being run")
  ) {
    return {
      code: "spending_reservation_busy",
      hasUserFacingMessage: true,
      message:
        "MCPJam could not reserve spending capacity because concurrent requests kept changing it. This is an internal execution failure. Retry this attempt.",
    };
  }
  if (
    errorCode === MCP_QUEUE_WAIT_EXHAUSTED_CODE ||
    isMcpQueueWaitExhausted(input)
  ) {
    return {
      code: MCP_QUEUE_WAIT_EXHAUSTED_CODE,
      hasUserFacingMessage: true,
      message: describeMcpQueueWait(input).message,
    };
  }
  if (isXaaConnectFailureReason(errorCode)) {
    return {
      message: capped(scrub(input) || XAA_REASON_FALLBACK_MESSAGES[errorCode]),
      code: errorCode,
      ...(isRerunnableXaaFailure(errorCode) ? { rerunnable: true } : {}),
    };
  }
  if (!input) return { message: "The session failed for an unknown reason." };

  // The runner stores the humanized sentence on failed attempts.
  const unavailableTool =
    UNAVAILABLE_TOOL_CALL.exec(input)?.[1] ??
    STORED_UNAVAILABLE_TOOL_CALL.exec(input)?.[1];
  if (unavailableTool !== undefined) {
    // The runner stores `info.code` when it has no reason of its own, so keep
    // the engine's "(provider_empty_response)" suffix code rather than drop it.
    const suffix = ENGINE_DETAIL_SUFFIX.exec(input);
    const code = errorCode ?? suffix?.[1];
    const envelope = AGENT_ERROR_ENVELOPE.exec(input);
    const status =
      envelope?.[1] ?? envelope?.[2] ?? suffix?.[2] ?? suffix?.[3];
    const toolName = scrub(unavailableTool) || "a tool";
    return {
      hasUserFacingMessage: true,
      message: capped(
        `The model called \`${toolName}\`, which was unavailable in this step.`,
      ),
      ...(code ? { code } : {}),
      ...(status ? { httpStatus: Number(status) } : {}),
    };
  }

  let body = input;
  let httpStatus: number | undefined;

  const envelope = AGENT_ERROR_ENVELOPE.exec(input);
  if (envelope) {
    httpStatus = Number(envelope[1] ?? envelope[2]);
    body = input.slice(envelope[0].length).trim();
  }

  if (looksLikeErrorPage(body)) {
    return {
      code: "upstream_error_page",
      hasUserFacingMessage: true,
      message: `The request was answered with an HTML error page instead of a response${
        httpStatus ? ` (HTTP ${httpStatus})` : ""
      }. This usually means a proxy or CDN blocked it.`,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
    };
  }
  const parsed = parseJsonObject(body);
  if (!parsed) {
    const detail = ENGINE_DETAIL_SUFFIX.exec(body);
    const engineCode = detail?.[1];
    if (detail) {
      body = body.slice(0, detail.index);
      const status = detail[2] ?? detail[3];
      if (status && httpStatus === undefined) httpStatus = Number(status);
    }
    if (engineCode && isOrgKeyPolicyRefusalCode(engineCode)) {
      return orgKeyPolicyRefusalInfo(engineCode, httpStatus);
    }
    const stripped = scrub(body);
    // `scrub(input)` rescues an envelope that consumed the whole string. Past a
    // stripped suffix the raw input only holds that suffix again, and a
    // remainder with no letters or digits (a lone ".") says nothing either.
    const cleaned = detail
      ? /[\p{L}\p{N}]/u.test(stripped)
        ? stripped
        : ""
      : stripped || scrub(input);
    return {
      message: capped(cleaned || "The session failed for an unknown reason."),
      ...(engineCode ? { code: engineCode } : {}),
      ...(httpStatus !== undefined ? { httpStatus } : {}),
    };
  }

  const headline =
    str(parsed.error) ?? str(parsed.message) ?? COULD_NOT_RUN;
  const code = str(parsed.code);
  if (code && isOrgKeyPolicyRefusalCode(code)) {
    return orgKeyPolicyRefusalInfo(code, httpStatus);
  }
  // `provider_not_allowlisted` carries the gateway's own instruction to its
  // account owner ("Update your Provider Allowlist settings…") in `details`.
  // That is MCPJam's setting, not the reader's; the headline already names
  // the provider and the fix, so the upstream sentence stays out of it.
  const details =
    code === "provider_not_allowlisted" ? undefined : str(parsed.details);
  const retryAfterMs = num(parsed.retryAfter);
  const canTopUp = parsed.canTopUp === true;
  // MCPJam's credit refusal carries its next step as a structured `recovery`.
  // Its sentence is the one action to show, and the structured field below is
  // where its link survives. A refusal without one keeps the backend's prose,
  // and so do a hold and a declined card: a stored row keeps only the message
  // and code, and their sentences are how the card recognizes them.
  const recovery = parseCreditRecovery(parsed.recovery);
  const prose = scrub(compose(headline, details));
  const refusalReason = str(parsed.refusalReason);
  const keepsProse =
    isHeldCreditsRefusal(code, refusalReason, prose) ||
    isDeclinedCardRefusal(refusalReason, prose);

  return {
    message: capped(
      recovery && !keepsProse
        ? scrub(storedRecoveryMessage(headline, recovery))
        : prose || COULD_NOT_RUN,
    ),
    ...(recovery ? { recovery } : {}),
    ...(code ? { code } : {}),
    ...(refusalReason ? { refusalReason } : {}),
    ...(typeof parsed.isRetryable === "boolean"
      ? { isRetryable: parsed.isRetryable }
      : {}),
    ...(num(parsed.outstandingHolds) !== undefined
      ? { outstandingHolds: num(parsed.outstandingHolds) }
      : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(canTopUp ? { canTopUp } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
  };
}

/**
 * The refusal's lead ("Daily MCPJam model limit reached.") followed by its
 * recovery step without the link. The backend writes `error` as the lead then
 * the step (anything after the step is dropped, as before); a stored row is
 * recognized as a limit by that lead. The scrubber
 * would strip the URL and leave "Send them this link" with nothing after it,
 * so the step is rendered linkless instead ("Ask one of them.").
 */
function storedRecoveryMessage(
  headline: string,
  recovery: CreditRecovery,
): string {
  const at = headline.indexOf(formatCreditRecovery(recovery));
  const lead = at > 0 ? headline.slice(0, at).trim() : "";
  const linklessStep = formatCreditRecovery({ ...recovery, url: undefined });
  return lead ? `${lead} ${linklessStep}` : linklessStep;
}

/** Convenience for the producer, which stores a string and nothing else. */
export function humanizeSwarmAttemptErrorMessage(
  raw: string | undefined | null,
): string {
  return humanizeSwarmAttemptError(raw).message;
}

/**
 * Backend denial codes whose limit belongs to the ACCOUNT rather than to one
 * host's own provider key. `spend_cap_exceeded` is the runner's own whole-run
 * finalize code; the rest mirror `USER_OWNED_DENIAL_CODES` in
 * `server/utils/mcpjam-stream-handler.ts`.
 *
 * Kept separate from that list: it answers who is at fault, this one whether
 * another host could escape the limit, and they already disagree on
 * `mcpjam_rate_limit`. A parity test pins the overlap so a code added there is
 * not silently missed here.
 *
 * The three MCPJam-paid refusals are all whole-run stops, for the same reason
 * from three directions: `platform_capacity` is MCPJam's own daily budget for
 * the feature, so every remaining target meets the same wall;
 * `agent_turn_limit` is keyed on the USER, and every session in a fan-out is
 * the same user; and `agent_billing_rejected` means the attestation did not
 * hold, which is a property of the deployment, not of one host. Burning the
 * run's remaining targets against any of them buys nothing.
 *
 * `native_harness_trial_exhausted` is the Free organization's native harness
 * trial, used up: only an upgrade or switching clients to MCPJam Harness lifts
 * it, and neither happens mid-run.
 */
const ACCOUNT_LIMIT_CODE =
  /\b(?:user_rate_limit|org_rate_limit|mcpjam_rate_limit|billing_limit_reached|spend_budget_reached|wallet_locked|billing_feature_not_included|free_tier_model_restricted|spend_cap_exceeded|platform_free_budget_exhausted|account_suspended|guest_model_not_allowed|guest_input_too_large|platform_capacity|agent_turn_limit|agent_billing_rejected|native_harness_trial_exhausted)\b/i;

/**
 * True when a rate-limited attempt was stopped by MCPJam's account-wide limit
 * rather than by the user's own provider throttling their key.
 *
 * The two are indistinguishable on screen and need opposite advice: an account
 * limit is lifted by credit or BYOK, a provider limit only by waiting or
 * switching model — MCPJam cannot raise someone else's rate limit. Pass the
 * code alongside the message: {@link humanizeSwarmAttemptError} lifts it out of
 * the JSON envelope, so the cleaned sentence no longer carries it.
 */
export function isAccountLimit(
  message?: string | null,
  code?: string | null,
): boolean {
  if (accountLimitCode(message, code)) return true;
  return !!message && MCPJAM_MODEL_LIMIT_SENTENCE.test(message);
}

/**
 * The backend's own sentence for the free/credit model allowance
 * (`user_rate_limit` in `convex/stream/routes.ts` and `lib/llmCallShell.ts`).
 *
 * Only for rows written before the runner kept the denial code: those stored
 * this humanized sentence under the generic `rate_limited` code, so the
 * sentence is the one signal left that MCPJam — not the user's provider —
 * stopped the session.
 */
const MCPJAM_MODEL_LIMIT_SENTENCE =
  /\b(?:Daily|Monthly) MCPJam model limit reached\b/i;

/**
 * The account-limit denial code carried by a code or a raw failure message, in
 * its canonical lowercase spelling — or `undefined` when neither names one.
 *
 * The runner stores this as the attempt's `errorCode`. It has to be read off
 * the RAW message: the humanized sentence it stores beside it has already lost
 * the code.
 */
export function accountLimitCode(
  message?: string | null,
  code?: string | null,
): string | undefined {
  const match =
    (code ? ACCOUNT_LIMIT_CODE.exec(code) : null) ??
    (message ? ACCOUNT_LIMIT_CODE.exec(message) : null);
  return match?.[0].toLowerCase();
}
