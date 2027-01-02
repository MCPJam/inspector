/**
 * Copy for the one swarm failure MCPJam cannot fix: the user's own provider
 * key hit its rate limit mid-run.
 *
 * It is deliberately not the catalog's generic `provider/quota` wording. That
 * entry has to cover every surface, so it says "Your LLM provider rejected the
 * request"; here the host's configured provider is known, and naming it is the
 * difference between a guess and an answer. The slug and severity stay the
 * catalog's so the card renders amber like every other quota failure.
 */
import {
  accountLimitCode,
  BUSY_RESERVATION_MESSAGE,
  humanizeSwarmAttemptError,
  isAccountLimit,
  isBusyReservationRefusal,
  isDeclinedCardRefusal,
  isHeldCreditsRefusal,
} from "@/shared/swarm-attempt-error";
import { NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE } from "@/shared/native-harness-trial";
import {
  MCP_QUEUE_WAIT_EXHAUSTED_CODE,
  describeMcpQueueWait,
} from "@/shared/mcp-queue-wait";
import {
  AUTO_TOPUP_DECLINED_MESSAGE,
  AUTO_TOPUP_DECLINED_TITLE,
} from "@/lib/mcpjam-limit";
import {
  describeError,
  mcpjamLimitSlugForMessage,
  describeAsSlug,
  type NormalizedError,
} from "@mcpjam/sdk/browser";
import {
  formatCreditRecovery,
  parseCreditRecovery,
  type CreditRecovery,
} from "@mcpjam/sdk/contract";
import { classifyModelIdProvider } from "@/shared/model-provider";
import {
  isSpendLimitCode,
  runStopRefusal,
  spendLimitStepOf,
} from "@/shared/credit-exhaustion";
import { isXaaConnectFailureReason } from "@/shared/xaa-connect-failure";
import {
  SPONSORSHIP_REJECTED_MESSAGE,
  SPONSORSHIP_UNCONFIRMED_MESSAGE,
  SWARM_SPONSORSHIP_REJECTED_CODE,
} from "@/shared/swarm-sponsorship";
import {
  describeProviderNotAllowlisted,
  isProviderNotAllowlistedCode,
} from "@/lib/provider-not-allowlisted";
import { getProviderDisplayName } from "@/lib/provider-registry";
import { isContextLengthExceededCode } from "@/lib/context-length-exceeded";
import {
  describeOrgKeysRefusal,
  isRetryableOrgKeysRefusal,
  orgKeysRefusalCodeInText,
  orgKeysRefusalCodeOf,
  orgKeysRefusalNextStep,
} from "@/lib/org-keys-refusal";

/** Used whenever the model id does not name a provider outright. */
const GENERIC_PROVIDER_LABEL = "Your provider";
const APP_VIEW_REPLACED =
  /^(?:page\.evaluate:\s*)?(?:Error:\s*)?View replaced; list view tools again\b/i;
const APP_VIEW_UNAVAILABLE =
  /^(?:page\.evaluate:\s*)?(?:Error:\s*)?View is unavailable\b/i;

/**
 * Display name of the provider behind a model id, or {@link
 * GENERIC_PROVIDER_LABEL} when the id does not actually say.
 *
 * `classifyModelIdProvider` is total by design — every unprefixed id falls
 * through to `ollama`, which is how Ollama BYOK models are stored. Reading that
 * default as an answer would blame Ollama for a throttle that came from
 * somewhere else, so only an explicit `ollama/` prefix earns the name.
 */
export function providerLabelForModelId(modelId: string | undefined): string {
  const id = modelId?.trim();
  if (!id) return GENERIC_PROVIDER_LABEL;

  const classified = classifyModelIdProvider(id);
  if (!classified) return GENERIC_PROVIDER_LABEL;

  if (classified.provider === "ollama" && !/^ollama\//i.test(id)) {
    return GENERIC_PROVIDER_LABEL;
  }
  if (classified.provider === "custom") {
    return classified.customProviderName
      ? getProviderDisplayName(`custom:${classified.customProviderName}`)
      : GENERIC_PROVIDER_LABEL;
  }
  return getProviderDisplayName(classified.provider);
}

/**
 * The card shown on a session whose provider rate-limited the user's key.
 *
 * Rendered inline on the session, never as a modal: it happens mid-run, it is
 * per-session, and it is transient — a global interruption over a partial
 * failure would be wrong on all three counts.
 */
