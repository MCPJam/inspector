import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { StickToBottom } from "use-stick-to-bottom";
import { Thread, TRANSCRIPT_COLUMN_CLASS } from "@/components/chat-v2/thread";
import { ChatInput } from "@/components/chat-v2/chat-input";
import { ScrollToBottomButton } from "@/components/chat-v2/shared/scroll-to-bottom-button";
import { MINIMAL_CHAT_COMPOSER_PLACEHOLDER } from "@/components/chat-v2/shared/chat-helpers";
import { ToolApprovalCard } from "@/components/chat-v2/thread/parts/tool-approval-card";
import { ElicitationRequestDialog } from "@/components/elicitation/ElicitationRequestDialog";
import {
  ChatDeepLinkProvider,
  type ChatDeepLinkActions,
} from "@/components/chat-v2/thread/chat-links";
import type { RailAppTab } from "@/components/host-workspace/use-extension-rail";
import type { PlaygroundToolsHandle } from "@/components/playground-tools/playground-tools-handle";
import type {
  ClientIntentInput,
  ClientSession,
  IntentReceipt,
  SessionView,
} from "@/shared/client-session/types";
import type { ModelDefinition } from "@/shared/types";
import { deepLinkApp } from "@/shared/unattended-workspace";
import { ClientAppsSection } from "./ClientAppsSection";
import { AppTabButton, ClientPanelMenu } from "./ClientPanelMenu";
import { ClientWorkspace } from "./ClientWorkspace";
import { ClientPageDevtoolsProvider } from "./client-page-devtools";
import {
  ClientPageServicesProvider,
  useClientPageServices,
  type ClientPageServices,
} from "./client-page-services";
import { PageStoresProvider } from "./page-stores";
import { runAppRailViews } from "./run-app-rail-views";
import { SignInPart } from "./sign-in-part";
import { ClientSettingsPanel } from "./client-settings-panel";
import { useSessionMentions } from "./client-mentions";

/**
 * The client page: what a client shows its user, the same on every surface
 * where an agent, tester or study guest acts. It draws only from the
 * session's `view()`, acts only through its `dispatch()` and reaches its
 * surface only through `services`. A Playground tool comes in through
 * `devtools` alone, which only `createPlaygroundTools` makes.
 */
export interface ClientPageProps {
  session: ClientSession;
  services: ClientPageServices;
  /** The study's rating under each reply; the page takes no other slot. */
  slots?: { turnActions?: (messageId: string) => ReactNode };
  devtools?: PlaygroundToolsHandle;
}

interface PageSession {
  view: SessionView;
  /** The session's view as it is now, for a part that reads it once a dispatch settles. */
  latest: () => SessionView;
  send: (input: ClientIntentInput) => Promise<IntentReceipt>;
  slots: ClientPageProps["slots"];
}

const PageSessionContext = createContext<PageSession | null>(null);

function usePageSession(): PageSession {
  const page = useContext(PageSessionContext);
  // A part rendered outside ClientPageProvider: a wiring mistake, which a
  // person would only ever see through an error boundary.
  if (!page)
    throw new Error(
      "This part of the page couldn't load. Reload the page to try again.",
    );
  return page;
}

/** The parts' session, services, stores and devtools, for a shell that lays the parts out itself. */
export function ClientPageProvider({
  session,
  services,
  slots,
  devtools,
  children,
}: ClientPageProps & { children: ReactNode }) {
  // `view()` keeps returning one object until the session notifies.
  const view = useSyncExternalStore(session.subscribe, session.view);
  const send = useCallback(
    (input: ClientIntentInput) => {
      const { sessionId, selectionId } = session.view();
      return session.dispatch({
        ...input,
        target: { sessionId, selectionId },
        id: crypto.randomUUID(),
      });
    },
    [session],
  );
  const page = useMemo(
    () => ({ view, latest: session.view, send, slots }),
    [view, session, send, slots],
  );
  return (
    <ClientPageServicesProvider value={services}>
      <ClientPageDevtoolsProvider value={devtools}>
        <PageStoresProvider>
          <PageSessionContext.Provider value={page}>
            <SessionDeepLinks>{children}</SessionDeepLinks>
          </PageSessionContext.Provider>
        </PageStoresProvider>
      </ClientPageDevtoolsProvider>
    </ClientPageServicesProvider>
  );
}

/**
 * The page shows no model picker, as the client's minimal composer shows
 * none, so its parts get a model only because their props take one.
 */
const NO_MODEL: ModelDefinition = { id: "", name: "", provider: "custom" };
const NO_TOOLS = {};
const ignore = () => undefined;

/**
 * The sidebar's global entries, with each App's quick action and settings,
 * and the side panel's thread entries, from the session's catalog.
 */
