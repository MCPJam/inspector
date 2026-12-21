import { createContext, useCallback, useContext, useMemo, useRef } from "react";
import { buildAssistantPromptIndex } from "@/components/chat-v2/turn-ordinals";
import { ClientPage } from "@/components/client-workspace/client-page";
import type {
  ClientPageServices,
  LiveChat,
} from "@/components/client-workspace/client-page-services";
import {
  ScenarioPlaygroundChat,
  type ScenarioPlaygroundChatProps,
} from "@/components/hosted/ScenarioPlaygroundChat";
import { connectedTesterServerNames } from "@/components/hosted/tester-chat";
import type { HostedOAuthServerDescriptor } from "@/hooks/hosted/use-hosted-oauth-gate";
import type { TesterSignIn } from "@/hooks/tester-client-session";
import { useTesterClientSession } from "@/hooks/use-tester-client-session";
import {
  isHostedOAuthBusy,
  type HostedOAuthState,
} from "@/lib/hosted-oauth-resume";
import { INSPECTOR_PAGE_SERVICES } from "@/lib/inspector-page-services";

/** The study's sign-in for its servers, which the client page draws as its own. */
export interface StudySignIn {
  /** Whether the study asks for it now, as its authorization step would. */
  show: boolean;
  pending: ReadonlyArray<{
    server: HostedOAuthServerDescriptor;
    state: HostedOAuthState;
  }>;
  authorize: (server: HostedOAuthServerDescriptor) => Promise<void>;
  /** Puts it off until a server asks again. */
  dismiss: () => void;
}

type StudyChatProps = ScenarioPlaygroundChatProps &
  Required<
    Pick<ScenarioPlaygroundChatProps, "hostedContext" | "executionConfig">
  > & {
    /** `client-page-user-testing`, as this study session kept it. */
    clientPage: boolean;
    signIn: StudySignIn;
  };

const StudyLiveChat = createContext<LiveChat | undefined>(undefined);

/** The Inspector's services, with the study's live chat for the page to draw. */
const STUDY_PAGE_SERVICES: ClientPageServices = {
  ...INSPECTOR_PAGE_SERVICES,
  useLiveChat: () => useContext(StudyLiveChat),
};

const NO_SIGN_INS: TesterSignIn[] = [];

/**
 * The study's chat: the client page, or today's Playground chat with the
 * tester rules where the switch is off. The client page needs no optional
 * context to stay the client page: it has no Playground to fall back to.
 */
export function StudyChat({ clientPage, signIn, ...chat }: StudyChatProps) {
  if (!clientPage) return <ScenarioPlaygroundChat {...chat} />;
  return <StudyClientPage {...chat} signIn={signIn} />;
}

function StudyClientPage({
  connectedOrConnectingServerConfigs: serverConfigs,
  selectedServerNames,
  hostedContext,
  executionConfig,
  onOAuthRequired,
  scenarioOptionalInventory,
  onEnableScenarioOptionalServer,
  renderAssistantTurnActions,
  signIn,
}: Omit<StudyChatProps, "clientPage">) {
  const serverNames = useMemo(
    () => connectedTesterServerNames({ selectedServerNames, serverConfigs }),
    [selectedServerNames, serverConfigs],
  );
  const { show, pending } = signIn;
  const signIns = useMemo<TesterSignIn[]>(
    () =>
      show
        ? pending.map(({ server, state }) => ({
            serverId: server.serverId,
            serverName: server.serverName,
            connecting: isHostedOAuthBusy(state.status),
            failure:
              state.status === "error"
                ? state.errorMessage ||
                  "Couldn't finish signing in. Try signing in again."
                : undefined,
          }))
        : NO_SIGN_INS,
    [show, pending],
  );
  // The gate's latest answers, read when the tester acts.
  const latestSignIn = useRef(signIn);
  latestSignIn.current = signIn;
  const answerSignIn = useCallback(
    async (serverId: string, action: "open" | "dismiss") => {
      const { pending, authorize, dismiss } = latestSignIn.current;
      if (action === "dismiss") {
        dismiss();
        return true;
      }
      const entry = pending.find(({ server }) => server.serverId === serverId);
      if (!entry || isHostedOAuthBusy(entry.state.status)) return false;
      await authorize(entry.server);
      return true;
    },
    [],
  );
  const { session, chat, updateModelContext } = useTesterClientSession({
    scenarioId: hostedContext.scenarioId ?? "",
    hostedContext,
    executionConfig,
    serverNames,
    onOAuthRequired,
    signIns,
    signIn: answerSignIn,
  });
  const { toolsMetadata, toolServerMap, messages, chatSessionId } = chat;
  const { projectId, selectedServerIds } = hostedContext;
  const liveChat = useMemo<LiveChat>(
    () => ({
      toolsMetadata,
      toolServerMap,
      updateModelContext,
      mcpToolResultImageRendering: executionConfig.mcpToolResultImageRendering,
      optionalServers:
        scenarioOptionalInventory?.length && onEnableScenarioOptionalServer
          ? {
              servers: scenarioOptionalInventory,
              add: onEnableScenarioOptionalServer,
            }
          : undefined,
      // Transcribed for the study's project, as its turns are.
      voiceInput: {
        context: projectId
          ? {
              projectId,
              ...(selectedServerIds?.length ? { selectedServerIds } : {}),
            }
          : undefined,
        authHeaders: chat.authHeaders,
      },
    }),
    [
      toolsMetadata,
      toolServerMap,
      updateModelContext,
      executionConfig.mcpToolResultImageRendering,
      scenarioOptionalInventory,
      onEnableScenarioOptionalServer,
      projectId,
      selectedServerIds,
      chat.authHeaders,
    ],
  );
  // The study's rating under each reply, anchored on the turn the server minted.
  const turns = chat.liveTraceEnvelope?.turns;
  const slots = useMemo(() => {
    if (!renderAssistantTurnActions) return undefined;
    const promptIndexById = buildAssistantPromptIndex(messages);
    return {
      turnActions: (messageId: string) => {
        const message = messages.find(({ id }) => id === messageId);
        const promptIndex = promptIndexById.get(messageId);
        if (!message || promptIndex === undefined) return null;
        const turnId =
          turns?.find((turn) => turn.promptIndex === promptIndex)?.turnId ??
          null;
        return renderAssistantTurnActions({
          message,
          chatSessionId,
          promptIndex,
          turnId,
        });
      },
    };
  }, [renderAssistantTurnActions, messages, turns, chatSessionId]);
  return (
    <StudyLiveChat.Provider value={liveChat}>
      <ClientPage
        session={session}
        services={STUDY_PAGE_SERVICES}
        slots={slots}
      />
    </StudyLiveChat.Provider>
  );
}
