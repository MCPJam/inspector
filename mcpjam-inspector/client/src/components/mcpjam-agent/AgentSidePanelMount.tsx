import {
  openEvalChat,
  useEvalAgentScopes,
} from "@/lib/mcpjam-agent/eval-scope";
import { createPortal, flushSync } from "react-dom";
import { focusAskTrigger, isInAgentPanel } from "./ask-focus";
import { useEvalChatHost } from "@/lib/mcpjam-agent/eval-chat-host";
import { useDescribeSurface } from "@/lib/mcpjam-agent/describe-surface";
/** Keep scoped eval chat in its dashboard and general chat available app-wide. */
import { useEffect } from "react";
import { AgentSidePanel } from "@/components/mcpjam-agent/AgentSidePanel";
import { useAppReady } from "@/hooks/use-app-ready";
import { useAgentPanelStore } from "@/stores/agent-panel/agent-panel-store";
import { track } from "@/lib/analytics";
import { isPlatformAgentEnabled } from "@/lib/runtime-config";

interface AgentSidePanelMountProps {
  projectId: string | null;
  organizationId: string | null;
  activeTab: string;
  hidden?: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}

export function AgentSidePanelMount({
  projectId,
  organizationId,
  activeTab,
  hidden = false,
}: AgentSidePanelMountProps) {
  const sessionId = useAgentPanelStore((s) => s.activeSessionId);
  const scoped = useEvalAgentScopes(
    (s) =>
      !!sessionId && (!!s.scopes[sessionId] || sessionId.startsWith("eval-")),
  );
  const isOpen = useAgentPanelStore((s) => s.isOpen);
  const toggle = useAgentPanelStore((s) => s.toggle);
  const host = useEvalChatHost((s) => s.host);
  const inEvaluate = activeTab === "evaluate";
  const describeScope = useDescribeSurface((s) => s.scope);
  const describeReady =
    !!describeScope && !!host && host.projectId === describeScope.projectId;
  // Describe hosts eval chat in its own pane; everywhere else, Evaluate
  // included, the header's Ask opens the general chat.
  const onDescribe = inEvaluate && !!describeScope;
  const resolvedProjectId = onDescribe && host ? host.projectId : projectId;
  // Off on the server (MCPJAM_PLATFORM_AGENT=off): no panel and no shortcut.
  const agentOff = !isPlatformAgentEnabled();

  useEffect(() => {
    if (!hidden && !onDescribe && scoped && isOpen)
      useAgentPanelStore.getState().setOpen(false);
  }, [hidden, onDescribe, scoped, isOpen]);

  useEffect(() => {
    if (hidden || agentOff || (onDescribe && !describeReady)) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key !== "\\") return;
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.shiftKey || event.altKey) return;
      // Typing elsewhere keeps the key; inside chat it still closes chat.
      const fromPanel = isInAgentPanel(event.target);
      if (isEditableTarget(event.target) && !fromPanel) return;
      const willOpen = !useAgentPanelStore.getState().isOpen;
      const context = willOpen && inEvaluate ? describeScope : undefined;

      event.preventDefault();
      if (willOpen) {
        track("mcpjam_agent_panel_opened", {
          location: "agent_side_panel",
          via: "shortcut",
          tab: activeTab,
        });
      }
      flushSync(() => {
        if (context) openEvalChat(context);
        else {
          if (willOpen && scoped)
            useAgentPanelStore.getState().setActiveSession(null, null);
          toggle();
        }
      });
      if (!willOpen && fromPanel) focusAskTrigger();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    hidden,
    agentOff,
    activeTab,
    inEvaluate,
    onDescribe,
    describeReady,
    describeScope,
    scoped,
    toggle,
  ]);

  // Drop the session pointer from this tab whenever it belongs to a
  // different project than the current one. The render path
  // (`AgentSidePanel`) already gates the thread on a project match. Only the
  // in-memory pointer is cleared: the persisted one may belong to another
  // tab, and clearing it would reset that tab's chat mid-send. Wait for
  // `useAppReady` so the normal
  // bootstrap step where `activeProjectId` flips from a synthetic
  // local-fallback id to the real Convex-scoped id isn't treated as a
  // project switch.
  const appReady = useAppReady();
  const activeSessionId = useAgentPanelStore((s) => s.activeSessionId);
  const activeSessionProjectId = useAgentPanelStore(
    (s) => s.activeSessionProjectId,
  );
  useEffect(() => {
    if (appReady.status !== "ready") return;
    if (onDescribe && !host) return;
    if (activeSessionId === null) return;
    if (activeSessionProjectId === resolvedProjectId) return;
    useAgentPanelStore.getState().dropForeignSession();
  }, [
    activeSessionId,
    activeSessionProjectId,
    appReady.status,
    resolvedProjectId,
    onDescribe,
    host,
  ]);

  if (agentOff) return null;
  if (!onDescribe) {
    if (scoped) return null;
    return (
      <AgentSidePanel
        projectId={projectId}
        organizationId={organizationId}
        activeTab={activeTab}
      />
    );
  }
  if (!describeReady || !scoped || !host) return null;
  return createPortal(
    <AgentSidePanel
      projectId={host.projectId}
      organizationId={host.organizationId}
      activeTab={activeTab}
    />,
    host.element,
  );
}
