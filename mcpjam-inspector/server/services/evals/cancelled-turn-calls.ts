import type { MCPClientManager } from "@mcpjam/sdk";
import type { UncertainWrite } from "@/shared/eval-uncertain-writes";
import { clientDenialOf } from "@/shared/tool-approval";
import type {
  MCPJamToolCallEvent,
  MCPJamToolResultEvent,
} from "../../utils/mcpjam-stream-handler.js";
import type { DirectFullStreamPart } from "../../utils/direct-chat-turn-full-stream.js";
import { scrubCaseSecrets } from "./input-answers.js";

type TurnCall = Pick<
  MCPJamToolCallEvent,
  "toolCallId" | "toolName" | "input" | "serverId"
>;

type DispatchedCall = {
  toolName: string;
  arguments: Record<string, unknown>;
  toolCallId: string;
};

/**
 * The tool calls one turn dispatched, kept for a cancel.
 *
 * A cancelled turn returns no trace, so without this record the iteration
 * shows no calls even when a write reached its server. Each kind of turn
 * reports a call before it runs and its result after; a call with no
 * successful result when the turn stops has an unknown outcome.
 */
export function trackTurnCalls(
  manager: Pick<MCPClientManager, "getAllToolAnnotations">,
  now: () => number = Date.now,
) {
  const calls = new Map<string, TurnCall>();
  const settledAt = new Map<string, number>();
  const neverRan = new Set<string>();
  // MCP tools are assumed to write unless the server declares them read-only.
  const declaresReadOnly = (serverId: string, toolName: string) =>
    manager.getAllToolAnnotations(serverId)[toolName]?.readOnlyHint === true;
  const settledBefore = (toolCallId: string, at: number) =>
    neverRan.has(toolCallId) ||
    (settledAt.get(toolCallId) ?? Number.POSITIVE_INFINITY) < at;
  return {
    call(event: TurnCall) {
      if (!event.toolName) return;
      // Scrubbed here: a stop is recorded outside the scope that knows the secrets.
      const input = scrubCaseSecrets(event.input);
      calls.set(event.toolCallId, { ...event, input });
    },
    // An error says nothing about a write that may still land: a client-side
    // timeout or a dropped connection fails the call while the server keeps
    // running it. Only a success, or a call known not to have run, settles it.
    // A call that never ran is settled whenever its result arrives.
    result(
      event: Pick<
        MCPJamToolResultEvent,
        "toolCallId" | "isError" | "notDispatched"
      > &
        Partial<Pick<MCPJamToolResultEvent, "rawResult" | "output">>,
    ) {
      const output = event.output as { value?: unknown } | undefined;
      if (
        event.notDispatched ||
        (clientDenialOf(event.rawResult) ?? clientDenialOf(output?.value))
      )
        neverRan.add(event.toolCallId);
      else if (!event.isError) settledAt.set(event.toolCallId, now());
    },
    /**
     * Every call the turn dispatched, and the MCP writes it cannot confirm
     * settled before `confirmedLiveAt`, the last moment the run was known to
     * be live. Cancel reaches the worker late, so a write that settled after
     * that moment may have finished after the user pressed Cancel.
     */
    stopped(confirmedLiveAt = Number.POSITIVE_INFINITY): {
      calls: DispatchedCall[];
      uncertainWrites: UncertainWrite[];
    } {
      const dispatched = [...calls.values()];
      return {
        calls: dispatched.map((event) => ({
          toolName: event.toolName,
          arguments: (event.input ?? {}) as Record<string, unknown>,
          toolCallId: event.toolCallId,
        })),
        uncertainWrites: dispatched.flatMap((event) =>
          event.serverId &&
          !settledBefore(event.toolCallId, confirmedLiveAt) &&
          !declaresReadOnly(event.serverId, event.toolName)
            ? [
                {
                  toolName: event.toolName,
                  serverId: event.serverId,
                  toolCallId: event.toolCallId,
                },
              ]
            : [],
        ),
      };
    },
  };
}

export type TurnCalls = ReturnType<typeof trackTurnCalls>;

/** Notes one part of a turn MCPJam's own engine runs with the caller's key. */
export function noteStreamedCall(
  turn: TurnCalls,
  part: DirectFullStreamPart,
  serverIdOf: (toolName: string) => string | undefined,
) {
  const { toolCallId } = part as { toolCallId: string };
  switch (part.type) {
    case "tool-call":
      // The SDK answers a call with bad input itself and never sends it.
      if (part.invalid) return;
      turn.call({
        toolCallId,
        toolName: part.toolName,
        input: part.input,
        serverId: serverIdOf(part.toolName),
      });
      return;
    case "tool-result": {
      if (part.preliminary) return;
      const output = part.output as { isError?: unknown } | undefined;
      const isError = output?.isError === true;
      turn.result({ toolCallId, isError, rawResult: output });
      return;
    }
    case "tool-error":
      turn.result({ toolCallId, isError: true });
  }
}

/** The calls of every turn in one iteration, read when it stops. */
export function trackIterationCalls(
  manager: Pick<MCPClientManager, "getAllToolAnnotations">,
) {
  const turns: TurnCalls[] = [];
  return {
    turn(): TurnCalls {
      const turn = trackTurnCalls(manager);
      turns.push(turn);
      return turn;
    },
    calls(): DispatchedCall[] {
      return turns.flatMap((turn) => turn.stopped().calls);
    },
    /** Whether any turn dispatched an MCP call that may write. */
    dispatchedWrite(): boolean {
      return turns.some(
        (turn) =>
          turn.stopped(Number.NEGATIVE_INFINITY).uncertainWrites.length > 0,
      );
    },
    uncertainWrites(confirmedLiveAt?: number): UncertainWrite[] {
      return turns.flatMap(
        (turn) => turn.stopped(confirmedLiveAt).uncertainWrites,
      );
    },
  };
}

export type IterationCalls = ReturnType<typeof trackIterationCalls>;
