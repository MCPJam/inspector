import { useCallback, useEffect, useRef, useState } from "react";
import {
  acknowledgeLocalAutoApprove,
  fetchLocalHarnessAvailability,
  type LocalHarnessClientId,
} from "@/lib/local-harness-consent";

/**
 * Consent is checked against server state before a send unless the polled
 * availability already shows it; the chat route enforces it either way, and
 * its typed refusal reopens this dialog. The toggle is only a preference.
 */
export function useLocalAutoApproveConsent(args: {
  enabled: boolean;
  ready: boolean;
  projectId: string | null | undefined;
  harnessId: LocalHarnessClientId;
  scopeKey: string;
  acknowledged: boolean;
  compareHarnesses?: readonly LocalHarnessClientId[];
  onCancel: () => void;
  onAcknowledged: () => void;
}) {
  const [promptHarness, setPromptHarness] =
    useState<LocalHarnessClientId | null>(null);
  const pending = useRef<Array<(allowed: boolean) => void>>([]);
  const currentScope = useRef(args.scopeKey);
  currentScope.current = args.scopeKey;
  const enabled = useRef(args.enabled);
  const isCompare = args.compareHarnesses !== undefined;
  enabled.current = args.enabled || isCompare;
  const checkingCompare = useRef(false);
  const acceptedScope = useRef<string | null>(null);
  const settle = useCallback((allowed: boolean) => {
    setPromptHarness(null);
    for (const resolve of pending.current.splice(0)) resolve(allowed);
  }, []);
  useEffect(() => {
    acceptedScope.current = null;
    settle(false);
    return () => {
      for (const resolve of pending.current.splice(0)) resolve(false);
    };
  }, [args.scopeKey, settle]);
  useEffect(() => {
    if (isCompare) return;
    if (!args.enabled) {
      settle(false);
      return;
    }
    if (
      args.ready &&
      !args.acknowledged &&
      acceptedScope.current !== args.scopeKey
    )
      setPromptHarness(args.harnessId);
  }, [isCompare, args.enabled, args.ready, args.acknowledged, args.scopeKey, args.harnessId, settle]);
  const request = useCallback((harnessId = args.harnessId) => {
    setPromptHarness(harnessId);
    return new Promise<boolean>((resolve) => pending.current.push(resolve));
  }, [args.harnessId]);
  const ensure = useCallback(async (forCompare = false) => {
    const compare = forCompare ? args.compareHarnesses : undefined;
    const harnesses = compare ?? (args.enabled && !args.acknowledged ? [args.harnessId] : []);
    const scope = args.scopeKey;
    if (currentScope.current !== scope) return false;
    if (harnesses.length === 0) return true;
    if (!args.projectId || (compare && checkingCompare.current)) return false;
    if (compare) checkingCompare.current = true;
    try {
      for (const harnessId of harnesses) {
        if (currentScope.current !== scope || !enabled.current) return false;
        const result = await fetchLocalHarnessAvailability(args.projectId, harnessId);
        if (currentScope.current !== scope || !enabled.current) return false;
        if (!result.ok) {
          if (compare && result.kind === "not-found") continue;
          throw new Error(result.message);
        }
        if (compare && result.availability.consentRevoked) return false;
        if (compare && result.availability.preferredVenue !== "local") continue;
        if (result.availability.autoApproveAcknowledged !== true && !(await request(harnessId))) return false;
      }
      return currentScope.current === scope && enabled.current;
    } finally {
      if (compare) checkingCompare.current = false;
    }
  }, [
    args.enabled,
    args.acknowledged,
    args.projectId,
    args.scopeKey,
    args.harnessId,
    args.compareHarnesses,
    request,
  ]);
  const approve = useCallback(async () => {
    if (!promptHarness) return;
    if (!args.projectId) throw new Error("Choose a project first");
    const scope = args.scopeKey;
    await acknowledgeLocalAutoApprove(args.projectId, promptHarness);
    if (currentScope.current !== scope) return;
    acceptedScope.current = scope;
    args.onAcknowledged();
    settle(true);
  }, [
    args.projectId,
    promptHarness,
    args.scopeKey,
    args.onAcknowledged,
    settle,
  ]);
  const cancel = useCallback(() => {
    if (!isCompare) args.onCancel();
    settle(false);
  }, [isCompare, args.onCancel, settle]);
  return { open: promptHarness !== null, promptHarness, ensure, request, approve, cancel };
}
