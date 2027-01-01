/**
 * Record in the steps editor: a case-bound Playground chat where the author
 * plays the user. Stop waits for the last turn to end and for what it recorded
 * (decisions, app actions) to be written, then proposes the case with
 * `propose_eval_case`. Recording grades nothing and writes no iteration.
 */
import { useMemo, useRef, useState } from "react";
import type { UIMessage } from "ai";
import type { ProposedEvalCase } from "@mcpjam/sdk/platform";
import type { RecorderProps } from "@/components/chat-v2/thread/recorder-types";
import type { AssertPick } from "@/components/evals/assert-pick-chooser";
import { proposeSessionCase } from "@/lib/apis/session-case-api";
import { getChatHistoryState } from "@/lib/apis/web/chat-history-api";
import { recordingWriteState } from "@/lib/recording-writes";
import type { ScriptedStep, StepAssertion } from "@/shared/scripted-steps";
import { newStepId, stepAssertionToWidgetAssertion, type AssertStep } from "@/shared/steps";
import { getUserContextBlocks } from "@/shared/user-context-message";

export const NOT_SAVED_YET = "The last turn hasn't been saved yet. Wait a moment, then stop again.";
export const RECORDING_LOST = "Some clicks or answers from this run weren't saved. Record it again to build the case.";

/** A check added by clicking in the app, and the typed turn it follows. */
export type PickedCheck = { turn: number; step: AssertStep };

export type Recording = { sessionId: string; proposal: ProposedEvalCase; picks: PickedCheck[] };

/**
 * Whether the case compiler opens a prompt step for a user message: text the
 * person typed. A tool they ran by hand, or other context the chat added,
 * belongs to the prompt before it.
 */
function opensPrompt(message: UIMessage): boolean {
  const text = message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
  return text.trim().length > 0 && getUserContextBlocks(message) === null;
}

/** The typed prompt a user message belongs to, counting as the steps do. */
function turnOf(messages: readonly UIMessage[], promptIndex: number): number {
  let ordinal = -1;
  let turn = -1;
  for (const message of messages) {
    if (message.role !== "user") continue;
    ordinal += 1;
    if (opensPrompt(message)) turn += 1;
    if (ordinal === promptIndex) break;
  }
  return Math.max(turn, 0);
}

export function useCaseRecording({
  projectId,
  onRecorded,
}: {
  projectId: string | null;
  onRecorded: (recording: Recording) => void;
}) {
  const [phase, setPhase] = useState<"idle" | "recording" | "stopping">("idle");
  const [notice, setNotice] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [pendingPick, setPendingPick] = useState<AssertPick | null>(null);
  const [picks, setPicks] = useState<PickedCheck[]>([]);
  // What the live chat last reported. Read by Stop and the recorder, never rendered.
  const live = useRef({ chatSessionId: "", messages: [] as UIMessage[], busy: false, stopAtTurnEnd: false, picking });
  live.current.picking = picking;

  const finishStop = async () => {
    const { chatSessionId, messages } = live.current;
    live.current.stopAtTurnEnd = false;
    if (!chatSessionId || !messages.some((message) => message.role === "user")) {
      setNotice("Send the prompt before you stop.");
      return setPhase("recording");
    }
    setPhase("stopping");
    setNotice(null);
    try {
      const written = await recordingWriteState(chatSessionId);
      // Stopping again can't bring dropped records back; a new recording can.
      if (written === "lost") {
        setNotice(RECORDING_LOST);
        return setPhase("idle");
      }
      if (written === "waiting") {
        setNotice(NOT_SAVED_YET);
        return setPhase("recording");
      }
      const { session } = await getChatHistoryState({ chatSessionId, projectId: projectId ?? undefined });
      const proposal = await proposeSessionCase({ sessionId: session._id });
      setPhase("idle");
      onRecorded({ sessionId: session._id, proposal, picks });
    } catch (error) {
      console.warn("[record] could not propose a case", error);
      setNotice("Couldn't build the case from this recording. Stop again to try again.");
      setPhase("recording");
    }
  };
  // The chat's callbacks are stable, so they reach the latest Stop through a ref.
  const finish = useRef(finishStop);
  finish.current = finishStop;

  const panel = useMemo(
    () => ({
      onChatChange: (messages: UIMessage[], chatSessionId: string) => {
        live.current.messages = messages;
        live.current.chatSessionId = chatSessionId;
      },
      // The turn-ended signal: a Stop pressed mid-turn finishes here.
      onStreamingChange: (busy: boolean) => {
        live.current.busy = busy;
        if (!busy && live.current.stopAtTurnEnd) void finish.current();
      },
      recorder: {
        recordCapable: true,
        // The case is proposed from the session, so its clicks must be saved there.
        savePersonSteps: true,
        // A click that picks a check is a check, not a step of the journey.
        claimsStep: (event) => live.current.picking && (event.step as ScriptedStep).kind === "click",
        onRecorderStep: (event) => {
          const step = event.step as ScriptedStep;
          if (!live.current.picking || step.kind !== "click") return;
          setPendingPick({
            promptIndex: event.promptIndex,
            toolName: event.toolName,
            locator: step.target,
            elementText: event.elementText,
          });
        },
      } satisfies RecorderProps,
    }),
    [],
  );

  return {
    phase,
    notice,
    picking,
    pendingPick,
    picks,
    panel,
    start: () => {
      live.current = { ...live.current, chatSessionId: "", messages: [], busy: false, stopAtTurnEnd: false };
      setPicks([]);
      setNotice(null);
      setPhase("recording");
    },
    stop: () => {
      if (!live.current.busy) return void finishStop();
      live.current.stopAtTurnEnd = true;
      setNotice(null);
      setPhase("stopping");
    },
    keepRecording: () => {
      live.current.stopAtTurnEnd = false;
      setPhase("recording");
    },
    togglePicking: () => setPicking((on) => !on),
    confirmPick: (assertion: StepAssertion) => {
      if (!pendingPick) return;
      const { promptIndex, toolName } = pendingPick;
      setPicks((list) => [
        ...list,
        {
          turn: turnOf(live.current.messages, promptIndex),
          step: { id: newStepId("wassert"), kind: "assert", assertion: stepAssertionToWidgetAssertion(toolName, assertion) },
        },
      ]);
      setPendingPick(null);
      setPicking(false);
    },
    cancelPick: () => setPendingPick(null),
  };
}
