import { useFrontierSignInDialogStore } from "@/stores/frontier-sign-in-dialog-store";
import {
  isCreditExhaustion,
  isDeclinedCardLimit,
  isHoldRefusal,
} from "@/shared/credit-exhaustion";
import {
  AGENT_STEP_LIMIT_CODE,
  STEP_LIMIT_REFUSAL_MESSAGE,
} from "@/shared/turn-step-budget";
import { describeAsSlug, describeError } from "@mcpjam/sdk/browser";
import {
  creditRecoveryOfRefusal,
  parseCreditRecovery,
  type CreditRecovery,
} from "@mcpjam/sdk/contract";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import type { MCPJamLimitSurface } from "@/stores/mcpjam-limit-dialog-store";
import { useNativeHarnessLimitDialogStore } from "@/stores/native-harness-limit-dialog-store";
import { NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE } from "@/shared/native-harness-trial";
import { BILLING_BACKEND_CODES } from "@/shared/billing-error-event";

/**
 * The organization's admin-set spend budget is exhausted for the current
 * billing window — emitted by the backend's `/stream` precheck and mirrored
 * by `ORGANIZATION_SPEND_BUDGET_REACHED` on the eval-launch mutations.
 *
 * Excluded by the shared credit classifier: credit exhaustion is what
 * opens the top-up dialog, and buying credits does not clear a budget. The
 * only fix is an owner or admin raising the cap, so this code carves itself
 * OUT of the model-limit classification and gets its own banner copy.
 */
export const SPEND_BUDGET_REACHED_CODE = "spend_budget_reached";

/** True when this error is the org spend budget refusing, not the wallet. */
export function isSpendBudgetReachedCode(code: string | undefined): boolean {
  return (
    code === SPEND_BUDGET_REACHED_CODE ||
    code === "ORGANIZATION_SPEND_BUDGET_REACHED"
  );
}

/**
 * The one sentence every surface shows for a budget refusal. Names the fix
 * (raise the cap) rather than the wallet, because the wallet is not what
 * refused.
 */
export const SPEND_BUDGET_REACHED_MESSAGE =
  "This organization's spend budget is reached. An owner or admin can raise it in Organization \u2192 Billing.";

/** The code chat gives a refusal after a declined card paused auto-reload. */
export const AUTO_TOPUP_DECLINED_CODE = "auto_topup_declined";

/** The title every surface gives it: the card, not a limit, is what to fix. */
export const AUTO_TOPUP_DECLINED_TITLE = "Update your declined card";

/** What every surface says for it, under that title. */
export const AUTO_TOPUP_DECLINED_MESSAGE =
  "Your card was declined, so auto-reload is paused. Update your payment method and turn auto-reload back on in Organization \u2192 Billing, or add credits to keep going.";
export type MCPJamLimitKind = "total" | "concurrency";

/** Which allowance ran out. Free orgs draw on a daily bucket, Team orgs on a
 * monthly per-seat one, and the two want different advice — waiting is a night
 * in one case and up to a billing period in the other. */
export type MCPJamLimitPeriod = "daily" | "monthly";

/** The bucket is not empty, only smaller than this request's worst-case
 * estimate — sent with `refusalReason: "insufficient_for_request"`. */
export type MCPJamCreditShortfall = {
  creditsRemaining: number;
  creditsRequired: number;
};

