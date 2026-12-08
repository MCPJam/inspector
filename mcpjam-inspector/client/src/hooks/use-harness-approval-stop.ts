import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { isToolUIPart, type UIMessage } from "ai";
import { useSoftQuery } from "./use-soft-query";
import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Harness } from "@mcpjam/sdk/host-config/internal";
import { toast } from "sonner";
import { reportCaught } from "@/lib/error-reporting";
import { REVOKED_LOCAL_FOLDER_APPROVAL_REASON, STOPPED_HARNESS_APPROVAL_REASON } from "@/lib/transcript-tool-approvals";

type Owner = { projectId: string; harnessId: Harness; chatSessionId: string };
const cancelledQuery = makeFunctionReference<"query", Owner, string[]>(
  "harnessApprovalCancellation:cancelledApprovals",
);
const cancelMutation = makeFunctionReference<
  "mutation", Owner & { approvalIds: string[] }, "cancelled" | "already-continuing"
>("harnessApprovalCancellation:cancelPendingApproval");

const cancelActiveMutation = makeFunctionReference<
  "mutation", Owner & { requestId: string; approvalIds?: string[] }, null
>("harnessApprovalCancellation:cancelActiveTurn");

export const UNKNOWN_TURN_NOTICE = "MCPJam couldn't confirm whether the last action completed. Check its result on the server before trying again.";
export const OTHER_CHAT_UNKNOWN_TURN_NOTICE = "An action in another chat or pane has an unknown result. Check it on the server before you retry it here.";

type OtherChats = { projectId: string; chatSessionId: string };
const otherChatQuery = makeFunctionReference<"query", OtherChats, boolean>(
  "harnessApprovalCancellation:stoppedTurnInOtherChat",
);
const checkedOtherChatsMutation = makeFunctionReference<"mutation", OtherChats, null>(
  "harnessApprovalCancellation:confirmStoppedTurnsChecked",
);

/** A retained lease can outlast a page reload. Keep the transcript readable
 * while the subscription resolves, including when a Stop races setup cleanup. */
export function useStoppedTurnSendBlock(owner: Owner | null, member: boolean | undefined, subject?: string) {
  const convex = useConvex();
  const check = useMemo(() => ({
    owner,
    subject,
    member: undefined as boolean | undefined,
    blocked: undefined as boolean | undefined,
    elsewhere: undefined as boolean | undefined,
  }), [owner, subject]);
  const { data, error: ownError } = useSoftQuery<boolean>(
    "harnessApprovalCancellation:stoppedTurnBlocksSend", owner && member ? owner : "skip",
  );
  // A retry from a fresh chat would otherwise repeat an unknown write unseen.
  const otherChats = owner && member ? { projectId: owner.projectId, chatSessionId: owner.chatSessionId } : null;
  const { data: elsewhere, error: elsewhereError } = useSoftQuery<boolean>(
    "harnessApprovalCancellation:stoppedTurnInOtherChat", otherChats ?? "skip",
  );
  const error = ownError ?? elsewhereError;
  if (member !== undefined) check.member = member;
  if (data !== undefined) check.blocked = data;
  if (elsewhere !== undefined) check.elsewhere = elsewhere;
  if (member === false || error) check.blocked = check.elsewhere = undefined;
  const status = () => {
    if (!owner || check.member === false) return null;
    if (error) return "Couldn't check whether this chat can continue. Refresh the page to try again.";
    const blocked = data ?? check.blocked;
    const blockedElsewhere = elsewhere ?? check.elsewhere;
    if (blocked) return UNKNOWN_TURN_NOTICE;
    if (blocked === undefined || blockedElsewhere === undefined) return "Checking whether this chat can continue.";
    return blockedElsewhere ? OTHER_CHAT_UNKNOWN_TURN_NOTICE : null;
  };
  const reason = status();
  const currentReason = useRef(reason);
  currentReason.current = reason;
  const latestCheck = useRef(check);
  latestCheck.current = check;
  const waitForOwner = useRef<() => Promise<boolean>>(() => Promise.resolve(true));
  waitForOwner.current = async () => {
    if (!owner || !member || (data !== undefined && elsewhere !== undefined) || error) return !currentReason.current;
    try {
      [check.blocked, check.elsewhere] = await Promise.all([
        convex.query(makeFunctionReference<"query", Owner, boolean>(
          "harnessApprovalCancellation:stoppedTurnBlocksSend"), owner),
        convex.query(otherChatQuery, { projectId: owner.projectId, chatSessionId: owner.chatSessionId }),
      ]);
    } catch (failure) {
      reportCaught(failure, { source: "harness_branch_owner_check" });
      toast.error("Couldn't check whether this chat can continue. Refresh the page to try again.");
      return false;
    }
    if (latestCheck.current !== check || check.member !== true) return false;
    if (currentReason.current === "Checking whether this chat can continue.") currentReason.current = status();
    return !currentReason.current;
  };
  const [confirming, setConfirming] = useState(false);
  const confirmOtherChatsChecked = useCallback(async () => {
    if (!owner) return;
    setConfirming(true);
    try {
      await convex.mutation(checkedOtherChatsMutation, { projectId: owner.projectId, chatSessionId: owner.chatSessionId });
    } catch (failure) {
      reportCaught(failure, { source: "harness_other_chat_unknown_checked" });
      toast.error("Couldn't save that you checked the other chat. Try again.");
    } finally {
      setConfirming(false);
    }
  }, [convex, owner]);
  return { reason, currentReason, waitForOwner, confirmOtherChatsChecked, confirming };
}

