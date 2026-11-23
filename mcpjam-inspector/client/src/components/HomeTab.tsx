import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "convex/react";
import { useSearchParams } from "react-router";
import { useAuth } from "@workos-inc/authkit-react";
import { track } from "@/lib/analytics";
import { ArrowLeft, Plus } from "lucide-react";
import { useAppNavigate } from "@/lib/app-navigation";
import { isPlatformAgentEnabled } from "@/lib/runtime-config";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { OrgStatsStrip } from "./home/OrgStatsStrip";
import { RecommendedServers } from "./home/RecommendedServers";
import { RecommendedHosts } from "./home/RecommendedHosts";
import { ProductUpdatesRow } from "./home/ProductUpdatesRow";
import { SharedSlackChannelCard } from "./home/SharedSlackChannelCard";
import { HomeChecklist } from "./home/checklist/HomeChecklist";
import { useHomeChecklistVariant } from "./home/checklist/use-home-checklist-variant";
import {
  ChecklistPresence,
  Rise,
  useChecklistHandoff,
} from "./home/checklist/checklist-motion";
import { OrganizationProjects } from "./home/OrganizationProjects";
import { WorkHomeCards } from "./home/work/WorkHomeCards";
import { WorkJoinedNotice } from "./home/work/WorkJoinedNotice";
import { useWorkHome } from "@/hooks/useWorkHome";
import { McpjamAgentHero } from "./mcpjam-agent/McpjamAgentHero";
import { McpjamAgentThread } from "./mcpjam-agent/McpjamAgentThread";
import {
  clearPendingAgentPrompt,
  writePendingAgentPrompt,
} from "@/lib/mcpjam-agent/pending-prompt";

interface HomeTabProps {
  organizationId: string | null;
  projectId: string | null;
  /**
   * True while auth / db user / org list / project list are still settling.
   * On `/home` the org is derived from the active project, so it is
   * transiently null during that window — render a skeleton, not the empty
   * "no organization" state, so the welcome card doesn't flash for users who
   * actually have an org.
   */
  isContextLoading?: boolean;
}

// Mirrors the real home's header layout (greeting line + stats strip) so the
// loading state previews the page that's about to render rather than showing a
// bare spinner or the misleading empty state. Sizes/spacing track the real
// header (space-y-2, text-2xl greeting) to keep the preview faithful.
function HomeContextSkeleton() {
  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-8 sm:px-8">
        <header className="space-y-2">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-4 w-72" />
        </header>
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-20 w-full rounded-xl" />
      </div>
    </div>
  );
}

