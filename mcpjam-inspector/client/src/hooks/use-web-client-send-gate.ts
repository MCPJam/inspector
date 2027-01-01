import { useRef, useState } from "react";
import { toast } from "sonner";
import {
  failureText,
  readyToSend,
  waitUntilSendable,
  type LocalSendOutcome,
  type LocalSendWait,
} from "@/lib/web-accounts/local-send-gate";
import { showLocalWebClientSignIn } from "@/lib/web-accounts/local-sign-in";
import { webClientSite } from "@/lib/web-accounts/clients";
import { useActiveChatSessionStore } from "@/stores/active-chat-session-store";
import { useLocalWebClientStore } from "@/stores/local-web-client-store";
import type { WebClientVendor } from "@/shared/web-clients";

type Settled = Exclude<LocalSendOutcome, { kind: "cancelled" }>;

/**
 * Cancels a held prompt when the person leaves the Playground: its composer
 * goes with it, and the prompt would send where nobody sees it. Switching
 * chats clears the open chat only until the next one is set, so it is read
 * again after both.
 */
function cancelOnLeave(controller: AbortController): () => void {
  return useActiveChatSessionStore.subscribe(() =>
    queueMicrotask(() => {
      if (useActiveChatSessionStore.getState().sessionId === null)
        controller.abort();
    }),
  );
}

/** A prompt waiting for the sign-in or the relay, in the chat it was sent in. */
interface HeldPrompt {
  text: string;
  vendor: WebClientVendor;
  wait: LocalSendWait;
  controller: AbortController;
  /** Set when it settled while another chat was open: it waits for this one. */
  parked?: Settled;
}

/** `held`: the gate took the prompt and sends it later. `refused`: it stays in the composer. */
export type WebClientSendAdmission = "send" | "held" | "refused";

export type WebClientSendGate = ReturnType<typeof useWebClientSendGate>;

/**
 * The Playground send for Claude web and ChatGPT web on a local Inspector.
 * A prompt holds per chat while the sign-in window is open or the relay
 * connects, then sends by itself if its chat is still open. One that settles
 * while another chat is open never goes there: it waits in its own chat for
 * the person to send it. Leaving the Playground cancels what waits there.
 */
export function useWebClientSendGate(props: {
  vendor: WebClientVendor | undefined;
  /** Local Inspector with a web client selected. */
  active: boolean;
  chatSessionId: string;
  send: (text: string) => void;
  /** Puts a prompt back in the active chat's composer. */
  restore: (text: string) => void;
}) {
  const { vendor, active, chatSessionId } = props;
  const [holds, setHolds] = useState<Record<string, HeldPrompt>>({});
  const [notices, setNotices] = useState<Record<string, string | undefined>>(
    {},
  );
  // Read when a wait settles, after renders this hook can't see.
  const live = useRef({ ...props, holds });
  live.current = { ...props, holds };

  const setNotice = (chatId: string, message?: string) =>
    setNotices((current) => ({ ...current, [chatId]: message }));
  const updateHold = (
    chatId: string,
    controller: AbortController,
    change?: Partial<HeldPrompt>,
  ) =>
    setHolds((current) => {
      if (current[chatId]?.controller !== controller) return current;
      const next = { ...current };
      if (change) next[chatId] = { ...current[chatId], ...change };
      else delete next[chatId];
      return next;
    });

  /** Sends or hands back a settled prompt; its chat is the open one. */
  const deliver = (chatId: string, held: HeldPrompt, outcome: Settled) => {
    updateHold(chatId, held.controller);
    const now = live.current;
    if (outcome.kind === "send" && now.active && now.vendor === held.vendor)
      return now.send(held.text);
    now.restore(held.text);
    if (outcome.kind === "failed") setNotice(chatId, outcome.message);
  };

  const hold = (
    chatId: string,
    text: string,
    holdVendor: WebClientVendor,
    signInFirst: boolean,
  ) => {
    const controller = new AbortController();
    const wait: LocalSendWait = {
      phase: signInFirst ? "signing_in" : "checking",
    };
    const held: HeldPrompt = { text, vendor: holdVendor, controller, wait };
    setHolds((current) => ({ ...current, [chatId]: held }));
    setNotice(chatId);
    const stopWatching = cancelOnLeave(controller);
    const store = useLocalWebClientStore.getState();
    void waitUntilSendable({
      vendor: holdVendor,
      readStatus: () => store.refresh(holdVendor),
      signIn: () => store.signIn(holdVendor),
      onWait: (next) => updateHold(chatId, controller, { wait: next }),
      signal: controller.signal,
      signInFirst,
    }).then((outcome) => {
      stopWatching();
      if (outcome.kind === "cancelled") return;
      if (live.current.holds[chatId]?.controller !== controller) return;
      if (live.current.chatSessionId === chatId) deliver(chatId, held, outcome);
      else updateHold(chatId, controller, { parked: outcome });
    });
  };

  const held = active ? holds[chatSessionId] : undefined;
  return {
    /** Called with the composer's text before it sends. */
    admit: async (text: string): Promise<WebClientSendAdmission> => {
      if (!active || !vendor) return "send";
      if (live.current.holds[chatSessionId]) {
        toast.info(
          "A message is already waiting to send in this chat. Cancel it to send another.",
        );
        return "refused";
      }
      setNotice(chatSessionId);
      try {
        const status = await useLocalWebClientStore.getState().refresh(vendor);
        if (readyToSend(status)) return "send";
      } catch (error) {
        setNotice(chatSessionId, failureText(error));
        return "refused";
      }
      hold(chatSessionId, text, vendor, false);
      return "held";
    },
    /** Signs in again, then sends `text`, after a turn the site signed out. */
    signInAndSend: (text: string) => {
      if (active && vendor && !live.current.holds[chatSessionId])
        hold(chatSessionId, text, vendor, true);
    },
    waiting: held && !held.parked ? held.wait : null,
    parked: held?.parked ?? null,
    /** Why the active chat's last prompt came back to the composer. */
    notice: active ? (notices[chatSessionId] ?? null) : null,
    dismissNotice: () => setNotice(chatSessionId),
    sendParked: () => {
      if (held?.parked) deliver(chatSessionId, held, held.parked);
    },
    /** Puts the held or parked prompt back in the composer. */
    cancel: () => {
      if (!held) return;
      held.controller.abort();
      updateHold(chatSessionId, held.controller);
      props.restore(held.text);
    },
    showSignInWindow: () => {
      if (!vendor) return;
      showLocalWebClientSignIn(vendor).catch((error: unknown) =>
        toast.error(
          failureText(
            error,
            `Couldn't show the ${webClientSite(vendor)} window. Try again.`,
          ),
        ),
      );
    },
  };
}
