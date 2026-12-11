import type { ReactNode } from "react";
import { WebClientWaitingLine } from "@/components/web-clients/WebClientWaitingLine";
import {
  useWebClientSendGate,
  type WebClientSendAdmission,
} from "@/hooks/use-web-client-send-gate";
import { useWebClientsEnabled } from "@/hooks/useWebClientsEnabled";
import { isHostedMode } from "@/lib/apis/mode-client";
import {
  webClientName,
  webClientVendorOfHost,
} from "@/lib/web-accounts/clients";
import { webClientNeedsSignInLead } from "@/shared/web-clients";

/**
 * The Playground's send gate for Claude web and ChatGPT web on this
 * computer: a prompt waits for the sign-in and the relay, then sends by
 * itself in the chat it was sent in. Off on a hosted Inspector and in
 * compare mode, where `admit` lets every send through.
 */
export function usePlaygroundWebClientGate({
  hostConfig,
  compareMode,
  chatSessionId,
  send,
  restore,
}: {
  hostConfig:
    { harness?: string | null; agentLoop?: string | null } | undefined;
  compareMode: boolean;
  chatSessionId: string;
  send: (text: string) => void;
  restore: (text: string) => void;
}): {
  admit: (text: string) => Promise<WebClientSendAdmission>;
  /** The line above the composer, while a prompt waits or after one came back. */
  waitingLine: ReactNode;
  /** "Sign in and send" for a turn the site signed out of; `undefined` otherwise. */
  signInAndSendAfter: (
    errorMessage: string | undefined,
    lastUserText: string,
  ) => (() => void) | undefined;
} {
  const enabled = useWebClientsEnabled();
  const vendor = enabled ? webClientVendorOfHost(hostConfig ?? {}) : undefined;
  const active = !isHostedMode() && !compareMode && vendor !== undefined;
  const gate = useWebClientSendGate({
    vendor,
    active,
    chatSessionId,
    send,
    restore,
  });
  return {
    admit: gate.admit,
    waitingLine:
      gate.waiting || gate.parked || gate.notice ? (
        <WebClientWaitingLine vendor={vendor} gate={gate} />
      ) : null,
    signInAndSendAfter: (errorMessage, lastUserText) =>
      active &&
      vendor &&
      lastUserText &&
      errorMessage?.startsWith(webClientNeedsSignInLead(webClientName(vendor)))
        ? () => gate.signInAndSend(lastUserText)
        : undefined,
  };
}