export function describeProviderRateLimit(
  providerLabel: string,
): NormalizedError {
  const oneLine = `${providerLabel} rate-limited this key. Retry again later or switch models.`;
  // Slug, severity, origin and docs link come from the catalog entry, so this
  // cannot drift from how every other quota failure renders. Only the copy —
  // which knows which provider it is talking about — is ours.
  return {
    ...describeAsSlug("provider/quota"),
    title: "Your provider hit its limit",
    oneLine,
    likelyCauses: [
      "Per-minute rate limit exceeded.",
      "Daily or monthly quota exhausted.",
      "Free tier limits hit.",
    ],
    // No MCPJam purchase appears here on purpose: no spend on MCPJam lifts a
    // limit the user's own provider imposed.
    nextSteps: [
      "Wait for the limit window to reset, then run the swarm again.",
      "Switch this host to a different model or provider.",
      "Raise the rate limit on your provider's own plan.",
    ],
    rawMessage: oneLine,
  };
}

/**
 * The card shown on a session that stopped while other requests held the last
 * credits (`holds_committed`).
 *
 * It is deliberately not the catalog's `provider/mcpjam_limit` copy: that entry
 * is titled "Out of MCPJam credits" and sends the user to upgrade or buy
 * credits, and a hold is neither an empty balance nor something a purchase
 * lifts. The slug and severity stay the catalog's so the card renders amber
 * like every other MCPJam limit. The backend's own sentence stays as the body:
 * it carries how many requests were holding credits.
 *
 * Two things in that entry are about buying credits and would contradict the
 * title, so both are replaced: its "Learn more" link (the buy-credits section;
 * a hold has its own note), and the backend's closing "Top up to add more
 * credits." which it appends to a hold's details for an organization that can
 * top up.
 */
