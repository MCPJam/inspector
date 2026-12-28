import {
  CircleAlert,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { LimitNotice } from "@/components/billing/LimitNotice";
import { useLimitNoticeActionHandler } from "@/components/billing/use-limit-notice-actions";
import {
  buildAutoTopupDeclinedRefusal,
  buildPlatformCapacityRefusal,
  buildSpendBudgetRefusal,
  extractLimitRefusal,
} from "@/lib/limit-refusal-adapter";
import type { LimitRefusal, LimitViewerContext } from "@/shared/limit-refusal";
import { ErrorDetailsPanel } from "./error-details-panel";
import {
  formatCreditRecovery,
  type CreditRecovery,
} from "@mcpjam/sdk/contract";
import {
  describeContextLengthExceeded,
  isContextLengthExceededCode,
} from "@/lib/context-length-exceeded";
import {
  describeRequestBodyTooLarge,
  extractLimitBytesFromDetails,
  isRequestBodyTooLargeError,
} from "@/lib/chat-request-too-large";
import {
  AUTO_TOPUP_DECLINED_CODE,
  AUTO_TOPUP_DECLINED_MESSAGE,
  isMCPJamModelLimitError,
  isSpendBudgetReachedCode,
  SPEND_BUDGET_REACHED_MESSAGE,
} from "@/lib/mcpjam-limit";
import {
  describeProviderNotAllowlisted,
  isProviderNotAllowlistedCode,
} from "@/lib/provider-not-allowlisted";
import {
  ASK_ORG_ADMIN,
  describeOrgKeysRefusal,
  isRetryableOrgKeysRefusal,
  MANAGE_AI_PROVIDERS,
  orgKeysRefusalCodeOf,
} from "@/lib/org-keys-refusal";
import { cn } from "@/lib/utils";
import { trackBillingErrorAction } from "@/lib/billing-error-telemetry";
import type { BillingErrorAction, BillingErrorCode } from "@/shared/billing-error-event";
import {
  useModelPickerIntentApi,
  useModelPickerIntentStore,
} from "@/stores/model-picker-intent-store";

interface ErrorBoxProps {
  message: string;
  errorDetails?: string;
  onResetChat?: () => void;
  /** Restore the rejected last user turn into the composer and drop it from
   * history so the user can shorten or remove attachments without wiping chat. */
  onEditLastMessage?: () => void;
  /** Whether prior conversation/tool history already exceeds the request cap,
   * so editing only the latest message would fail again. */
  requestTooLargeHistoryExceeded?: boolean;
  // New props for enhanced error display
  code?: string;
  statusCode?: number;
  isRetryable?: boolean;
  isMCPJamPlatformError?: boolean;
  onRetry?: () => void;
  canTopUp?: boolean;
  onTopUp?: () => void;
  creditActionLabel?: string;
  /** What the `onTopUp` button offers, for `billing_error_action`. Unset, the
   * free allowance banner buys credits and the free-tier banner upgrades. */
  creditAction?: BillingErrorAction;
  /** When top-up is the relevant fix but the current user lacks permission
   * to buy credits, render an "ask org admin" hint instead of the button. */
  askAdminToTopUp?: boolean;
  /** When true, render the locked-account banner instead of any other state. */
  walletLocked?: boolean;
  /** Sub-classification of a rate-limit error. `"concurrency"` triggers the
   * transient retry banner. */
  limitKind?: "total" | "concurrency";
  /** Raw retry hint in milliseconds. Used by the concurrency banner to render
   * second-level granularity ("Retry in N seconds"). */
  retryAfterMs?: number;
  /** A spend budget's raise-budget step (`FormattedError.recovery`). */
  recovery?: CreditRecovery;
  /**
   * Open the client's MCP Protocol settings.
   *
   * Rendered INSTEAD of a retry, never beside it: this banner's failure is a
   * pinned protocol version the server doesn't offer, and resending the same
   * turn fails identically until the setting changes. A named pair rather than
   * a generic action slot, matching how every other affordance here is passed
   * — the caller owns navigation, this component owns the button.
   */
  onChangeProtocolVersion?: () => void;
  /**
   * Opens Organization → AI providers. Passed only when the viewer may manage
   * them (`useOrgModelsHandoff`); an organization AI-key refusal then offers
   * "Manage AI providers", and without it the banner tells a member to ask an
   * organization admin.
   */
  onManageOrgProviders?: () => void;
  /** True inside a User Testing scenario chat, where `billing_error_shown` is
   * skipped and the tester is not the paying organization. */
  isScenarioSession?: boolean;
  /**
   * Claude web or ChatGPT web on this computer, after the site signed out:
   * opens the sign-in window and sends the last message again.
   */
  onSignInAndSend?: () => void;
  organizationId?: string | null;
  limitViewerContext?: Partial<LimitViewerContext>;
  onAskOwner?: (
    refusal?: LimitRefusal | null,
  ) => void | boolean | Promise<boolean | void>;
}

/** The recovery sentence, with its link (when it has one) clickable. */
function RecoveryStep({ recovery }: { recovery: CreditRecovery }) {
  const sentence = formatCreditRecovery(recovery);
  const at = recovery.url ? sentence.lastIndexOf(recovery.url) : -1;
  if (!recovery.url || at < 0) return <>{sentence}</>;
  return (
    <>
      {sentence.slice(0, at)}
      <a
        className="underline hover:no-underline"
        href={recovery.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {recovery.url}
      </a>
      {sentence.slice(at + recovery.url.length)}
    </>
  );
}

const parseErrorDetails = (details: string | undefined) => {
  if (!details) return null;
  try {
    const parsed = JSON.parse(details);
    return parsed;
  } catch {
    return null;
  }
};

export function ErrorBox({
  message,
  errorDetails,
  onResetChat,
  onEditLastMessage,
  requestTooLargeHistoryExceeded,
  code,
  statusCode: _statusCode,
  isRetryable,
  isMCPJamPlatformError,
  onRetry,
  canTopUp,
  onTopUp,
  creditActionLabel = "Buy credits to keep chatting",
  creditAction,
  askAdminToTopUp,
  walletLocked,
  limitKind,
  retryAfterMs,
  recovery,
  onChangeProtocolVersion,
  onManageOrgProviders,
  isScenarioSession,
  onSignInAndSend,
  organizationId,
  limitViewerContext,
  onAskOwner,
}: ErrorBoxProps) {
  // Only a mounted `ModelSelector` acts on the providers-tab nonce. Hosted
  // study chats run in minimal mode without one, so there the button would
  // do nothing.
  const canOpenProvidersTab = useModelPickerIntentStore(
    (state) => state.providersTabResponderCount > 0,
  );
  const modelPickerIntent = useModelPickerIntentApi();
  const errorDetailsJson = parseErrorDetails(errorDetails);

  const refusalCode = code ?? errorDetailsJson?.code;
  const structuredLimitRefusal = extractLimitRefusal(errorDetailsJson);
  const parsedRetryAfterMs =
    typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs)
      ? retryAfterMs
      : typeof errorDetailsJson?.retryAfterMs === "number" &&
          Number.isFinite(errorDetailsJson.retryAfterMs)
        ? errorDetailsJson.retryAfterMs
        : undefined;
  const recoveryTargetUrl =
    typeof errorDetailsJson?.recovery?.targetUrl === "string"
      ? errorDetailsJson.recovery.targetUrl
      : undefined;
  let activeLimitRefusal: LimitRefusal | null = structuredLimitRefusal;
  if (!activeLimitRefusal) {
    if (refusalCode === AUTO_TOPUP_DECLINED_CODE) {
      activeLimitRefusal = buildAutoTopupDeclinedRefusal({
        summary: message || AUTO_TOPUP_DECLINED_MESSAGE,
        targetUrl: recoveryTargetUrl,
      });
    } else if (isSpendBudgetReachedCode(refusalCode)) {
      activeLimitRefusal = buildSpendBudgetRefusal({
        summary: message || SPEND_BUDGET_REACHED_MESSAGE,
        targetUrl: recoveryTargetUrl,
      });
    } else if (refusalCode === "mcpjam_rate_limit") {
      activeLimitRefusal = buildPlatformCapacityRefusal({
        retryAfterMs: parsedRetryAfterMs,
        summary: message || undefined,
      });
    }
  } else if (
    parsedRetryAfterMs !== undefined &&
    activeLimitRefusal.facts?.retryAfterMs === undefined
  ) {
    activeLimitRefusal = {
      ...activeLimitRefusal,
      facts: {
        ...activeLimitRefusal.facts,
        retryAfterMs: parsedRetryAfterMs,
      },
    };
  }
  const handleLimitNoticeMove = useLimitNoticeActionHandler({
    organizationId,
    refusal: activeLimitRefusal,
    plan: limitViewerContext?.plan,
    onRetry,
    onUseByok: canOpenProvidersTab
      ? () => useModelPickerIntentStore.getState().requestOpenProvidersTab()
      : onManageOrgProviders,
    onSignIn: onSignInAndSend,
    onBuyCredits: onTopUp,
    onAskOwner,
  });
  // The billing banners' buttons report the person's next step, then act.
  const reported =
    (errorCode: BillingErrorCode, action: BillingErrorAction, run?: () => void) =>
    () => {
      if (!isScenarioSession) {
        trackBillingErrorAction({ errorCode, action, activity: "chat" });
      }
      run?.();
    };
  if (refusalCode === "account_suspended") {
    return <div role="alert" className="rounded border border-warning bg-warning/20 p-4 text-warning-foreground">
      Account suspended. <a className="underline" href="mailto:founders@mcpjam.com">Contact support</a> to request a review.
    </div>;
  }
  if (refusalCode === "platform_free_budget_exhausted") {
    const resetAt = errorDetailsJson?.resetAt;
    return <div role="alert" className="flex flex-col gap-2 rounded border border-warning bg-warning/20 p-4 text-warning-foreground">
      <p>MCPJam&apos;s shared free allowance is currently unavailable.</p>
      {typeof resetAt === "number" && Number.isFinite(resetAt) && <p>Resets {new Date(resetAt).toLocaleString()}.</p>}
      <div className="flex gap-2">
        <Button variant="outline" onClick={reported("platform_free_budget_exhausted", "use_own_key", () => modelPickerIntent.getState().requestOpenProvidersTab())}>Use your own API key</Button>
        {canTopUp && onTopUp && <Button variant="outline" onClick={reported("platform_free_budget_exhausted", creditAction ?? "buy_credits", onTopUp)}>{creditActionLabel}</Button>}
      </div>
    </div>;
  }

  if (refusalCode === "free_tier_model_restricted") {
    return (
      <div
        role="alert"
        className="flex flex-col gap-2 rounded border border-warning bg-warning/20 p-4 text-warning-foreground"
      >
        <p>
          This model isn’t included in your free daily allowance.{" "}
          {canTopUp && onTopUp ? "Upgrade your plan or use an organization API key." : "Use an organization API key."}
        </p>
        <div className="flex flex-wrap gap-2">
          {canTopUp && onTopUp && (
            <Button variant="outline" onClick={reported("free_tier_model_restricted", creditAction ?? "upgrade", onTopUp)}>
              Compare plans
            </Button>
          )}
          {onManageOrgProviders && (
            <Button variant="outline" onClick={reported("free_tier_model_restricted", "use_own_key", onManageOrgProviders)}>
              {MANAGE_AI_PROVIDERS}
            </Button>
          )}
        </div>
        {!onManageOrgProviders && <p>Ask an organization admin to add an API key for this model.</p>}
        {onResetChat && <Button variant="outline" onClick={onResetChat}>Reset chat</Button>}
      </div>
    );
  }

  // /stream/org uses provider_auth_error when the upstream provider rejects
  // the organization's key. Other 401s can be session or MCP server errors.
  const orgKeysCode = refusalCode === "provider_auth_error"
    ? "provider_auth_failed"
    : orgKeysRefusalCodeOf(refusalCode);
  const missingSharedModel = refusalCode === "shared_models_unconfigured";
  if (orgKeysCode || missingSharedModel) {
    // The organization requires its own provider keys (or its provider
    // refused). Configuration, not credits: never a top-up, and a retry only
    // for the two refusals that lift on their own.
    const canManage = !!onManageOrgProviders;
    const described = missingSharedModel
      ? {
          title: "Choose an organization model",
          body: canManage
            ? "Choose an organization model or add a provider in AI providers."
            : "Choose an organization model or ask an organization admin to add a provider.",
          remediation: "choose_org_model",
        }
      : describeOrgKeysRefusal(orgKeysCode, canManage ? "admin" : "member");
    const retryable = isRetryableOrgKeysRefusal(orgKeysCode);
    const memberCanAskAdmin =
      !canManage &&
      [
        "choose_org_model",
        "add_org_provider",
        "configure_org_model_role",
        "fix_org_credentials",
      ].includes(described.remediation) &&
      !/organization admin/i.test(described.body);
    return (
      <div
        role="alert"
        data-testid="chat-error-org-keys"
        data-refusal-code={orgKeysCode ?? refusalCode}
        className="flex flex-col gap-3 rounded border border-warning bg-warning/20 p-4 text-warning-foreground"
      >
        {/* The actions wrap under the text once both no longer fit on one
            line (a narrow chat pane), so the text keeps a readable width
            instead of shrinking to a word per line. */}
        <div
          className="flex flex-wrap items-start gap-3"
          data-testid="chat-error-org-keys-layout"
        >
          <CircleAlert className="h-6 w-6 flex-shrink-0 text-warning" />
          <div className="min-w-0 grow basis-64">
            <p className="text-sm font-medium leading-6">{described.title}</p>
            <p className="text-sm leading-6 opacity-90">{described.body}</p>
            {memberCanAskAdmin ? (
              <p className="text-xs leading-5 opacity-90">{ASK_ORG_ADMIN}.</p>
            ) : null}
          </div>
          <div
            className="ml-auto flex flex-wrap items-center gap-2"
            data-testid="chat-error-org-keys-actions"
          >
            {described.remediation === "choose_org_model" &&
            canOpenProvidersTab ? (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  modelPickerIntent.getState().requestOpenProvidersTab()
                }
              >
                Choose an organization model
              </Button>
            ) : null}
            {canManage ? (
              <Button
                type="button"
                variant="outline"
                onClick={onManageOrgProviders}
              >
                {MANAGE_AI_PROVIDERS}
              </Button>
            ) : null}
            {retryable && onRetry ? (
              <Button type="button" variant="outline" onClick={onRetry}>
                <RefreshCw className="h-4 w-4" />
                Retry
              </Button>
            ) : null}
            {onResetChat ? (
              <Button type="button" variant="outline" onClick={onResetChat}>
                Reset chat
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (isProviderNotAllowlistedCode(refusalCode)) {
    // The hosted gateway does not serve this model's provider. Neither a
    // retry nor a new API key changes that, so this banner offers neither:
    // only a different model, or the user's own key for that provider.
    const described = describeProviderNotAllowlisted(message);
    return (
      <div
        role="alert"
        data-testid="chat-error-provider-not-allowlisted"
        className="flex flex-col gap-3 rounded border border-warning bg-warning/20 p-4 text-warning-foreground"
      >
        <div className="flex items-start gap-3">
          <CircleAlert className="h-6 w-6 flex-shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium leading-6">{described.title}</p>
            <p className="text-sm leading-6 opacity-90">{described.oneLine}</p>
            <ul className="mt-1 list-disc pl-5 text-xs leading-5 opacity-90">
              {described.nextSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </div>
          <div className="ml-auto flex flex-shrink-0 flex-wrap items-center gap-2">
            {canOpenProvidersTab ? (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  modelPickerIntent.getState().requestOpenProvidersTab()
                }
              >
                Use your own provider key
              </Button>
            ) : null}
            {onResetChat ? (
              <Button type="button" variant="outline" onClick={onResetChat}>
                Reset chat
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (
    isRequestBodyTooLargeError({
      code: refusalCode,
      message,
      statusCode: _statusCode,
    })
  ) {
    const described = describeRequestBodyTooLarge({
      historyExceedsLimit: requestTooLargeHistoryExceeded,
      limitBytes: extractLimitBytesFromDetails(errorDetails),
    });
    return (
      <div
        role="alert"
        data-testid="chat-error-request-too-large"
        className="flex flex-col gap-3 rounded border border-warning bg-warning/20 p-4 text-warning-foreground"
      >
        <div className="flex items-start gap-3">
          <CircleAlert className="h-6 w-6 flex-shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium leading-6">{described.title}</p>
            <p className="text-sm leading-6 opacity-90">{described.oneLine}</p>
            {described.nextSteps.length > 0 ? (
              <ul className="mt-1 list-disc pl-5 text-xs leading-5 opacity-90">
                {described.nextSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="ml-auto flex flex-shrink-0 flex-wrap items-center gap-2">
            {!requestTooLargeHistoryExceeded && onEditLastMessage ? (
              <Button
                type="button"
                variant="outline"
                onClick={onEditLastMessage}
              >
                Edit message
              </Button>
            ) : null}
            {onResetChat ? (
              <Button type="button" variant="outline" onClick={onResetChat}>
                Start new chat
              </Button>
            ) : null}
          </div>
        </div>
        {errorDetails ? (
          <ErrorDetailsPanel
            details={errorDetails}
            detailsJson={errorDetailsJson}
            tone="warning"
          />
        ) : null}
      </div>
    );
  }

  if (isContextLengthExceededCode(refusalCode)) {
    // The chat no longer fits the model's context window. Retrying sends the
    // same chat into the same refusal, so the banner offers only the fixes.
    const described = describeContextLengthExceeded(errorDetails);
    return (
      <div
        role="alert"
        data-testid="chat-error-context-length-exceeded"
        className="flex flex-col gap-3 rounded border border-warning bg-warning/20 p-4 text-warning-foreground"
      >
        <div className="flex items-start gap-3">
          <CircleAlert className="h-6 w-6 flex-shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium leading-6">{described.title}</p>
            <p className="text-sm leading-6 opacity-90">{described.oneLine}</p>
            <ul className="mt-1 list-disc pl-5 text-xs leading-5 opacity-90">
              {described.nextSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </div>
          <div className="ml-auto flex flex-shrink-0 flex-wrap items-center gap-2">
            {/* The pickers that answer the providers-tab intent answer this
                one too, so their count says whether one can open. */}
            {canOpenProvidersTab ? (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  modelPickerIntent.getState().requestOpenModelPicker()
                }
              >
                Choose another model
              </Button>
            ) : null}
            {onResetChat ? (
              <Button type="button" variant="outline" onClick={onResetChat}>
                Reset chat
              </Button>
            ) : null}
          </div>
        </div>
        {errorDetails ? (
          <ErrorDetailsPanel
            details={errorDetails}
            detailsJson={errorDetailsJson}
            tone="warning"
          />
        ) : null}
      </div>
    );
  }

  // Three priority states for the rate-limit-adjacent variants. Order
  // matters: walletLocked is the highest-priority terminal state (no
  // self-serve recovery), then the concurrency throttle (transient,
  // user-driven retry), then everything else falls back to the existing
  // model-limit / generic error rendering.
  const isWalletLocked = walletLocked === true;
  // The org's admin-set spend budget refused. Terminal like walletLocked
  // (no retry, no top-up) but with a different fix, so it gets its own
  // priority slot rather than borrowing the wallet's copy.
  const isSpendBudgetReached = !isWalletLocked && isSpendBudgetReachedCode(code);
  const isConcurrencyThrottle =
    !isWalletLocked &&
    !isSpendBudgetReached &&
    code === "user_rate_limit" &&
    limitKind === "concurrency";

  const isMCPJamModelLimit =
    !isWalletLocked &&
    !isSpendBudgetReached &&
    !isConcurrencyThrottle &&
    isMCPJamModelLimitError({
      code,
      details: errorDetails,
      message,
      limitKind,
    });

  // Guests and signed-in users alike see the global MCPJamLimitDialog for
  // daily-limit errors; the inline banner stays out of their way. The
  // concurrency carve-out is already handled above via its dedicated
  // transient banner.
  if (isMCPJamModelLimit && !structuredLimitRefusal) {
    return null;
  }

  // Platform and quota errors use warning styling to indicate recoverable state.
  const isPlatformError = isMCPJamPlatformError === true || isMCPJamModelLimit;

  const containerClasses = isPlatformError
    ? "border-warning bg-warning/20 text-warning-foreground"
    : "border-destructive bg-destructive/20 text-destructive";

  const iconClasses = isPlatformError ? "text-warning" : "text-destructive";

  const isAuthError = code === "auth_error";

  const errorLabel = isMCPJamModelLimit
    ? "Free daily credits used up"
    : isPlatformError
    ? "MCPJam platform issue"
    : "An error occurred";
  const errorPrefix = isMCPJamModelLimit ? `${errorLabel}.` : `${errorLabel}:`;

  if (isWalletLocked) {
    // Server has paused this account from spending or topping up. The user
    // cannot self-serve out of this; only support can clear it. Render a
    // dedicated locked-state banner with a contact link — no top-up, no
    // retry, just a way to reach out.
    return (
      <div className="flex flex-col gap-3 border rounded p-4 border-warning bg-warning/20 text-warning-foreground">
        <div className="flex items-start gap-3">
          <ShieldAlert className="h-6 w-6 flex-shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium leading-6">
              Account under review
            </p>
            <p className="text-sm leading-6 opacity-90">
              We&apos;ve paused this account while a recent payment is reviewed.{" "}
              <a
                className="underline hover:no-underline"
                href="mailto:founders@mcpjam.com?subject=MCPJam%20Account%20Review"
              >
                Reach out to support
              </a>{" "}
              to get back in.
            </p>
          </div>
          {onResetChat ? (
            <div className="ml-auto flex flex-shrink-0 flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={onResetChat}>
                Reset chat
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // A declined card stopped auto-reload, a spend cap paused org spending,
  // or MCPJam's shared gateway hit a temporary 429. Route all of them (and
  // any structured LimitRefusal v2 payload) through LimitNotice so users get
  // role/plan-aware recovery instead of a bare Reset chat dead end.
  if (activeLimitRefusal) {
    const resolvedContext: LimitViewerContext = {
      ...limitViewerContext,
      plan: limitViewerContext?.plan ?? "free",
      role: limitViewerContext?.role ?? (askAdminToTopUp ? "member" : "owner"),
      activity: limitViewerContext?.activity ?? "playground",
      organizationId:
        limitViewerContext?.organizationId ?? organizationId ?? undefined,
      topUpEligible: limitViewerContext?.topUpEligible ?? canTopUp,
    };
    return (
      <>
        <LimitNotice
          surface="inline"
          refusal={activeLimitRefusal}
          viewer={resolvedContext}
          onAction={handleLimitNoticeMove}
        />
        {/* The notice's buttons reach support or an owner, not the budget. */}
        {recovery?.action === "raise_budget" ? (
          <p className="mt-2 text-sm text-muted-foreground">
            <RecoveryStep recovery={recovery} />
          </p>
        ) : null}
      </>
    );
  }

  if (isConcurrencyThrottle) {
    // Another credit-funded chat is still in flight server-side. Short
    // wait, then retry — render a transient-feeling banner with a retry
    // button. Top-up doesn't help here; just wait it out.
    const retrySeconds = Math.max(1, Math.ceil((retryAfterMs ?? 0) / 1000));
    return (
      <div className="flex flex-col gap-2 border rounded p-3 border-border bg-muted/40 text-foreground">
        <div className="flex items-start gap-3">
          <CircleAlert className="h-4 w-4 flex-shrink-0 text-muted-foreground mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="text-xs leading-5">
              Another credit-funded chat is finishing. Retry in {retrySeconds}{" "}
              second{retrySeconds === 1 ? "" : "s"}.
            </p>
          </div>
          <div className="ml-auto flex flex-shrink-0 flex-wrap items-center gap-2">
            {onRetry && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRetry}
                className="gap-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("flex flex-col gap-3 border rounded p-4", containerClasses)}
    >
      <div className="flex items-start gap-3">
        <CircleAlert className={cn("h-6 w-6 flex-shrink-0", iconClasses)} />
        <div className="min-w-0 flex-1">
          {isMCPJamModelLimit && !isAuthError ? (
            <>
              <p className="text-sm font-medium leading-6">{errorLabel}</p>
              <p className="text-sm leading-6 opacity-90">{message}</p>
            </>
          ) : (
            // Bounded and scrollable rather than clamped: the formatter
            // summarizes opaque payloads before they reach here, but this is
            // the last line of defense — an unforeseen multi-kilobyte message
            // must cost a scrollbar, never the whole screen.
            <p className="text-sm leading-6 max-h-40 overflow-y-auto break-words">
              {isAuthError ? (
                message
              ) : (
                <>
                  <span className="font-medium">{errorPrefix}</span> {message}
                </>
              )}
            </p>
          )}
          {isPlatformError && !isMCPJamModelLimit && (
            <p className="text-xs opacity-75 mt-0.5">
              This is a temporary issue on our end.
            </p>
          )}
        </div>
        <div className="ml-auto flex flex-shrink-0 flex-wrap items-center gap-2">
          {onSignInAndSend ? (
            <Button type="button" size="sm" onClick={onSignInAndSend}>
              Sign in and send
            </Button>
          ) : null}
          {canTopUp && onTopUp ? (
            <Button type="button" onClick={onTopUp}>
              {creditActionLabel}
            </Button>
          ) : askAdminToTopUp ? (
            <span
              className="self-center text-sm text-muted-foreground"
              data-testid="chat-error-ask-admin"
            >
              Ask an owner or admin to add credits
            </span>
          ) : null}
          {onChangeProtocolVersion ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onChangeProtocolVersion}
              className="gap-1.5"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Change protocol version
            </Button>
          ) : null}
          {isRetryable && onRetry && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRetry}
              className="gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          )}
          {onResetChat ? (
            <Button type="button" variant="outline" onClick={onResetChat}>
              Reset chat
            </Button>
          ) : null}
        </div>
      </div>
      {errorDetails && (
        <ErrorDetailsPanel
          details={errorDetails}
          detailsJson={errorDetailsJson}
          tone={isPlatformError ? "warning" : "destructive"}
        />
      )}
    </div>
  );
}
