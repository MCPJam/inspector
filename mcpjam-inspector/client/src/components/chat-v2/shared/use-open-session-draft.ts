/**
 * "Save as test case" behind `eval-recorded-cases` and the steps editor flag:
 * propose the case the session becomes and open it as a draft in the steps
 * editor, in place of today's dialog and backend save.
 */
import { useQuery } from "convex/react";
import { useState } from "react";
import { draftTestCaseId } from "@/components/evals/draft-test-case";
import type { EvalSuiteOverviewEntry } from "@/components/evals/types";
import {
  pickSuiteForSession,
  proposalToDraft,
  setSessionCaseDraft,
} from "@/components/evaluate/case-steps/session-draft-store";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { EVAL_RECORDED_CASES_FLAG } from "@/hooks/use-decision-recording";
import { TEST_CASE_STEPS_EDITOR_FLAG } from "@/hooks/use-test-case-steps-editor-enabled";
import { buildEvaluatePath, navigateApp } from "@/lib/app-navigation";
import { proposeSessionCase } from "@/lib/apis/session-case-api";
import { getChatHistoryState } from "@/lib/apis/web/chat-history-api";
import { recordingWritten } from "@/lib/recording-writes";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { toast } from "@/lib/toast";

export type OpenSessionDraftInput = {
  projectId: string;
  /** A chat on this page by its runtime id (its queued decisions are written first), or a stored session. */
  session: { chatSessionId: string } | { sessionId: string };
  promptIndex?: number;
  title?: string;
  /** Servers the session ran against; the suite picked should have them. */
  serverNames?: string[];
  /** Open in this suite instead of picking one. */
  suiteId?: string;
};

/** `no-suite`: none to open it in (or the list hasn't loaded); today's dialog can make one. */
export type OpenSessionDraftOutcome = "opened" | "no-suite" | "failed";

/** `projectId` is where a suite is picked; null when the caller passes `suiteId`. */
export function useOpenSessionDraft(projectId: string | null) {
  const recordedCases = useFeatureFlagEnabled(EVAL_RECORDED_CASES_FLAG) === true;
  const stepsEditor = useFeatureFlagEnabled(TEST_CASE_STEPS_EDITOR_FLAG) === true;
  const enabled = recordedCases && stepsEditor;
  const userReady = useDbUserReady();
  const suites = useQuery(
    "testSuites:getTestSuitesOverview" as never,
    enabled && userReady && projectId ? ({ projectId } as never) : "skip",
  ) as EvalSuiteOverviewEntry[] | undefined;
  const [opening, setOpening] = useState(false);

  const open = async (input: OpenSessionDraftInput): Promise<OpenSessionDraftOutcome> => {
    const { session } = input;
    const serverNames = input.serverNames ?? [];
    setOpening(true);
    try {
      if ("chatSessionId" in session && !(await recordingWritten(session.chatSessionId))) {
        toast.error("The last turn hasn't been saved yet. Wait a moment, then save it again.");
        return "failed";
      }
      const suiteId = input.suiteId ?? pickSuiteForSession(suites ?? [], serverNames);
      if (!suiteId) return "no-suite";
      const sessionId =
        "sessionId" in session
          ? session.sessionId
          : (await getChatHistoryState({ chatSessionId: session.chatSessionId, projectId: input.projectId }))
              .session._id;
      const proposal = await proposeSessionCase({ sessionId, promptIndex: input.promptIndex, title: input.title });
      setSessionCaseDraft({
        sessionId,
        projectId: input.projectId,
        suiteId,
        serverNames,
        origin: "chatSessionId" in session ? "chat" : "session",
        ...proposalToDraft(proposal),
      });
      navigateApp(buildEvaluatePath({ type: "test-edit", suiteId, testId: draftTestCaseId("session") }));
      return "opened";
    } catch (error) {
      console.warn("[save-as-test-case] could not propose a case", error);
      toast.error("Couldn't build a test case from this chat. Try again.");
      return "failed";
    } finally {
      setOpening(false);
    }
  };

  return { enabled, opening, open };
}