export function pendingHarnessApprovalIds(messages: UIMessage[]): string[] {
  return messages.flatMap((message) => message.parts.flatMap((part) =>
    isToolUIPart(part) && part.state === "approval-requested" ? [part.approval.id] : [],
  ));
}

function latestApprovalResponseIds(messages: UIMessage[]): string[] {
  const lastMessage = messages.at(-1);
  if (lastMessage?.role !== "assistant") return [];
  const { parts } = lastMessage;
  const stepStart = parts.reduce((last, part, index) =>
    part.type === "step-start" ? index : last, -1);
  return parts.slice(stepStart + 1).flatMap((part) =>
    isToolUIPart(part) && part.state === "approval-responded" ? [part.approval.id] : [],
  );
}

export function closeCancelledHarnessApprovals(messages: UIMessage[], ids: string[], reason = STOPPED_HARNESS_APPROVAL_REASON, refusedIds: string[] = []): UIMessage[] {
  return messages.map((message) => ({ ...message, parts: message.parts.map((part) =>
    isToolUIPart(part) && (
      (part.state === "approval-requested" && ids.includes(part.approval.id)) ||
      (part.state === "approval-responded" && refusedIds.includes(part.approval.id))
    )
      ? { ...part, state: "output-denied" as const,
          approval: { ...part.approval, approved: false as const, reason } }
      : part,
  ) }));
}