function useRail() {
  const { view, send } = usePageSession();
  const canOpen = view.capabilities.plugins.available;
  return useMemo(
    () =>
      runAppRailViews(
        view.apps.entries,
        async (intent) => {
          await send(intent);
        },
        canOpen,
        true,
      ),
    [view.apps.entries, send, canOpen],
  );
}

function AppsSidebar() {
  const { apps } = useRail();
  return apps ? <ClientAppsSection extension={apps} /> : null;
}

/**
 * Decisions the session is waiting on, drawn as the client draws them. On a
 * page whose person can't decide, such as a run's model under test, they
 * take no input: the run's decision page makes them.
 */
function PendingDecisions() {
  const { view, send } = usePageSession();
  return view.pending.map((item) => {
    const request = { ownerId: item.ownerId, requestId: item.requestId };
    if (item.kind === "approval" && item.call) {
      return (
        <div
          key={item.requestId}
          inert={!view.capabilities.approvals.available}
          className={TRANSCRIPT_COLUMN_CLASS}
        >
          <ToolApprovalCard
            displayLabel={item.call.toolName}
            hasInput
            inputData={item.call.input}
            visualState="pending"
            onDecision={(approved) =>
              void send({ kind: "decide", request, approved })
            }
          />
        </div>
      );
    }
    if (item.kind === "question" && item.form) {
      // A task's input asks in the same dialog as a call's question.
      const group = item.mode === "task-input" ? "tasks" : "questions";
      return (
        <ElicitationRequestDialog
          key={item.requestId}
          request={item.form}
          inert={!view.capabilities[group].available}
          onRespond={({ action, content }) =>
            void send({ kind: "answer", request, action, content })
          }
        />
      );
    }
    if (item.kind === "sign-in" && item.card) {
      return (
        <SignInPart
          key={item.requestId}
          item={item}
          card={item.card}
          inert={!view.capabilities["sign-in"].available}
          send={send}
        />
      );
    }
    return null;
  });
}

/** What the client tells the person beside the conversation, such as a server they put off signing in to. */
function Notices() {
  const { notices } = usePageSession().view;
  if (notices.length === 0) return null;
  return (
    <div
      data-client-part="notices"
      className={`${TRANSCRIPT_COLUMN_CLASS} space-y-1 pt-3`}
    >
      {notices.map((notice) => (
        <p
          key={notice.id}
          role="status"
          className="text-xs text-muted-foreground"
        >
          {notice.message}
        </p>
      ))}
    </div>
  );
}

type ComposerProps = ComponentProps<typeof ChatInput>;

/** The client's composer; where the session takes no message it is drawn as is but takes no input. */
function Composer() {
  const { view, send, latest } = usePageSession();
  const acts = view.capabilities.conversation.available;
  const { mentions, contextAttachments } = useSessionMentions(
    view,
    send,
    latest,
  );
  const [draft, setDraft] = useState("");
  const [prompts, setPrompts] = useState<ComposerProps["mcpPromptResults"]>([]);
  const [skills, setSkills] = useState<ComposerProps["skillResults"]>([]);
  return (
    // `inert` keeps the client's look; `disabled` would grey it out, itself a sign of a test.
    <div
      data-client-part="composer"
      inert={!acts}
      className="mx-auto w-full max-w-4xl shrink-0 px-4 pb-4"
    >
      <ChatInput
        value={draft}
        onChange={setDraft}
        onSubmit={(event) => {
          event.preventDefault();
          if (!acts || !draft.trim()) return;
          setDraft("");
          void send({ kind: "send", text: draft });
        }}
        stop={() => void send({ kind: "stop" })}
        placeholder={MINIMAL_CHAT_COMPOSER_PLACEHOLDER}
        currentModel={NO_MODEL}
        availableModels={[NO_MODEL]}
        harnessScope="not-client-run"
        onModelChange={ignore}
        systemPrompt=""
        onSystemPromptChange={ignore}
        temperature={1}
        onTemperatureChange={ignore}
        onResetChat={ignore}
        mcpPromptResults={prompts}
        onChangeMcpPromptResults={setPrompts}
        skillResults={skills}
        onChangeSkillResults={setSkills}
        mentions={mentions}
        contextAttachments={contextAttachments}
        isLoading={view.status === "streaming"}
        hasMessages={view.messages.length > 0}
        minimalMode
        hideExecutionControls
      />
    </div>
  );
}

