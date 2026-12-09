/**
 * McpjamAgentHero — first-message composer for the MCPJam Agent surfaces.
 *
 * Renders a centered greeting-adjacent input plus suggested-prompt chips and
 * an optional "Recent chat" pill driven by a small localStorage registry.
 *
 * The hero does NOT own routing — the consumer supplies `onSessionStart` and
 * `onResumeSession` so different surfaces (home page URL param vs. future
 * bubble overlay) can transition however they like.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { MessageSquareText } from "lucide-react";
import { generateId } from "ai";
import { cn } from "@/lib/utils";
import { track } from "@/lib/analytics";
import { McpjamAgentComposer } from "@/components/mcpjam-agent/McpjamAgentComposer";
import { takeKeptDraft } from "@/lib/mcpjam-agent/pending-prompt";
import {
  appendRecentMcpjamAgentSession,
  loadRecentMcpjamAgentSessions,
  subscribeMcpjamAgentSessions,
  type RecentMcpjamAgentSession,
} from "@/components/mcpjam-agent/recent-sessions";

/**
 * Two actions and one question, deliberately in that order.
 *
 * The agent can act on the workspace — add servers, run suites, call tools —
 * but an all-questions chip row teaches the opposite, so users never try. A
 * chip the user clicks and watches execute is the cheapest demonstration we
 * have, so the action chips lead.
 *
 * Both actions are chosen to survive an empty account: adding a server is the
 * first thing a new project needs, and listing servers with their health is a
 * read.
 */
const DEFAULT_SUGGESTED_PROMPTS: ReadonlyArray<string> = [
  "Add a server to this project",
  "Show my servers and check their health",
  "How do I run an eval?",
];

export interface McpjamAgentHeroProps {
  /** Telemetry surface — "home" for HomeTab, "bubble" for the future drop-in. */
  surface: string;
  /**
   * Called on submit with the freshly-minted session id and the first
   * message text. The consumer is responsible for transitioning to the
   * thread view (URL push, overlay open, etc.).
   */
  onSessionStart: (sessionId: string, firstMessage: string) => void;
  /** Optional resume hook — invoked when the user clicks the recent pill. */
  onResumeSession?: (sessionId: string) => void;
  /** Override the hardcoded suggestion chips. */
  suggestedPrompts?: ReadonlyArray<string>;
  /**
   * When `false`, the submit affordances (Send button, Enter key) are
   * disabled. Suggested-prompt chips still fill the input — only the
   * actual submit is gated. Use this while project/model resolution is
   * in flight to prevent the backend from receiving an empty `model`
   * or `projectId`.
   */
  ready?: boolean;
  /** Project new chats belong to. The recent pill only offers this project's chats. */
  projectId?: string | null;
  className?: string;
}

export function McpjamAgentHero({
  surface,
  onSessionStart,
  onResumeSession,
  suggestedPrompts = DEFAULT_SUGGESTED_PROMPTS,
  ready = true,
  projectId,
  className,
}: McpjamAgentHeroProps) {
  const [value, setValue] = useState("");
  useEffect(() => {
    const kept = takeKeptDraft();
    if (kept) setValue(kept);
  }, []);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [recentSessions, setRecentSessions] = useState<
    RecentMcpjamAgentSession[]
  >(() => loadRecentMcpjamAgentSessions());

  useEffect(() => {
    return subscribeMcpjamAgentSessions(setRecentSessions);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [ready]);

  const latestRecent = useMemo<RecentMcpjamAgentSession | undefined>(
    () =>
      projectId
        ? recentSessions.find(
            // Eval chats only open inside Evaluate, so the pill skips them.
            (s) => s.projectId === projectId && !s.id.startsWith("eval-")
          )
        : undefined,
    [recentSessions, projectId]
  );

  const handleSubmit = useCallback(
    (text: string, source: "input" | "suggestion") => {
      const trimmed = text.trim();
      if (!trimmed) return;
      // Block submit while project/model resolution is in flight — the
      // backend route requires both fields, and Enter/click would otherwise
      // race ahead of the cold-load hydration.
      if (!ready) return;
      const sessionId = generateId();
      const title = trimmed.length > 50 ? `${trimmed.slice(0, 50)}…` : trimmed;
      appendRecentMcpjamAgentSession({
        id: sessionId,
        title,
        ts: Date.now(),
        ...(projectId ? { projectId } : {}),
      });
      track("mcpjam_agent_submit", {
        location: "mcpjam_agent_hero",
        surface,
        source,
        prompt_length: trimmed.length,
      });
      setValue("");
      onSessionStart(sessionId, trimmed);
    },
    [onSessionStart, projectId, ready, surface]
  );

  const onSuggestedClick = useCallback(
    (prompt: string) => {
      track("mcpjam_agent_suggested_prompt", {
        location: "mcpjam_agent_hero",
        surface,
        prompt,
      });
      setValue(prompt);
      // Focus so the user can edit before pressing Enter — matches Attio.
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    },
    [surface]
  );

  const onRecentClick = useCallback(() => {
    if (!latestRecent || !onResumeSession) return;
    track("mcpjam_agent_resume", {
      location: "mcpjam_agent_hero",
      surface,
      session_id: latestRecent.id,
    });
    onResumeSession(latestRecent.id);
  }, [latestRecent, onResumeSession, surface]);

  const recentHeader =
    latestRecent && onResumeSession ? (
      <button
        type="button"
        onClick={onRecentClick}
        className="group flex w-full cursor-pointer items-center gap-1.5 border-b border-border/60 px-4 py-2 text-[11px] text-muted-foreground transition hover:bg-muted/30 hover:text-foreground"
      >
        <MessageSquareText className="size-3 shrink-0" aria-hidden />
        <span className="font-medium uppercase tracking-[0.06em]">
          Recent chat
        </span>
        <span className="text-muted-foreground/50">·</span>
        <span className="min-w-0 truncate text-foreground/70 group-hover:text-foreground">
          {latestRecent.title}
        </span>
      </button>
    ) : null;

  return (
    <div className={cn("flex flex-col gap-2.5", className)}>
      <McpjamAgentComposer
        value={value}
        onChange={setValue}
        onSubmit={() => handleSubmit(value, "input")}
        ready={ready}
        loadingMessage="Loading project…"
        textareaRef={textareaRef}
        header={recentHeader}
      />

      <div className="flex flex-wrap gap-2">
        {suggestedPrompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => onSuggestedClick(prompt)}
            className="rounded-full border border-border/60 bg-muted/10 px-3 py-1 text-xs text-muted-foreground transition hover:border-border hover:bg-muted/20 hover:text-foreground"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}
