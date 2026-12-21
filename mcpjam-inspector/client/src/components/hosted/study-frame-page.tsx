import { useRef, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import {
  StudyFrame,
  type StudyFrameProps,
} from "@/components/hosted/study-frame/StudyFrame";
import { StudyStep } from "@/components/hosted/study-frame/study-steps";
import {
  useStudyStage,
  type StudyStageInput,
} from "@/components/hosted/study-frame/use-study-stage";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import type { ScenarioSession } from "@/lib/scenario-session";
import type { ScenarioTaskItem } from "@/types/chatUi";

type StepProps = ComponentProps<typeof StudyStep>;

/** The switches a study session reads once: the frame, and the client page in it. */
type StudyFlag = "study-frame" | "client-page-user-testing";

/** Beside the consent latch, in the same per-tab, per-study scope. */
export function studyFlagStorageKey(flag: StudyFlag, scenarioId: string): string {
  return `scenario-${flag}-${scenarioId}`;
}

/**
 * Whether `flag` is on for this study. The first answer is kept per study in
 * `sessionStorage`, so neither a flag change nor a reload swaps the page
 * under a tester. A flag that hasn't answered yet shows today's page and
 * keeps nothing, until a session starts there without it: then "off" is
 * kept, as for a flag that never answers.
 */
function useKeptStudyFlag(
  flagKey: StudyFlag,
  scenarioId: string | null,
  sessionStarted: boolean,
): boolean {
  const flag = useFeatureFlagEnabled(flagKey);
  // The page's own copy of the decision, which holds where storage refuses it.
  const decided = useRef<{ scenarioId: string; on: boolean } | null>(null);
  if (!scenarioId) return flag === true;
  if (decided.current?.scenarioId === scenarioId) return decided.current.on;
  const key = studyFlagStorageKey(flagKey, scenarioId);
  const kept = readKept(key);
  const on =
    kept !== null ? kept === "1" : (flag ?? (sessionStarted ? false : undefined));
  if (on === undefined) return false;
  decided.current = { scenarioId, on };
  if (kept === null) keep(key, on);
  return on;
}

/** The kept decision, or null when there is none or storage refuses the read. */
function readKept(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Keeps the decision for a reload; false when storage refuses it. */
function keep(key: string, on: boolean): boolean {
  try {
    sessionStorage.setItem(key, on ? "1" : "0");
    return true;
  } catch {
    return false;
  }
}

/**
 * The study page's frame, from the page's own state, when `study-frame` is
 * on for this study: the bar's contents, the step that takes the stage until
 * the session is ready, and whether the stage then holds the client page.
 */
export function useStudyFramePage(page: {
  session: ScenarioSession | null;
  /** `session`, once it is the one for the link in the address bar. */
  link: ScenarioSession | null;
  landingReady: boolean;
  introGate: StepProps["introGate"];
  oauth: StepProps["oauth"] & {
    requirements: StudyStageInput["authorizationRequirements"];
  };
  servers: StudyStageInput["servers"];
  checkingReachability: boolean;
  unreachableServerNames: string[];
  client: { label: string; logoSrc: string; hostStyle: string };
  themeMode: StudyFrameProps["themeMode"];
  shellStyle: CSSProperties;
  tasks: readonly ScenarioTaskItem[];
  onCopyLink?: () => void;
  onReturnToStudy: () => void;
}): { frame: StudyFrameProps | null; step: ReactNode; clientPage: boolean } {
  const { session, link, introGate, oauth, tasks } = page;
  const scenarioId = session?.payload.scenarioId ?? null;
  const stage = useStudyStage({
    scenarioId,
    introGate,
    modelReady: session?.payload.modelReadiness?.ready !== false,
    checkingReachability: page.checkingReachability,
    servers: page.servers,
    authorizationRequirements: oauth.requirements,
  });
  // Started where the frame would mount the chat: consent given, sign-in done
  // or skipped, the model ready, the tools answered. On today's page the
  // composer is open to the tester by then.
  const started = page.landingReady && stage === "session";
  const enabled = useKeptStudyFlag("study-frame", scenarioId, started);
  // The client page takes the frame's stage, so only a framed session keeps it.
  const clientPage = useKeptStudyFlag(
    "client-page-user-testing",
    enabled ? scenarioId : null,
    started,
  );
  if (!enabled) return { frame: null, step: null, clientPage: false };

  const preview = session?.surface === "preview";
  return {
    frame: {
      client: link
        ? { label: page.client.label, logoSrc: page.client.logoSrc }
        : null,
      themeMode: page.themeMode,
      onCopyLink: page.onCopyLink,
      tasks:
        link && tasks.length > 0
          ? { scenarioId: link.payload.scenarioId, items: tasks }
          : undefined,
      onBackToStudy: link && preview ? page.onReturnToStudy : undefined,
      unreachableServerNames: page.unreachableServerNames,
      chatHost:
        page.landingReady && stage === "session"
          ? { hostStyle: page.client.hostStyle, style: page.shellStyle }
          : undefined,
    },
    step:
      stage === "session" ? null : (
        <StudyStep
          step={stage}
          hasTasks={tasks.length > 0}
          introGate={introGate}
          onLeave={preview ? page.onReturnToStudy : introGate.declineConsent}
          oauth={oauth}
        />
      ),
    clientPage,
  };
}

/**
 * The study frame when it is on, else today's shell. Switching the flag off
 * has to restore today's page exactly, so its shell and header stay as they
 * were until the frame is the only page.
 */
export function ScenarioPageLayout({
  frame,
  hostStyle,
  style,
  children,
}: {
  frame: StudyFrameProps | null;
  hostStyle: string;
  style: CSSProperties;
  children: ReactNode;
}) {
  if (frame) return <StudyFrame {...frame}>{children}</StudyFrame>;
  return (
    <div
      className="scenario-host-shell flex h-svh min-h-0 flex-col overflow-hidden"
      data-host-style={hostStyle}
      style={style}
    >
      {children}
    </div>
  );
}

/** Today's header, which the frame's bar replaces. */
export function ScenarioLegacyHeader({
  hidden,
  children,
}: {
  hidden: boolean;
  children: ReactNode;
}) {
  if (hidden) return null;
  return (
    <header className="border-b border-border/50 bg-background/95 backdrop-blur">
      {children}
    </header>
  );
}