function getGreeting(d: Date): string {
  const h = d.getHours();
  if (h < 5) return "Working late";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

function deriveFirstName(opts: {
  workosFirst: string | null | undefined;
  fullName: string;
  email: string | null | undefined;
}): string {
  if (opts.workosFirst && opts.workosFirst.trim())
    return opts.workosFirst.trim();
  const fromFull = opts.fullName.split(" ")[0]?.trim();
  if (fromFull && fromFull.length > 1) return fromFull;
  const fromEmail = opts.email?.split("@")[0]?.trim();
  if (fromEmail) return fromEmail;
  return "there";
}

function McpjamAgentTakeoverFrame({
  onBack,
  onNewChat,
  children,
}: {
  onBack: () => void;
  onNewChat: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex items-center justify-between border-b border-border/40 px-4 py-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          aria-label="Back to home"
          className="h-8 w-8 rounded-full p-0 text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onNewChat}
          className="h-8 gap-1.5 rounded-full px-3 text-muted-foreground hover:text-foreground"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          <span>New chat</span>
        </Button>
      </div>
      {children}
    </div>
  );
}

// Escape hatch: the loading signals feeding `isContextLoading` (notably the db
// user bootstrap) can stick true indefinitely if a bootstrap mutation fails and
// never retries. Without a cap, that strands the user on a permanent skeleton
// instead of the actionable "Get started" CTA. After this long still resolving,
// fall through to the empty state — a brief skeleton on a genuinely slow load is
// the acceptable cost. Auth/orgs/projects normally settle in well under a second.
const HOME_CONTEXT_LOADING_TIMEOUT_MS = 8000;

export function HomeTab({
  organizationId,
  projectId,
  isContextLoading = false,
}: HomeTabProps) {
  const navigate = useAppNavigate();
  const workHome = useWorkHome(organizationId);
  const joined = workHome.cards?.joined;
  const [searchParams, setSearchParams] = useSearchParams();
  // With the agent off on the server, Home has no composer and no chat
  // takeover, whatever the URL asks for.
  const agentEnabled = isPlatformAgentEnabled();
  const sessionParam = agentEnabled ? searchParams.get("session") : null;
  const composeParam = agentEnabled && searchParams.get("compose") === "1";
  const checklistVariant = useHomeChecklistVariant();
  const handoff = useChecklistHandoff();
  const showChecklist =
    checklistVariant === "treatment" && !handoff.finished && Boolean(projectId);
  const showHome = !showChecklist && handoff.homeVisible;

  // Re-arms whenever loading restarts; only fires while still loading.
  const [loadingTimedOut, setLoadingTimedOut] = useState(false);
  useEffect(() => {
    if (!isContextLoading) {
      setLoadingTimedOut(false);
      return;
    }
    const timer = window.setTimeout(
      () => setLoadingTimedOut(true),
      HOME_CONTEXT_LOADING_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [isContextLoading]);
  const showContextSkeleton = isContextLoading && !loadingTimedOut;

  const handleSessionStart = useCallback(
    (id: string, firstMessage: string) => {
      // Stash the typed prompt so the inline thread can autosubmit it on
      // mount — without this, the hero would lose the message in the
      // hero-to-thread swap. sessionStorage (not localStorage) so a stale
      // pending message can't leak across browser sessions.
      //
      // The `fresh: true` flag distinguishes "user just minted this id and
      // hit submit" from "user landed on /home?session=<id> via the Recent
      // Chat pill". Without it, the thread can't tell the two apart and
      // would replay the prompt against an already-hydrated transcript if
      // hydration hadn't committed yet on the first effect pass.
      writePendingAgentPrompt(id, firstMessage);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("session", id);
          next.delete("compose");
          return next;
        },
        { replace: false },
      );
    },
    [setSearchParams],
  );

  const handleResumeSession = useCallback(
    (id: string) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("session", id);
          next.delete("compose");
          return next;
        },
        { replace: false },
      );
    },
    [setSearchParams],
  );

  const handleBackToHome = useCallback(() => {
    setSearchParams(
      (prev) => {
        // Drop any unconsumed pending payload for the session we're leaving;
        // otherwise a later resume of the same id replays the prompt and
        // re-renders the optimistic bubble over the hydrated transcript.
        clearPendingAgentPrompt(prev.get("session"));
        track("mcpjam_agent_back", {
          location: "home",
          surface: "home",
          had_session: Boolean(prev.get("session")),
        });
        const next = new URLSearchParams(prev);
        next.delete("session");
        next.delete("compose");
        return next;
      },
      { replace: false },
    );
  }, [setSearchParams]);

  // "New chat" inside the takeover keeps the user on the agent surface and
  // swaps the thread for an empty composer (Hero). A session id is minted
  // only when they actually submit, mirroring the scenario "Clear chat"
  // affordance — fresh slate without bouncing back to the greeting.
  const handleNewChat = useCallback(() => {
    setSearchParams(
      (prev) => {
        // Same rationale as handleBackToHome — drop the leaving session's
        // unconsumed pending payload so a later resume doesn't double-send.
        clearPendingAgentPrompt(prev.get("session"));
        track("mcpjam_agent_new_chat", {
          location: "home",
          surface: "home",
          had_session: Boolean(prev.get("session")),
        });
        const next = new URLSearchParams(prev);
        next.delete("session");
        next.set("compose", "1");
        return next;
      },
      { replace: false },
    );
  }, [setSearchParams]);
  const { user } = useAuth();
  const convexUser = useQuery("users:getCurrentUser" as any) as
    { name?: string } | undefined;

  const data = useQuery(
    "home:getOrgHomeData" as any,
    organizationId ? ({ organizationId } as any) : "skip",
  ) as
    | {
        memberCount: number;
        projects: { _id: string; name: string; icon?: string }[];
        totalServerCount: number;
        evalSuiteCount: number;
        recommendedServers: {
          name: string;
          url: string;
          description: string;
          category: string;
        }[];
        members: {
          _id: string;
          name: string;
          imageUrl: string | null;
          email: string;
        }[];
      }
    | undefined;

  type OrgMetricResult =
    | { value: number; refreshedAt: number | null; windowDays: number }
    | undefined;

  const toolExecutionCount = useQuery(
    "orgMetrics:getOrgMetric" as any,
    organizationId
      ? ({ organizationId, metric: "tool_executions_30d" } as any)
      : "skip",
  ) as OrgMetricResult;

  const messagesSentCount = useQuery(
    "orgMetrics:getOrgMetric" as any,
    organizationId
      ? ({ organizationId, metric: "messages_sent_30d" } as any)
      : "skip",
  ) as OrgMetricResult;

  const fullName =
    convexUser?.name ||
    [user?.firstName, user?.lastName].filter(Boolean).join(" ") ||
    "";
  const firstName = deriveFirstName({
    workosFirst: user?.firstName,
    fullName,
    email: user?.email,
  });
  const greeting = useMemo(() => getGreeting(new Date()), []);

  if (!organizationId) {
    if (showContextSkeleton) {
      return <HomeContextSkeleton />;
    }
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-background p-8 text-center">
        <p className="text-lg font-medium">Welcome to MCPJam</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          Join or create an organization to see your team&apos;s activity,
          connected servers, and projects in one place.
        </p>
        <Button onClick={() => navigate("/organizations")}>Get started</Button>
      </div>
    );
  }

  const isLoading = data === undefined;

  // PostHog/Attio-style chat takeover: when a session is active OR the user
  // chose "New chat" from inside the takeover, the entire home screen *becomes*
  // the conversation surface. The greeting, stats, and recommended cards drop
  // out until the user clicks Back.
  if (sessionParam || composeParam) {
    return (
      <McpjamAgentTakeoverFrame
        onBack={handleBackToHome}
        onNewChat={handleNewChat}
      >
        {sessionParam ? (
          <McpjamAgentThread
            key={sessionParam}
            sessionId={sessionParam}
            projectId={projectId}
            organizationId={organizationId}
            surface="home"
            variant="full"
            className="flex-1 min-h-0"
            onNewChat={handleNewChat}
          />
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 pb-20 pt-16">
              <McpjamAgentHero
                surface="home"
                onSessionStart={handleSessionStart}
                onResumeSession={handleResumeSession}
                ready={Boolean(projectId)}
              />
            </div>
          </div>
        )}
      </McpjamAgentTakeoverFrame>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div
        className={`mx-auto flex ${showHome ? "max-w-3xl" : "max-w-5xl"} flex-col gap-4 px-6 py-8 sm:px-8`}
      >
        {joined ? (
          <ErrorBoundary name="home-work-joined" fallback={null}>
            <WorkJoinedNotice
              joined={joined}
              personalOrganizationName={workHome.personalOrganizationName}
              onDismiss={() =>
                workHome.actions.dismiss(joined.organizationId, "joined")
              }
            />
          </ErrorBoundary>
        ) : null}
        <header className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
            {greeting}, {firstName}
          </h1>
          {showHome ? (
            <Rise active={handoff.rising}>
              <OrgStatsStrip
                memberCount={isLoading ? null : data!.memberCount}
                projectCount={isLoading ? null : data!.projects.length}
                totalServerCount={isLoading ? null : data!.totalServerCount}
                evalSuiteCount={isLoading ? null : data!.evalSuiteCount}
                toolExecutionCount={toolExecutionCount?.value ?? null}
                toolExecutionWindowDays={toolExecutionCount?.windowDays ?? 30}
                messagesSentCount={messagesSentCount?.value ?? null}
                messagesSentWindowDays={messagesSentCount?.windowDays ?? 30}
              />
            </Rise>
          ) : null}
        </header>
        {workHome.cards ? (
          <ErrorBoundary name="home-work-cards" fallback={null}>
            <WorkHomeCards
              organizationId={organizationId}
              organizationName={workHome.viewedOrganizationName}
              cards={workHome.cards}
              personalOrganizationName={workHome.personalOrganizationName}
              actions={workHome.actions}
            />
          </ErrorBoundary>
        ) : null}
        <OrganizationProjects projects={data?.projects} />

        <ChecklistPresence handoff={handoff}>
          {showChecklist ? (
            <ErrorBoundary
              name="home-checklist"
              fallback={null}
              onError={handoff.finishNow}
            >
              <HomeChecklist onFinished={handoff.finish} />
            </ErrorBoundary>
          ) : null}
        </ChecklistPresence>

        {showHome ? (
          <Rise active={handoff.rising} className="flex flex-col gap-4">
            {agentEnabled ? (
              <McpjamAgentHero
                surface="home"
                onSessionStart={handleSessionStart}
                onResumeSession={handleResumeSession}
                ready={Boolean(projectId)}
              />
            ) : null}

            <ProductUpdatesRow />

            <ErrorBoundary name="home-shared-slack-channel" fallback={null}>
              <SharedSlackChannelCard organizationId={organizationId} />
            </ErrorBoundary>

            <div className="grid gap-4 sm:grid-cols-2">
              <RecommendedServers
                servers={data?.recommendedServers}
                projectId={projectId}
              />
              <RecommendedHosts projectId={projectId} />
            </div>
          </Rise>
        ) : null}
      </div>
    </div>
  );
}