type MCPJamLimitErrorInput = {
  code?: string;
  /** Stable run identity, shared by live streams and persisted failure updates. */
  runId?: string;
  /**
   * The run's wave. Every run of a swarm meets the same wall, so the dialog
   * opens once per wave, not once per run.
   */
  swarmRunGroupId?: string;
  message?: string | null;
  details?: unknown;
  /**
   * The refusal's structured step when the caller already holds it apart from
   * the message (a swarm attempt's terminal event or stored row), whose
   * humanized sentence has dropped it.
   */
  recovery?: CreditRecovery;
  organizationId?: string;
  /** Sub-classification of a rate-limit error. `"concurrency"` is a transient
   * throttle whose UI lives inline (retry banner) — never opens the modal. */
  limitKind?: MCPJamLimitKind;
  /** Which screen hit the wall; see `MCPJamLimitSurface`. Only affects which
   * actions the dialog offers, never whether it opens. */
  surface?: MCPJamLimitSurface;
  /** A button the user pressed to see the dialog; see `MCPJamLimitNotifyInput`. */
  userInitiated?: boolean;
  /**
   * The caller shows a declined card itself (chat's Card declined banner), so
   * the dialog, which does not name the card, stays shut for one. Elsewhere
   * the dialog is the only billing prompt and still opens.
   */
  showsDeclinedCard?: boolean;
};

const getStringProperty = (value: unknown, key: string): string | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const item = (value as Record<string, unknown>)[key];
  return typeof item === "string" ? item : undefined;
};

const tryParseJson = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const collectJsonCandidates = (value: string): unknown[] => {
  const candidates: unknown[] = [];
  const parsed = tryParseJson(value);
  if (parsed !== null) {
    candidates.push(parsed);
  }

  const jsonStart = value.indexOf("{");
  if (jsonStart > 0) {
    const parsedSuffix = tryParseJson(value.slice(jsonStart));
    if (parsedSuffix !== null) {
      candidates.push(parsedSuffix);
    }
  }

  return candidates;
};

const collectStringValues = (
  value: unknown,
  strings: string[] = [],
  seen = new WeakSet<object>(),
): string[] => {
  if (typeof value === "string") {
    strings.push(value);
    return strings;
  }

  if (!value || typeof value !== "object") {
    return strings;
  }

  if (seen.has(value)) {
    return strings;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      collectStringValues(item, strings, seen);
    }
    return strings;
  }

  for (const item of Object.values(value)) {
    collectStringValues(item, strings, seen);
  }

  return strings;
};

/**
 * Ask MCPJam's refusals, which are about MCPJAM's budget, not the customer's.
 *
 * `platform_capacity` is MCPJam's own daily budget for the feature;
 * `agent_turn_limit` is a per-user COUNT; `agent_billing_rejected` means the
 * claim did not hold at all. None of them is a wallet the caller can top up,
 * and all three arrive on a surface the product tells people is free — so
 * opening the credits dialog for one would sell credits against a refusal
 * buying credits cannot lift.
 *
 * The SCREENING now lives in `shared/credit-exhaustion.ts`, which excludes
 * these three alongside the other account-state refusals and walks nesting
 * itself. This set remains because the refusal COPY below still needs to know
 * which codes are the agent's.
 */
const AGENT_REFUSAL_CODES = new Set([
  "platform_capacity",
  "agent_turn_limit",
  "agent_billing_rejected",
]);

const findStringPropertyDeep = (
  value: unknown,
  key: string,
  seen = new WeakSet<object>(),
): string | undefined => {
  if (!value || typeof value !== "object") return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);

  const direct = getStringProperty(value, key);
  if (direct) return direct;

  const values = Array.isArray(value) ? value : Object.values(value);
  for (const item of values) {
    const nested = findStringPropertyDeep(item, key, seen);
    if (nested) return nested;
  }

  return undefined;
};

const findMCPJamLimitOrganizationId = (
  args: MCPJamLimitErrorInput,
): string | undefined => {
  if (args.organizationId) return args.organizationId;

  for (const value of [args.details, args.message]) {
    if (typeof value === "string") {
      for (const parsed of collectJsonCandidates(value)) {
        const organizationId = findStringPropertyDeep(parsed, "organizationId");
        if (organizationId) return organizationId;
      }
      continue;
    }

    const organizationId = findStringPropertyDeep(value, "organizationId");
    if (organizationId) return organizationId;
  }

  return undefined;
};

