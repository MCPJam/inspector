import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { track } from "@/lib/analytics";

import { clearPendingTopup, peekPendingTopup } from "@/hooks/useCreditTopup";
import { usePaymentsHistory } from "@/hooks/usePaymentsHistory";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";

interface UseCreditTopupReturnFlowOptions {
  /** Active chat session id used to validate the pending stash on success. */
  chatSessionId: string;
  /** Hook into the chat session's send to replay the user's last message. */
  sendMessage: (args: { text: string }) => void;
}

/**
 * Handles the chat-side fallout from a hosted-checkout return:
 *
 * - On `?topup=cancelled`: strip the URL params and leave the pending
 *   stash alone (a retry within the TTL window should still resend the
 *   queued message).
 * - On `?topup=success`: strip the URL params, peek the stash
 *   (non-destructive), and try to resend the user's queued message. The
 *   stash is only cleared after the resend reports back successfully —
 *   if `sendMessage` throws synchronously the stash is preserved so the
 *   user can retry.
 *
 * Runs once on mount. `chatSessionId` and `sendMessage` are captured
 * from the initial render — `chatSessionId` is stable for the lifetime
 * of the chat session, and a new `sendMessage` reference would imply a
 * fresh mount anyway.
 */
export interface PendingTopupResend {
  message: string;
}

export interface CreditTopupReturnFlowState {
  pendingResend: PendingTopupResend | null;
  retryResend: () => void;
  dismissResend: () => void;
}

export function useCreditTopupReturnFlow({
  chatSessionId,
  sendMessage,
}: UseCreditTopupReturnFlowOptions): CreditTopupReturnFlowState {
  const [pendingResend, setPendingResend] = useState<PendingTopupResend | null>(
    null,
  );
  const sendMessageRef = useRef(sendMessage);
  sendMessageRef.current = sendMessage;

  const retryResend = useCallback(() => {
    setPendingResend((current) => {
      if (!current) return null;
      try {
        sendMessageRef.current({ text: current.message });
        clearPendingTopup();
        return null;
      } catch {
        return current;
      }
    });
  }, []);

  const dismissResend = useCallback(() => {
    clearPendingTopup();
    setPendingResend(null);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const topupParam = params.get("topup");
    if (topupParam !== "success" && topupParam !== "cancelled") return;

    params.delete("topup");
    params.delete("session_id");
    const search = params.toString();
    const cleanedUrl = window.location.pathname + (search ? `?${search}` : "");
    window.history.replaceState(null, "", cleanedUrl);

    if (topupParam === "cancelled") {
      const pending = peekPendingTopup();
      track("credit_topup_return_cancelled", {
        location: "credit_topup_return",
        ...(pending ? { organization_id: pending.organizationId } : {}),
        had_pending_stash: pending !== null,
      });
      return;
    }

    useMCPJamLimitDialogStore.getState().clearOutOfCreditsHit();

    const pending = peekPendingTopup();
    const hadPendingStash = pending !== null;
    let chatSessionMatched = false;
    let resendExecuted = false;

    if (pending) {
      chatSessionMatched = pending.chatSessionId === chatSessionId;
      if (!chatSessionMatched) {
        clearPendingTopup();
      } else {
        try {
          sendMessage({ text: pending.message });
          resendExecuted = true;
          toast.success("Credits added — resuming your message.");
          clearPendingTopup();
        } catch {
          setPendingResend({ message: pending.message });
        }
      }
    }

    track("credit_topup_return_success", {
      location: "credit_topup_return",
      ...(pending ? { organization_id: pending.organizationId } : {}),
      had_pending_stash: hadPendingStash,
      chat_session_matched: chatSessionMatched,
      resend_executed: resendExecuted,
    });
    // Run once on mount; see fn-level comment for the rationale on the
    // captured arguments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { pendingResend, retryResend, dismissResend };
}

export const TOPUP_RETURN_PENDING_MESSAGE =
  "Confirming your payment. Wait for the confirmation before you tell an agent to continue.";

export const TOPUP_RETURN_SUCCESS_MESSAGE =
  "Credits added. If an agent sent you here, go back and tell it to continue.";

/** One toast, updated in place from pending to confirmed. */
const TOPUP_RETURN_TOAST_ID = "credit-topup-return";

/**
 * Surface-agnostic variant for non-chat pages (e.g. the org billing tab):
 * strip the topup query params, emit a PostHog return event, and surface a
 * confirmation toast once the payment history shows the checkout's credits
 * granted. Stripe can redirect before its webhook grants them, so a pending
 * message stands in until then. Does NOT touch the pending message stash —
 * that belongs to the chat surface and a billing-initiated round trip has no
 * queued message to resend.
 */
interface UseCreditTopupReturnFlowBillingOptions {
  enabled?: boolean;
  organizationId?: string | null;
}

export function useCreditTopupReturnFlowBilling({
  enabled = true,
  organizationId,
}: UseCreditTopupReturnFlowBillingOptions = {}): void {
  // The Stripe checkout session the return came back from, until its grant
  // shows up in the payment history.
  const [awaitingSessionId, setAwaitingSessionId] = useState<string | null>(
    null,
  );
  // Clearing awaitingSessionId re-runs the effect, which must not handle the
  // same return again if the URL still carries its params.
  const handledReturnRef = useRef(false);
  const { entries } = usePaymentsHistory(
    awaitingSessionId ? organizationId : null,
  );

  useEffect(() => {
    // The return's params are already stripped while its grant is awaited.
    if (awaitingSessionId) {
      if (
        entries?.some(
          (entry) =>
            entry.sessionId === awaitingSessionId &&
            entry.status === "succeeded",
        )
      ) {
        setAwaitingSessionId(null);
        toast.success(TOPUP_RETURN_SUCCESS_MESSAGE, {
          id: TOPUP_RETURN_TOAST_ID,
        });
      }
      return;
    }
    if (!enabled || handledReturnRef.current) return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const topupParam = params.get("topup");
    if (topupParam !== "success" && topupParam !== "cancelled") return;
    handledReturnRef.current = true;
    const sessionId = params.get("session_id");

    params.delete("topup");
    params.delete("session_id");
    const search = params.toString();
    const cleanedUrl = window.location.pathname + (search ? `?${search}` : "");
    window.history.replaceState(null, "", cleanedUrl);

    if (topupParam === "cancelled") {
      track("credit_topup_return_cancelled", {
        location: "credit_topup_return_billing",
        organization_id: organizationId,
      });
      return;
    }

    useMCPJamLimitDialogStore.getState().clearOutOfCreditsHit();

    // A credit refusal sends an agent's user here to top up, and the agent
    // waits to be told to continue: it never retries on its own.
    toast.info(TOPUP_RETURN_PENDING_MESSAGE, { id: TOPUP_RETURN_TOAST_ID });
    if (sessionId) setAwaitingSessionId(sessionId);
    track("credit_topup_return_success", {
      location: "credit_topup_return_billing",
      organization_id: organizationId,
    });
  }, [enabled, organizationId, awaitingSessionId, entries]);
}