export function useHarnessApprovalStop({ owner, messages, setMessages, dispatchBlocked, localConsentRevoked = false, consentRevokedError = false }: {
  dispatchBlocked: { current: boolean };
  owner: Owner | null;
  localConsentRevoked?: boolean;
  consentRevokedError?: boolean;
  messages: UIMessage[];
  setMessages: Dispatch<SetStateAction<UIMessage[]>>;
}) {
  const convex = useConvex();
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const ownerKey = JSON.stringify(owner);
  const currentOwner = useRef(ownerKey);
  const stopGeneration = useRef(0);
  useLayoutEffect(() => { currentOwner.current = ownerKey; stopGeneration.current++; dispatchBlocked.current = false; setStopping(false); setStopFailed(false); }, [ownerKey, dispatchBlocked]);
  const inFlight = useRef(false);
  const consentRevoked = localConsentRevoked || consentRevokedError;
  const approvalIds = useMemo(() => owner || consentRevoked ? pendingHarnessApprovalIds(messages) : [], [messages, owner, consentRevoked]);
  const approvalIdsKey = JSON.stringify(approvalIds);
  const refusedIds = consentRevokedError ? latestApprovalResponseIds(messages) : [];
  const refusedIdsKey = JSON.stringify(refusedIds);
  const currentApprovalIds = useRef({ approvalIds, refusedIds });
  currentApprovalIds.current = { approvalIds, refusedIds };
  // Rehydrating a saved transcript must not restore an ended approval card.
  useEffect(() => {
    if (approvalIdsKey === "[]" && refusedIdsKey === "[]") return;
    if (consentRevoked) {
      const { approvalIds, refusedIds } = currentApprovalIds.current;
      setMessages((current) => closeCancelledHarnessApprovals(
        current, approvalIds, REVOKED_LOCAL_FOLDER_APPROVAL_REASON, refusedIds,
      ));
      if (owner) {
        void convex.mutation(cancelMutation, { ...owner, approvalIds: [...approvalIds, ...refusedIds] }).catch((error: unknown) => {
          reportCaught(error, { source: "local_harness_consent_cancel_approval" });
        });
      }
      return;
    }
    if (!owner) return;
    let active = true;
    void convex.query(cancelledQuery, owner).then((ids) => {
      if (active && ids?.length) {
        setMessages((current) => pendingHarnessApprovalIds(current).some((id) => ids.includes(id))
          ? closeCancelledHarnessApprovals(current, ids) : current);
      }
    }).catch((error: unknown) => {
      reportCaught(error, { source: "harness_cancelled_approvals" });
    });
    return () => { active = false; };
  }, [convex, owner, approvalIdsKey, refusedIdsKey, setMessages, consentRevoked]);

  const stopApproval = useCallback(async () => {
    if (!owner || consentRevoked || !approvalIds.length || inFlight.current) return;
    inFlight.current = true;
    setStopping(true);
    try {
      const result = await convex.mutation(cancelMutation, { ...owner, approvalIds });
      if (currentOwner.current !== ownerKey) return;
      if (result !== "cancelled") {
        toast.error("This action has already been answered. Refresh the conversation.");
        return;
      }
      setMessages((current) => closeCancelledHarnessApprovals(current, approvalIds));
    } catch (error) {
      reportCaught(error, { source: "harness_stop_approval" });
      toast.error("Could not stop this action. Try again.");
    } finally {
      inFlight.current = false;
      setStopping(false);
    }
  }, [convex, owner, ownerKey, approvalIds, setMessages, consentRevoked]);

  const stopActiveTurn = useCallback(async (requestId: string) => {
    if (!owner) return;
    const generation = ++stopGeneration.current;
    const isCurrent = () => currentOwner.current === ownerKey && stopGeneration.current === generation;
    dispatchBlocked.current = true;
    setStopping(true);
    setStopFailed(false);
    try {
      const lastUser = messages.map((message) => message.role).lastIndexOf("user");
      const approvalIds = messages.slice(lastUser + 1).flatMap((message) =>
        message.parts.flatMap((part) =>
          isToolUIPart(part) && part.state === "approval-responded" ? [part.approval.id] : [],
        ),
      );
      await convex.mutation(cancelActiveMutation, {
        ...owner, requestId, ...(approvalIds.length ? { approvalIds } : {}),
      });
      const cancelled = await convex.query(cancelledQuery, owner);
      if (isCurrent()) {
        setMessages((current) => closeCancelledHarnessApprovals(current, cancelled));
        dispatchBlocked.current = false;
      }
    } catch (error) {
      if (isCurrent()) setStopFailed(true);
      reportCaught(error, { source: "harness_stop_active_turn" });
      toast.error("Could not confirm Stop. Refresh this conversation before continuing.");
    } finally {
      if (isCurrent()) setStopping(false);
    }
  }, [convex, owner, ownerKey, messages, setMessages, dispatchBlocked]);

  return { stopActiveTurn, stopFailed, canStopApproval: Boolean(owner && !consentRevoked && approvalIds.length), stopping, stopApproval };
}