/** A plugin link in a reply opens the global App whose tool it names. */
function SessionDeepLinks({ children }: { children: ReactNode }) {
  const { view, send } = usePageSession();
  const { notifyError } = useClientPageServices();
  const catalog = view.apps.entries;
  const canOpen = view.capabilities.plugins.available;
  const deepLinks = useMemo(
    (): ChatDeepLinkActions | null =>
      canOpen && catalog
        ? {
            open: (url) => {
              const intent = deepLinkApp(catalog, url);
              if (intent) void send(intent);
              else
                notifyError(
                  "Couldn't open this link because it doesn't match one App in this chat. Open the App from the Apps list instead.",
                );
            },
          }
        : null,
    [catalog, canOpen, send, notifyError],
  );
  return (
    <ChatDeepLinkProvider value={deepLinks}>{children}</ChatDeepLinkProvider>
  );
}

function Conversation() {
  const { view, send, slots } = usePageSession();
  const messages = useMemo(() => [...view.messages], [view.messages]);
  const turnActions = slots?.turnActions;
  return (
    <section
      aria-label="Conversation"
      data-client-part="conversation"
      className="flex min-h-0 flex-1 flex-col"
    >
      <StickToBottom
        className="relative flex min-h-0 flex-1 flex-col"
        resize="smooth"
        initial="instant"
      >
        <div className="relative min-h-0 flex-1">
          <StickToBottom.Content className="flex min-h-0 flex-col">
            <Thread
              messages={messages}
              sendFollowUpMessage={(text) => void send({ kind: "send", text })}
              model={NO_MODEL}
              isLoading={view.status === "streaming"}
              toolsMetadata={NO_TOOLS}
              toolServerMap={NO_TOOLS}
              showInlineEdit={false}
              minimalMode
              renderAssistantTurnFooter={
                turnActions && ((message) => turnActions(message.id))
              }
            />
            <PendingDecisions />
            <Notices />
          </StickToBottom.Content>
          <ScrollToBottomButton />
        </div>
      </StickToBottom>
      <Composer />
    </section>
  );
}

/** The open Apps as tabs, the "+" of thread entries, and each App drawn by the surface's App runtime. */
function SidePanel() {
  const { view, send, latest } = usePageSession();
  const { renderApp } = useClientPageServices();
  const rail = useRail();
  const { open } = view.apps;
  const servers = view.apps.entries?.servers ?? [];
  const active = open.find((app) => app.active) ?? open[0];
  const tabs = open.map((app): RailAppTab => {
    const server = servers.find((each) => each.serverId === app.serverId);
    return {
      id: app.id,
      kind: app.kind ?? "app",
      title: app.title,
      serverId: app.serverId,
      serverName: server?.name ?? app.serverId,
      ambiguous: open.some(
        (other) => other !== app && other.title === app.title,
      ),
      loading: false,
      failed: false,
      icons: { serverIcons: server?.icons },
    };
  });
  return (
    <div
      data-client-part="side-panel"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <div
        role="tablist"
        aria-label="Side panel"
        className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-2 py-1 [scrollbar-width:none]"
      >
        {tabs.map((tab) => (
          <AppTabButton
            key={tab.id}
            tab={tab}
            isActive={tab.id === active?.id}
            onSelect={() =>
              void send({ kind: "select-app", instanceId: tab.id })
            }
            onClose={() => void send({ kind: "close-app", instanceId: tab.id })}
          />
        ))}
        <ClientPanelMenu
          builtIns={[]}
          onBuiltIn={ignore}
          entrypoints={rail.panels ?? []}
          onEntrypoint={rail.onOpenPanel}
        />
      </div>
      <div
        data-client-part="side-panel-body"
        className="relative min-h-0 flex-1"
      >
        {open.map((app) => (
          // A hidden App stays mounted, so switching tabs keeps its state.
          <div
            key={app.id}
            hidden={app.id !== active?.id}
            className="absolute inset-0"
          >
            {app.kind === "settings" ? (
              <ClientSettingsPanel
                serverId={app.serverId}
                title={app.title}
                view={view}
                send={send}
                latest={latest}
              />
            ) : (
              renderApp?.(app)
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function ClientPageLayout() {
  const { view } = usePageSession();
  const rail = useRail();
  const appsOpen = view.apps.open.length > 0;
  return (
    <div data-client-page className="flex h-full min-h-0 w-full">
      <ClientWorkspace
        apps={rail.apps}
        // An open App's panel has its own "+".
        panels={appsOpen ? undefined : rail.panels}
        onOpenPanel={rail.onOpenPanel}
        appOpen={appsOpen}
        // Before the first message an App takes the whole page.
        forceAppTakeover={view.messages.length === 0}
        appPanel={<SidePanel />}
      >
        <Conversation />
      </ClientWorkspace>
    </div>
  );
}

export function ClientPage(props: ClientPageProps) {
  return (
    <ClientPageProvider {...props}>
      <ClientPageLayout />
    </ClientPageProvider>
  );
}

/** The page's parts, for a shell that keeps its own layout, such as the Playground's rails. */
export const ClientPageParts = { AppsSidebar, Conversation, SidePanel };