const findShortfallDeep = (
  value: unknown,
  seen = new WeakSet<object>(),
): MCPJamCreditShortfall | undefined => {
  if (!value || typeof value !== "object" || seen.has(value)) return undefined;
  seen.add(value);

  const item = value as Record<string, unknown>;
  const { creditsRemaining, creditsRequired } = item;
  if (
    item.refusalReason === "insufficient_for_request" &&
    typeof creditsRemaining === "number" &&
    Number.isSafeInteger(creditsRemaining) &&
    creditsRemaining > 0 &&
    typeof creditsRequired === "number" &&
    Number.isSafeInteger(creditsRequired) &&
    creditsRequired > creditsRemaining
  ) {
    return { creditsRemaining, creditsRequired };
  }

  for (const nested of Object.values(item)) {
    const found = findShortfallDeep(nested, seen);
    if (found) return found;
  }
  return undefined;
};

const findMCPJamCreditShortfall = (
  args: MCPJamLimitErrorInput,
): MCPJamCreditShortfall | undefined => {
  for (const value of [args.details, args.message]) {
    const candidates =
      typeof value === "string" ? collectJsonCandidates(value) : [value];
    for (const candidate of candidates) {
      const shortfall = findShortfallDeep(candidate);
      if (shortfall) return shortfall;
    }
  }
  return undefined;
};

/**
 * Read the period off the SDK catalog rather than a second regex here. The
 * error card already classifies this exact message through `describeError`, so
 * routing the dialog through it too is what keeps them from ever disagreeing
 * about which allowance ran out.
 */
const findMCPJamLimitPeriod = (
  message: string | null | undefined,
): MCPJamLimitPeriod | undefined => {
  if (!message) return undefined;
  const { slug } = describeError(message);
  if (slug === "provider/mcpjam_limit_daily") return "daily";
  if (slug === "provider/mcpjam_limit_monthly") return "monthly";
  return undefined;
};

export function isMCPJamModelLimitError(args: MCPJamLimitErrorInput): boolean {
  return isCreditExhaustion(args);
}

const hasFrontierSignInCode = (
  value: unknown,
  seen = new WeakSet<object>(),
): boolean => {
  if (typeof value === "string") {
    return collectJsonCandidates(value).some((parsed) =>
      hasFrontierSignInCode(parsed, seen),
    );
  }
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);

  if (getStringProperty(value, "code") === "guest_model_not_allowed")
    return true;
  return Object.values(value).some((item) => hasFrontierSignInCode(item, seen));
};

const NATIVE_HARNESS_TRIAL_CODE_PATTERN = new RegExp(
  `\\b${NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE}\\b`,
);

/**
 * The organization's native harness trial is used up. Read from the code at
 * any depth, and from the text around it: a refusal reaches here as a JSON
 * body, as the runner's "<sentence> (<code>, HTTP <status>)", or as a stored
 * attempt's code beside a sentence that no longer carries it. The code is no
 * English phrase, so finding it anywhere is the refusal.
 */
export const isNativeHarnessTrialRefusal = (
  args: MCPJamLimitErrorInput,
): boolean =>
  args.code === NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE ||
  [args.message, ...collectStringValues(args.details)].some(
    (value) =>
      typeof value === "string" && NATIVE_HARNESS_TRIAL_CODE_PATTERN.test(value),
  );

