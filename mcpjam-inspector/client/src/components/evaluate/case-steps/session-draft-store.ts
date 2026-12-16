/**
 * The case proposed from a session ("Save as test case", or Record in the
 * steps editor), held until it is saved. One at a time: the steps editor opens
 * it at `draft:session` in the suite it was opened in, and a suite change
 * carries a new case to the next suite.
 */
import { useSyncExternalStore } from "react";
import type { ProposedEvalCase } from "@mcpjam/sdk/platform";
import { DEFAULTS } from "@/components/evals/constants";
import type { EvalSuiteOverviewEntry } from "@/components/evals/types";
import { isCiOwnedSuite } from "@/lib/evals/is-ci-owned-suite";
import { insertStepAfter, lastStepIdOfTurn } from "@/shared/steps";
import { initialToolsChoice, readSimpleCase } from "../simple-case/simple-case-model";
import type { CaseStepsDraft } from "./case-step-edits";
import { blankCaseStepsDraft } from "./case-steps-seed";
import type { Recording } from "./use-case-recording";

export type SessionCaseDraft = {
  /** The stored session (`chatSessions` id) it was proposed from. */
  sessionId: string;
  promptIndex?: number;
  projectId: string;
  suiteId: string;
  /** Servers the session ran against. */
  serverNames: string[];
  /** A Playground chat, Record in the steps editor, or another session (a goal run). */
  origin: "chat" | "recording" | "session";
  /** The saved case a recording replaces the script of; absent for a new case. */
  testCaseId?: string;
  draft: CaseStepsDraft;
  /** Assert steps the compiler proposed that pass on the recording. */
  proposed: string[];
  /** What couldn't be compiled, in the compiler's words. */
  notes: string[];
};

let current: SessionCaseDraft | null = null;
const listeners = new Set<() => void>();

export function setSessionCaseDraft(next: SessionCaseDraft | null) {
  current = next;
  for (const listener of listeners) listener();
}

export function clearSessionCaseDraft(expected: SessionCaseDraft): boolean {
  if (current !== expected) return false;
  setSessionCaseDraft(null);
  return true;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useSessionCaseDraft(): SessionCaseDraft | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** The editor's draft for a proposal: its steps, replies and approvals. */
export function proposalToDraft(proposal: ProposedEvalCase): Pick<SessionCaseDraft, "draft" | "proposed" | "notes"> {
  const { title, steps, inputAnswers, toolApprovals } = proposal.case;
  return {
    draft: {
      ...blankCaseStepsDraft(title, DEFAULTS.RUNS_PER_TEST),
      steps,
      toolsChoice: initialToolsChoice({ tools: readSimpleCase(steps).tools }),
      ...(inputAnswers?.length ? { inputAnswers } : {}),
      ...(toolApprovals?.length ? { toolApprovals } : {}),
    },
    proposed: proposal.proposals.filter((item) => item.satisfied).map((item) => item.stepId),
    notes: proposal.notes,
  };
}

/**
 * The suite a proposal opens in: the newest editable suite with every server
 * the session used, else the newest editable suite. The author can pick
 * another beside Save case.
 */
export function pickSuiteForSession(
  entries: readonly EvalSuiteOverviewEntry[],
  serverNames: readonly string[],
): string | null {
  const suites = entries
    .map((entry) => entry.suite)
    .filter((suite) => !isCiOwnedSuite(suite))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const covering = suites.find(
    (suite) => serverNames.length > 0 && serverNames.every((name) => suite.environment.servers.includes(name)),
  );
  return (covering ?? suites[0])?._id ?? null;
}

/**
 * A recording's proposal over the case it was recorded in: its steps, with the
 * checks the author added by clicking placed after their turn, and its replies
 * and approvals. The case keeps its title, runs, outcome and settings.
 */
export function recordingToDraft(
  current: CaseStepsDraft,
  { proposal, picks }: Recording,
  keepTitle: boolean,
): Pick<SessionCaseDraft, "draft" | "proposed" | "notes"> {
  const proposed = proposalToDraft(proposal);
  const steps = picks.reduce(
    (list, pick) => insertStepAfter(list, lastStepIdOfTurn(list, pick.turn) ?? list.at(-1)?.id ?? null, pick.step),
    proposed.draft.steps,
  );
  const { title, toolsChoice, inputAnswers, toolApprovals } = proposed.draft;
  return {
    ...proposed,
    draft: { ...current, steps, toolsChoice, inputAnswers, toolApprovals, title: keepTitle ? current.title : title },
  };
}