export function describeHeldCredits(message: string): NormalizedError {
  const base = describeAsSlug("provider/mcpjam_limit");
  return {
    ...base,
    docsAnchor: base.docsAnchor.replace(/#.*$/, "#credits-temporarily-held"),
    title: "Credits temporarily held",
    oneLine: message.replace(/\s*Top up to add more credits\.?/i, "").trim(),
    likelyCauses: [
      "Other requests from your organization were in flight and held the remaining credits until they finished.",
    ],
    nextSteps: [
      "Run the session again once your other sessions have finished.",
      "Start fewer sessions at once if this keeps happening.",
    ],
    rawMessage: message,
  };
}

/**
 * The card shown on a session stopped because a declined card paused
 * auto-reload. Not "Out of MCPJam credits": the card, not a purchase plan, is
 * what to fix, though adding credits also gets the run going again.
 */
export function describeDeclinedCard(message: string): NormalizedError {
  return {
    ...describeAsSlug("provider/mcpjam_limit"),
    title: AUTO_TOPUP_DECLINED_TITLE,
    oneLine: AUTO_TOPUP_DECLINED_MESSAGE,
    likelyCauses: [
      "Auto-reload could not add credits because your card was declined. Update your payment method and turn auto-reload back on, or add credits.",
    ],
    nextSteps: [
      "Update your payment method and turn auto-reload back on in Organization \u2192 Billing.",
      "Add credits to keep running sessions in the meantime.",
    ],
    rawMessage: message,
  };
}

/**
 * The card for a session stopped by a locked wallet, or `undefined` for any
 * other refusal. The catalog has no entry for it. Not "Out of MCPJam credits":
 * buying credits unlocks no wallet, so the refusal's recovery is the one step.
 * The slug and severity stay the MCPJam limit's so the card renders amber like
 * the others; the docs link is the page root, since the limit's anchor is the
 * buy-credits section.
 */
function describeWalletLocked(
  limitStep: CreditRecovery | undefined,
): NormalizedError | undefined {
  if (limitStep?.reason !== "wallet_locked") return undefined;
  const step = formatCreditRecovery(limitStep);
  return {
    ...describeAsSlug("provider/mcpjam_limit"),
    docsAnchor: "/troubleshooting/error-codes",
    title: "MCPJam credits locked",
    oneLine: step,
    likelyCauses: [
      `This organization's MCPJam credits are locked. ${step}`,
    ],
    nextSteps: [step],
    rawMessage: step,
  };
}

/**
 * The card for a session the organization's AI key policy (or its own
 * provider) refused, or `undefined`. A stored code is the answer; the message
 * is read only when the row has none, since it may mention a code
 * incidentally.
 */
function describeOrgKeysSwarmRefusal(
  rawMessage: string,
  errorCode: string | null | undefined,
  info: ReturnType<typeof humanizeSwarmAttemptError>,
): NormalizedError | undefined {
  const orgKeysCode =
    orgKeysRefusalCodeOf(errorCode) ??
    (errorCode == null
      ? (orgKeysRefusalCodeOf(info.code) ??
        orgKeysRefusalCodeInText(rawMessage))
      : undefined);
  if (!orgKeysCode) return undefined;
  const described = describeOrgKeysRefusal(orgKeysCode, "member");
  const retryable = isRetryableOrgKeysRefusal(orgKeysCode);
  return {
    ...describeError(info.message),
    slug: "swarm/ai_refused",
    title: described.title,
    oneLine: described.body,
    severity: retryable ? "info" : "warning",
    likelyCauses: [],
    nextSteps: [
      retryable
        ? "Run the session again in a moment."
        : orgKeysRefusalNextStep(described.remediation),
    ],
    rawMessage,
    rawCode: orgKeysCode,
  };
}

/**
 * Render catalog or runner-authored copy and retain redacted diagnostics.
 * `storedRecovery` is the structured step the attempt row keeps beside its
 * sentence; it wins over one parsed back out of the message.
 */
export function describeSwarmAttemptFailure(
  rawMessage: string | null | undefined,
  errorCode: string | null | undefined,
  providerLabel: string,
  messageCount?: number,
  surface: "run-banner" | "session" | "session-with-replay" = "session",
  storedRecovery?: CreditRecovery | null,
): NormalizedError {
  const humanized = humanizeSwarmAttemptError(rawMessage, errorCode);
  // The row's recovery came off the wire unchecked; parsing keeps only an
  // MCPJam app link, as every other recovery the card renders.
  const stored = parseCreditRecovery(storedRecovery);
  const info = stored ? { ...humanized, recovery: stored } : humanized;
  const code = errorCode ?? info.code;
  const fallback = describeAsSlug(
    "swarm/attempt_failed",
    rawMessage ?? undefined,
  );
  const diagnostics = { rawMessage: fallback.rawMessage, rawCode: code };
  if (info.code === MCP_QUEUE_WAIT_EXHAUSTED_CODE) {
    const { cause, diagnostic } = describeMcpQueueWait(info.message);
    return {
      ...fallback,
      title:
        messageCount === 0
          ? "This conversation couldn’t start. Run fewer goals at once."
          : "This conversation stopped early. Run fewer goals at once.",
      oneLine: `${cause} Running fewer goals reduces the number of requests waiting at the same time.`,
      likelyCauses: [],
      nextSteps: [],
      rawCode: info.code,
      rawMessage: diagnostic,
    };
  }
  if (code === SWARM_SPONSORSHIP_REJECTED_CODE) {
    return {
      ...fallback,
      oneLine:
        info.message === SPONSORSHIP_REJECTED_MESSAGE
          ? SPONSORSHIP_REJECTED_MESSAGE
          : SPONSORSHIP_UNCONFIRMED_MESSAGE,
      likelyCauses: [],
      nextSteps: [],
      ...diagnostics,
    };
  }
  // Setup stopped the target before any conversation. The stored sentence
  // already names what stopped it and what to do, so the card adds no list.
  if (errorCode === "prerequisites_unavailable") {
    return {
      ...fallback,
      docsAnchor: "/troubleshooting/error-codes",
      title: "Setup stopped this target",
      oneLine: info.message,
      likelyCauses: [],
      nextSteps: [],
      severity: "warning",
      ...diagnostics,
    };
  }
  // The organization's AI key policy (or its own provider) refused the
  // session's model. Checked first: read by status it would card as a
  // provider credential failure or an MCPJam limit, and offer a top-up for
  // what is configuration.
  const orgKeysRefusal = describeOrgKeysSwarmRefusal(
    diagnostics.rawMessage,
    errorCode,
    info,
  );
  if (orgKeysRefusal) return orgKeysRefusal;
  // The hosted gateway refused the host's model provider. Checked before the
  // status-driven paths below: read as a 401/403 it would card as a provider
  // credential failure and send the user to fix a key that was never used.
  if (
    isProviderNotAllowlistedCode(errorCode) ||
    isProviderNotAllowlistedCode(info.code)
  ) {
    return {
      ...describeProviderNotAllowlisted(info.message),
      ...diagnostics,
    };
  }
  // A declined card outranks a hold: the held credits will not come back
  // while it stays declined.
  if (isDeclinedCardRefusal(info.refusalReason, info.message)) {
    return {
      ...describeDeclinedCard(info.message),
      ...diagnostics,
    };
  }
  // A hold is a wait, not an empty balance, and the limit branch below would
  // card the same sentence as "Out of MCPJam credits".
  if (isHeldCreditsRefusal(code, info.refusalReason, info.message)) {
    return {
      ...describeHeldCredits(info.message),
      ...diagnostics,
    };
  }
  // A stored row keeps only the message and code, so its code stands in for
  // the structured recovery.
  const recovery =
    info.recovery ??
    (code && isSpendLimitCode(code)
      ? runStopRefusal(code)?.recovery
      : undefined);
  const limitStep = recovery && spendLimitStepOf(recovery);
  const limitCode = accountLimitCode(info.message, code);
  if (
    limitStep?.reason === "budget_reached" ||
    limitCode === "spend_budget_reached" ||
    code?.toLowerCase() === "organization_spend_budget_reached"
  ) {
    return {
      ...describeAsSlug("swarm/spend_budget_reached"),
      // The refusal's recovery names who raises the budget, link included.
      ...(limitStep ? { nextSteps: [formatCreditRecovery(limitStep)] } : {}),
      ...diagnostics,
    };
  }
  if (limitCode === NATIVE_HARNESS_TRIAL_EXHAUSTED_CODE) {
    return {
      ...describeAsSlug("swarm/native_harness_trial_exhausted"),
      ...diagnostics,
    };
  }
  // Classified by its structured recovery: the stored sentence is that
  // recovery's step, which names no limit the checks below recognize.
  const walletLocked = describeWalletLocked(limitStep);
  if (walletLocked) return { ...walletLocked, ...diagnostics };
  const limitSlug = mcpjamLimitSlugForMessage(info.message);
  if (
    isAccountLimit(info.message, code) &&
    (limitSlug ||
      ["user_rate_limit", "org_rate_limit", "billing_limit_reached"].includes(
        code ?? "",
      ))
  ) {
    return {
      ...describeAsSlug(limitSlug ?? "provider/mcpjam_limit"),
      oneLine: info.message,
      // The refusal's own recovery is the one action for this account (upgrade
      // on Free, buy credits on paid), link included. It replaces the catalog's
      // generic steps so this card never steers to waiting or BYOK — the same
      // rule `describeError` applies, done here because `describeAsSlug` has no
      // error to read the recovery from.
      ...(info.recovery
        ? { nextSteps: [formatCreditRecovery(info.recovery)] }
        : {}),
      ...diagnostics,
    };
  }
  if (info.code === "unfinished_turn") {
    return {
      ...fallback,
      title: "Unfinished turn",
      oneLine:
        "The session stopped with an unfinished turn. This view cannot resume it. Select Show details to read the error.",
      likelyCauses: [],
      nextSteps: [],
      ...diagnostics,
    };
  }
  // Older attempt rows only have the browser's message and a generic code.
  if (APP_VIEW_REPLACED.test(info.message)) {
    return {
      ...describeAsSlug("swarm/app_view_replaced"),
      ...diagnostics,
    };
  }
  if (APP_VIEW_UNAVAILABLE.test(info.message)) {
    const summary = {
      "run-banner":
        "The session lost access to the MCP App view. Select a failed session to see its error details.",
      session:
        "The session lost access to the MCP App view. Copy the error details for support.",
      "session-with-replay":
        "The session lost access to the MCP App view. Open Replay to review recorded interactions.",
    };
    return {
      ...fallback,
      title: "App view unavailable",
      oneLine: summary[surface],
      likelyCauses: [],
      nextSteps: [],
      ...diagnostics,
    };
  }
  // A server sign-in (XAA) the authorization server throttled says "(HTTP
  // 429)" too, but no AI provider was involved. Read by its words it would
  // card as the provider's quota, causes and advice included, so it gets the
  // sign-in's own instead and keeps its own sentence.
  const xaaSignInFailure = isXaaConnectFailureReason(code);
  const described = describeError(info.message);
  // A chat too long for the model can be identified by its code or message.
  if (
    isContextLengthExceededCode(code) ||
    described.slug === "provider/context_length_exceeded"
  ) {
    return {
      ...describeAsSlug("provider/context_length_exceeded"),
      ...diagnostics,
    };
  }
  let presentation = described.slug === "internal/unknown" ? fallback : described;
  if (described.slug === "provider/quota") {
    if (xaaSignInFailure) {
      presentation = {
        ...fallback,
        likelyCauses: [
          "The server's authorization server refused or throttled MCPJam's sign-in.",
        ],
        nextSteps: [
          "Check the server's auth settings.",
          "Wait a few minutes, then run the swarm again.",
        ],
        severity: "warning",
      };
    } else if (!isAccountLimit(info.message, code)) {
      return { ...describeProviderRateLimit(providerLabel), ...diagnostics };
    }
  }
  const hasSpecificMessage = xaaSignInFailure || info.hasUserFacingMessage;
  // A busy sentence found inside a longer text can carry a stack after it,
  // which belongs in Details, so the one-liner is the sentence alone.
  const oneLine = hasSpecificMessage
    ? described.rawMessage
    : isBusyReservationRefusal(code, info.message)
      ? BUSY_RESERVATION_MESSAGE
      : presentation.oneLine;
  return {
    ...presentation,
    title: info.rerunnable ? "Session needs another run" : presentation.title,
    oneLine,
    severity: info.rerunnable ? "info" : presentation.severity,
    nextSteps: info.rerunnable
      ? ["Run the session again to continue."]
      : presentation.nextSteps,
    ...diagnostics,
  };
}