export function notifyMCPJamLimitError(args: MCPJamLimitErrorInput): boolean {
  // Authentication gating is not credit exhaustion: do not mark the wallet empty.
  if (
    hasFrontierSignInCode(args) ||
    [args.message, ...collectStringValues(args.details)].some(
      (value) =>
        typeof value === "string" &&
        /sign in to use frontier models/i.test(value),
    )
  ) {
    useFrontierSignInDialogStore.getState().open();
    return true;
  }
  // Nor is the native harness trial: buying credits does not lift it.
  if (isNativeHarnessTrialRefusal(args)) {
    const organizationId = findMCPJamLimitOrganizationId(args);
    useNativeHarnessLimitDialogStore.getState().open(
      {
        ...(organizationId ? { organizationId } : {}),
        ...(args.surface === "scenario" ? { surface: "scenario" } : {}),
      },
      [
        ...(args.runId ? [`run:${args.runId}`] : []),
        ...(args.swarmRunGroupId ? [`wave:${args.swarmRunGroupId}`] : []),
      ],
    );
    return true;
  }
  if (
    !isMCPJamModelLimitError(args) ||
    (args.showsDeclinedCard && isDeclinedCardLimit(args))
  )
    return false;
  const period = findMCPJamLimitPeriod(args.message);
  const shortfall = findMCPJamCreditShortfall(args);
  // A caller's recovery comes from a stored row or a stream event, unchecked;
  // its link becomes the dialog's button, so it is parsed like an envelope's.
  const recovery =
    parseCreditRecovery(args.recovery) ??
    creditRecoveryOfRefusal(args.details) ??
    creditRecoveryOfRefusal(args.message);
  useMCPJamLimitDialogStore.getState().notifyLimitHit({
    ...(args.runId ? { runId: args.runId } : {}),
    ...(args.swarmRunGroupId ? { swarmRunGroupId: args.swarmRunGroupId } : {}),
    limitKind: args.limitKind,
    organizationId: findMCPJamLimitOrganizationId(args),
    ...(args.surface ? { surface: args.surface } : {}),
    ...(period ? { period } : {}),
    ...(shortfall ? { shortfall } : {}),
    ...(recovery ? { recovery } : {}),
    ...(args.userInitiated
      ? { userInitiated: true }
      : { backendCode: refusalBackendCode(args) }),
  });
  return true;
}

const RUNNER_ERROR_CODE_SUFFIX = /\(([A-Za-z0-9_]+)(?:,\s*HTTP\s+\d+)?\)\s*$/;

/** The billing code the refusal names, or `other` when only its wording does. */
const refusalBackendCode = (args: MCPJamLimitErrorInput): string => {
  const codes = new Set<string>(args.code ? [args.code] : []);
  collectCodes(args.details, codes);
  collectCodes(args.message, codes);
  if (typeof args.message === "string") {
    const suffixCode = RUNNER_ERROR_CODE_SUFFIX.exec(args.message)?.[1];
    if (suffixCode) codes.add(suffixCode);
  }
  return (
    BILLING_BACKEND_CODES.find((code) => codes.has(code)) ?? "other"
  );
};

const MCPJAM_LIMIT_SLUGS = new Set([
  "provider/mcpjam_limit_daily",
  "provider/mcpjam_limit_monthly",
  "provider/mcpjam_limit_insufficient",
  "provider/mcpjam_limit",
]);

const MCPJAM_HOLDS_COMMITTED_MESSAGE =
  "Other requests in flight are holding your remaining MCPJam credits. Try again in a few seconds.";

/**
 * One plain sentence for a limit refusal, for surfaces that print an error
 * string inline (the agent side panel, the generation workspace). The dialog
 * carries the actions; without this those surfaces echo the raw JSON body the
 * backend refused with, which reads as a crash. `null` for anything that
 * isn't a limit error, so callers keep their own message.
 *
 * A `holds_committed` refusal gets its own line: no dialog opens for it, and
 * the fix is to retry in a moment, not to buy anything.
 */
/**
 * The 503 a refused platform hold answers when MCPJam's own guard failed
 * closed, as opposed to its budget being spent. Nothing lifts it at midnight,
 * so it must not be shown as a daily limit.
 */
const AGENT_UNAVAILABLE_CODES = new Set([
  "platform_generation_unavailable",
  "agent_billing_rejected",
]);

/** Every code, at any nesting depth, that a refusal body carries. */
const collectCodes = (
  value: unknown,
  out: Set<string>,
  seen = new WeakSet<object>(),
): void => {
  if (typeof value === "string") {
    for (const parsed of collectJsonCandidates(value)) {
      collectCodes(parsed, out, seen);
    }
    return;
  }
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  const code = getStringProperty(value, "code");
  if (code) out.add(code);
  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    collectCodes(item, out, seen);
  }
};

