import { useMemo } from "react";
import { AuthChallengeCard } from "@/components/auth-challenge/AuthChallengeCard";
import { TRANSCRIPT_COLUMN_CLASS } from "@/components/chat-v2/thread";
import type { AuthChallengeCard as AuthChallengeCardModel } from "@/lib/auth-challenge-lifecycle";
import type { ServerWithName } from "@/state/app-types";
import type {
  ClientIntentInput,
  IntentReceipt,
  PendingItem,
  SignInCard,
} from "@/shared/client-session/types";
import {
  ClientPageServicesProvider,
  useClientPageServices,
} from "./client-page-services";

/**
 * The client's own sign-in card for a server that asked the person to sign
 * in, for a session whose messages don't carry it, such as a run's. Connect
 * and Not now go through the session; on a page whose person can't decide,
 * such as a run's model under test, the card is drawn inert.
 */
export function SignInPart({
  item,
  card,
  inert,
  send,
}: {
  item: Extract<PendingItem, { kind: "sign-in" }>;
  card: SignInCard;
  inert: boolean;
  send: (input: ClientIntentInput) => Promise<IntentReceipt>;
}) {
  const services = useClientPageServices();
  const { ownerId, requestId, serverId } = item;
  const scoped = useMemo(() => {
    const request = { ownerId, requestId };
    return {
      ...services,
      signIn: {
        ...services.signIn,
        connect: async () => {
          const receipt = await send({
            kind: "sign-in",
            request,
            action: "open",
          });
          return receipt.ok
            ? { kind: "started" as const }
            : { kind: "refused" as const };
        },
        dismiss: () =>
          void send({ kind: "sign-in", request, action: "dismiss" }),
      },
    };
  }, [services, send, ownerId, requestId]);
  const model: AuthChallengeCardModel = {
    key: requestId,
    serverName: card.serverName,
    serverOrigin: card.serverOrigin,
    surface: "chat",
    operation: { method: "tools/call", operation: card.toolName },
    signal: card.signal,
    // Nothing holds the call to run again, so the card says to run it again.
    action: "notify",
    readOnly: false,
    explanation: card.explanation,
    expiresAt: card.expiresAt,
    // The card reads no attempt of its own: its Connect goes to the session.
    attempt: { projectId: "", serverId, surface: "chat", callId: requestId },
  };
  // The connected server the card names, so its Connect looks as the client's.
  const server: ServerWithName = {
    name: card.serverName,
    config: { url: card.serverOrigin },
    lastConnectionTime: new Date(0),
    connectionStatus: "connected",
    retryCount: 0,
  };
  return (
    <div
      inert={inert}
      data-client-part="sign-in"
      // Spaced from the reply above as the chat's cards under a message are.
      className={`${TRANSCRIPT_COLUMN_CLASS} pt-3`}
    >
      <ClientPageServicesProvider value={scoped}>
        <AuthChallengeCard card={model} server={server} />
      </ClientPageServicesProvider>
    </div>
  );
}
