import { useCallback, useMemo, useState } from "react";
import { formatErrorMessage } from "@/components/chat-v2/shared/chat-helpers";
import {
  oauthRequiredFromChatError,
  withSingleServerName,
} from "@/components/hosted/tester-chat";
import { useActiveMcpProfile } from "@/contexts/active-mcp-profile-context";
import { useScenarioHostStyle } from "@/contexts/scenario-client-style-context";
import type { ExecutionConfig } from "@/lib/chat-execution-config";
import { CLIENT_APP_PAGE_STAMP } from "@/lib/client-page-stamp";
import type { HostedOAuthRequiredDetails } from "@/lib/hosted-oauth-required";
import type { HostedRuntimeContext } from "@/lib/hosted-runtime-context";
import {
  createTesterClientSession,
  type TesterChatSource,
  type TesterSignIn,
} from "./tester-client-session";
import { useChatSession } from "./use-chat-session";
import { useWidgetModelContextQueue } from "./use-widget-model-context-queue";

/** What the study page gives the tester's chat. */
export interface TesterChatInput {
  scenarioId: string;
  hostedContext: HostedRuntimeContext;
  /** The study's model, prompt and policies, which the tester can't change. */
  executionConfig: ExecutionConfig;
  /** The study servers a turn may use: the ones connected now. */
  serverNames: string[];
  onOAuthRequired?: (details?: HostedOAuthRequiredDetails) => void;
  signIns: readonly TesterSignIn[];
  signIn: TesterChatSource["signIn"];
}

/** A failed reply in words for the tester, unless the study's sign-in answers it. */
function replyFailure(error: Error | undefined): string | undefined {
  if (!error || oauthRequiredFromChatError(error).required) return undefined;
  const formatted = formatErrorMessage(error);
  // A refusal with a code carries the server's own copy; other text is raw.
  return formatted?.code
    ? formatted.message
    : "Couldn't get a reply. Try sending your message again.";
}

/**
 * The tester's chat and its client session. A reply that fails for want of a
 * server's sign-in goes to the study's sign-in, which the page draws as a
 * sign-in card; any other failure is the session's notice.
 */
export function useTesterClientSession(study: TesterChatInput) {
  const [adapter] = useState(() => createTesterClientSession());
  const hostStyle = useScenarioHostStyle();
  const mcpProfile = useActiveMcpProfile();
  const [, setContext, updateModelContext, , , reserveContext] =
    useWidgetModelContextQueue();
  const { onOAuthRequired, serverNames } = study;
  // This session only ever draws the client page, so each of its turns says so.
  const hostedContext = useMemo(
    () => ({ ...study.hostedContext, clientPage: CLIENT_APP_PAGE_STAMP }),
    [study.hostedContext],
  );
  const chat = useChatSession({
    selectedServers: serverNames,
    hostedContext,
    executionConfig: study.executionConfig,
    mcpToolResultImageRendering:
      study.executionConfig.mcpToolResultImageRendering,
    onError: (error) => {
      const oauth = oauthRequiredFromChatError(error);
      if (!oauth.required) return;
      onOAuthRequired?.(withSingleServerName(oauth.details, serverNames));
    },
    onReset: () => setContext([]),
  });
  const { sendMessage, submitBlocked, isStreaming } = chat;
  const send = useCallback(
    async (text: string) => {
      if (submitBlocked || isStreaming) return false;
      // The Apps' context goes with the message, and back in line if it isn't sent.
      const context = reserveContext();
      let sent = false;
      try {
        sent = await sendMessage({ text, widgetModelContext: context.entries });
      } finally {
        context.finish(!sent);
      }
      return sent;
    },
    [submitBlocked, isStreaming, reserveContext, sendMessage],
  );
  const profile = useMemo(
    () => ({ hostStyle, mcpProfile }),
    [hostStyle, mcpProfile],
  );
  const failure = useMemo(() => replyFailure(chat.error), [chat.error]);
  const source = useMemo<TesterChatSource>(
    () => ({
      sessionId: chat.chatSessionId,
      scenarioId: study.scenarioId,
      profile,
      messages: chat.messages,
      status: chat.status,
      failure,
      pendingElicitations: chat.pendingElicitations,
      signIns: study.signIns,
      send,
      stop: chat.stop,
      respondToElicitation: chat.respondToElicitation,
      addToolApprovalResponse: chat.addToolApprovalResponse,
      signIn: study.signIn,
    }),
    [
      chat.chatSessionId,
      chat.messages,
      chat.status,
      chat.pendingElicitations,
      chat.stop,
      chat.respondToElicitation,
      chat.addToolApprovalResponse,
      study.scenarioId,
      study.signIns,
      study.signIn,
      profile,
      failure,
      send,
    ],
  );
  adapter.show(source);
  return { session: adapter.session, chat, updateModelContext };
}