/**
 * The backend answers BOTH agent count caps with `code: "agent_turn_limit"`
 * and tells them apart with `gatedBy`: `"user"` is the 150-a-day window,
 * `"burst"` is the 6-a-minute one. They want opposite advice — one resets at
 * midnight, the other in seconds — so reading only the code told a user who
 * had paused for ten seconds to come back tomorrow.
 */
const findGatedBy = (
  value: unknown,
  seen = new WeakSet<object>(),
): string | undefined => {
  if (typeof value === "string") {
    for (const parsed of collectJsonCandidates(value)) {
      const found = findGatedBy(parsed, seen);
      if (found) return found;
    }
    return undefined;
  }
  return findStringPropertyDeep(value, "gatedBy", seen);
};

const findRetryAfterMs = (
  value: unknown,
  seen = new WeakSet<object>(),
): number | undefined => {
  if (typeof value === "string") {
    for (const parsed of collectJsonCandidates(value)) {
      const found = findRetryAfterMs(parsed, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== "object" || seen.has(value)) return undefined;
  seen.add(value);
  const direct = (value as Record<string, unknown>).retryAfterMs;
  if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) {
    return direct;
  }
  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    const nested = findRetryAfterMs(item, seen);
    if (nested !== undefined) return nested;
  }
  return undefined;
};

/**
 * `gatedBy` as a bare substring, for a body that never parses.
 *
 * The AI SDK folds a pre-stream refusal into `new Error(await res.text())` and
 * a proxy can mangle that text, which is why the code scan below is a substring
 * scan too. Matched as a quoted key/value pair rather than the bare word
 * "burst", which is common enough in prose to be worth not guessing at.
 */
const BURST_GATED_BY_PATTERN = /"gatedBy"\s*:\s*"burst"/;

const describeBurstRetry = (retryAfterMs: number | undefined): string => {
  if (retryAfterMs === undefined) {
    return "Too many Ask MCPJam turns in a row. Try again in a moment.";
  }
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return `Too many Ask MCPJam turns in a row. Try again in ${seconds}s.`;
};

/** For a size refusal the next message can't fix: its turn must stay, or the chat is too large without it. */
export const CONVERSATION_TOO_LARGE_MESSAGE =
  "This conversation is too large to continue. Start a new chat to keep going.";

export function isGuestInputTooLargeMessage(
  message: string | null | undefined,
): boolean {
  if (!message) return false;
  const codes = new Set<string>();
  collectCodes(message, codes);
  return codes.has("guest_input_too_large");
}

type GuestInputTooLargeNumbers = {
  limit: number;
  estimatedInputTokens: number;
};

/** Read from the object that carries the code, nested or not, like `collectCodes`. */
const findGuestInputTooLargeNumbers = (
  value: unknown,
  seen: WeakSet<object>,
): GuestInputTooLargeNumbers | null => {
  if (typeof value === "string") {
    for (const parsed of collectJsonCandidates(value)) {
      const found = findGuestInputTooLargeNumbers(parsed, seen);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);
  const { code, limit, estimatedInputTokens } = value as Record<
    string,
    unknown
  >;
  if (
    code === "guest_input_too_large" &&
    typeof limit === "number" &&
    typeof estimatedInputTokens === "number"
  ) {
    return { limit, estimatedInputTokens };
  }
  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    const found = findGuestInputTooLargeNumbers(item, seen);
    if (found) return found;
  }
  return null;
};

/** The guest size refusal's numbers, when its body carries them. */
export function guestInputTooLargeNumbers(
  message: string,
): GuestInputTooLargeNumbers | null {
  return findGuestInputTooLargeNumbers(message, new WeakSet());
}

