import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { isToolUIPart, type UIMessage } from "ai";
import { useSoftQuery } from "./use-soft-query";
import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Harness } from "@mcpjam/sdk/host-config/internal";
import { toast } from "sonner";
import { reportCaught } from "@/lib/error-reporting";
import { STOPPED_HARNESS_APPROVAL_REASON } from "@/lib/transcript-tool-approvals";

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

/** A retained lease can outlast a page reload. Keep the transcript readable
 * while the subscription resolves, including when a Stop races setup cleanup. */
export function useStoppedTurnSendBlock(owner: Owner | null, member: boolean | undefined, subject?: string) {
  const convex = useConvex();
  const check = useMemo(() => ({
    owner,
    subject,
    member: undefined as boolean | undefined,
    blocked: undefined as boolean | undefined,
  }), [owner, subject]);
  const { data, error } = useSoftQuery<boolean>(
    "harnessApprovalCancellation:stoppedTurnBlocksSend", owner && member ? owner : "skip",
  );
  if (member !== undefined) check.member = member;
  if (data !== undefined) check.blocked = data;
  if (member === false || error) check.blocked = undefined;
  const status = () => {
    if (!owner || check.member === false) return null;
    if (error) return "Couldn't check whether this chat can continue. Refresh the page to try again.";
    const blocked = data ?? check.blocked;
    if (blocked === undefined) return "Checking whether this chat can continue.";
    return blocked ? UNKNOWN_TURN_NOTICE : null;
  };
  const reason = status();
  const currentReason = useRef(reason);
  currentReason.current = reason;
  const latestCheck = useRef(check);
  latestCheck.current = check;
  const waitForOwner = useRef<() => Promise<boolean>>(() => Promise.resolve(true));
  waitForOwner.current = async () => {
    if (!owner || !member || data !== undefined || error) return !currentReason.current;
    try {
      check.blocked = await convex.query(makeFunctionReference<"query", Owner, boolean>(
        "harnessApprovalCancellation:stoppedTurnBlocksSend"), owner);
    } catch (failure) {
      reportCaught(failure, { source: "harness_branch_owner_check" });
      toast.error("Couldn't check whether this chat can continue. Refresh the page to try again.");
      return false;
    }
    if (latestCheck.current !== check || check.member !== true) return false;
    if (currentReason.current === "Checking whether this chat can continue.") currentReason.current = status();
    return !currentReason.current;
  };
  return { reason, currentReason, waitForOwner };
}

export function pendingHarnessApprovalIds(messages: UIMessage[]): string[] {
  return messages.flatMap((message) => message.parts.flatMap((part) =>
    isToolUIPart(part) && part.state === "approval-requested" ? [part.approval.id] : [],
  ));
}

export function closeCancelledHarnessApprovals(messages: UIMessage[], ids: string[]): UIMessage[] {
  return messages.map((message) => ({ ...message, parts: message.parts.map((part) =>
    isToolUIPart(part) && part.state === "approval-requested" && ids.includes(part.approval.id)
      ? { ...part, state: "output-denied" as const,
          approval: { ...part.approval, approved: false as const, reason: STOPPED_HARNESS_APPROVAL_REASON } }
      : part,
  ) }));
}

export function useHarnessApprovalStop({ owner, messages, setMessages, dispatchBlocked }: {
  dispatchBlocked: { current: boolean };
  owner: Owner | null;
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
  const approvalIds = useMemo(() => owner ? pendingHarnessApprovalIds(messages) : [], [messages, owner]);
  const approvalIdsKey = JSON.stringify(approvalIds);

  // Rehydrating a saved transcript must not restore an ended approval card.
  useEffect(() => {
    if (!owner || approvalIdsKey === "[]") return;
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
  }, [convex, owner, approvalIdsKey, setMessages]);

  const stopApproval = useCallback(async () => {
    if (!owner || !approvalIds.length || inFlight.current) return;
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
  }, [convex, owner, ownerKey, approvalIds, setMessages]);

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

  return { stopActiveTurn, stopFailed, canStopApproval: Boolean(owner && approvalIds.length), stopping, stopApproval };
}
