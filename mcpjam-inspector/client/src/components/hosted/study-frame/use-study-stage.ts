import { useState } from "react";
import type { StudyStepName } from "./study-steps";

export type StudyStage = StudyStepName | "session";

export interface StudyStageInput {
  /** The study the answers belong to; null until one is redeemed. */
  scenarioId: string | null;
  introGate: {
    consentDeclined: boolean;
    showConsent: boolean;
    showAuthPanel: boolean;
  };
  modelReady: boolean;
  checkingReachability: boolean;
  /** A `useOAuth` server with no answer here is still being asked whether it needs sign-in. */
  servers: ReadonlyArray<{ serverId: string; useOAuth: boolean }>;
  authorizationRequirements: Readonly<Record<string, string>>;
}

/**
 * Today's order: the recording notice, authorization, then the composer's
 * reasons, a model that can't run before tools still connecting. An open
 * authorization probe holds the stage too, so a sign-in it turns up takes the
 * chat's place instead of landing on it.
 */
export function resolveStudyStage(input: StudyStageInput): StudyStage {
  const { introGate, authorizationRequirements } = input;
  if (introGate.consentDeclined) return "left";
  if (introGate.showConsent) return "consent";
  if (introGate.showAuthPanel) return "server-sign-in";
  if (!input.modelReady) return "model-repair";
  const probing = input.servers.some(
    ({ serverId, useOAuth }) =>
      useOAuth &&
      (authorizationRequirements[serverId] ?? "checking") === "checking",
  );
  return input.checkingReachability || probing ? "connecting" : "session";
}

/**
 * Kept on the chat once the session starts: a 401 or a server enabled
 * mid-session gets today's layers over the chat instead of unmounting it.
 * Latched during render, like the consent answer; a study that goes away
 * (access lost) starts over when it returns.
 */
export function useStudyStage(input: StudyStageInput): StudyStage {
  const [startedFor, setStartedFor] = useState<string | null>(null);
  const stage = resolveStudyStage(input);
  const started = input.scenarioId !== null && startedFor === input.scenarioId;
  if (!started && stage === "session" && input.scenarioId !== null) {
    setStartedFor(input.scenarioId);
  } else if (input.scenarioId === null && startedFor !== null) {
    setStartedFor(null);
  }
  return started ? "session" : stage;
}