/** Plain copy for an Ask MCPJam refusal, not its transport envelope. */
export function describeAgentRefusalMessage(
  message: string | null | undefined,
): string | null {
  if (!message) return null;
  if (isGuestInputTooLargeMessage(message)) {
    return "This conversation is too large to send. Shorten your message or start a new chat.";
  }
  const codes = new Set<string>();
  collectCodes(message, codes);
  if (codes.has(AGENT_STEP_LIMIT_CODE)) {
    // The loop guard's refusal carries its own user-facing sentence (which of
    // the two stops it was); the envelope around it is not for reading.
    for (const parsed of collectJsonCandidates(message)) {
      const text = getStringProperty(parsed, "message");
      if (text) return text;
    }
    return STEP_LIMIT_REFUSAL_MESSAGE;
  }
  // Unconditional, not a fallback for an unparseable body. `collectCodes` only
  // records a `code` PROPERTY, so a refusal nested as plain text under some
  // other envelope — `{"code":"RATE_LIMITED","details":"agent_turn_limit"}` —
  // leaves a non-empty set that does not contain the code that actually
  // matters, and gating the scan on `size === 0` would skip it and print the
  // raw body. These codes are distinctive enough (none is an English word)
  // that scanning always costs nothing.
  for (const code of [...AGENT_REFUSAL_CODES, ...AGENT_UNAVAILABLE_CODES]) {
    if (message.includes(code)) codes.add(code);
  }
  for (const code of AGENT_UNAVAILABLE_CODES) {
    if (codes.has(code)) return "Ask MCPJam is temporarily unavailable.";
  }
  if (codes.has("agent_turn_limit")) {
    // Only the DAILY cap resets at midnight. A burst throttle is seconds away,
    // and telling that user to come back tomorrow is both wrong and the reason
    // they would stop trying.
    const gatedBy = findGatedBy(message);
    if (gatedBy === "burst" || BURST_GATED_BY_PATTERN.test(message)) {
      return describeBurstRetry(findRetryAfterMs(message));
    }
  }
  if (codes.has("platform_capacity") || codes.has("agent_turn_limit")) {
    return "Ask MCPJam has reached today's limit. It resets at 00:00 UTC.";
  }
  return null;
}

export function describeMCPJamLimitMessage(
  message: string | null | undefined,
): string | null {
  if (!message) return null;
  // The predicate the dialog uses decides, so the panel never contradicts an
  // open dialog: the backend's structured verdict at any depth, its sentence
  // only as the fallback for a stored attempt row, and a quoted hold, or one
  // joined with a stated exhaustion, is not a retry here either.
  if (isHoldRefusal(message)) return MCPJAM_HOLDS_COMMITTED_MESSAGE;
  if (!isMCPJamModelLimitError({ message })) return null;
  const described = describeError(message);
  const entry = MCPJAM_LIMIT_SLUGS.has(described.slug)
    ? described
    : describeAsSlug("provider/mcpjam_limit", message);
  return `${entry.title}. ${entry.oneLine}`;
}

export async function notifyMCPJamLimitErrorFromResponse(
  response: Response,
  surface?: MCPJamLimitSurface,
  options: Pick<MCPJamLimitErrorInput, "showsDeclinedCard"> = {},
): Promise<boolean> {
  let details: unknown;
  let message: string | null = null;

  try {
    const text = await response.clone().text();
    message = text || `Request failed (${response.status})`;
    details = text;

    try {
      details = JSON.parse(text);
      message =
        getStringProperty(details, "message") ??
        getStringProperty(details, "error") ??
        message;
    } catch {
      // Keep raw text details.
    }
  } catch {
    message = `Request failed (${response.status})`;
  }

  const limitKind = getStringProperty(details, "limitKind");

  return notifyMCPJamLimitError({
    code: getStringProperty(details, "code"),
    details,
    message,
    limitKind:
      limitKind === "total" || limitKind === "concurrency"
        ? limitKind
        : undefined,
    ...(surface ? { surface } : {}),
    ...options,
  });
}
