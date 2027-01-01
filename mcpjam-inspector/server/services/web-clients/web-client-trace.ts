/**
 * The trace of a web client turn: the reply comes from the vendor's own saved
 * conversation, the tool calls from the wire (the forwarding endpoint's
 * ledger), joined as tightly as the vendor allows.
 *
 *  - `tool-use-id`: the conversation and the wire carry the same tool use id
 *    (claude.ai stamps `_meta["claudecode/toolUseId"]` on every call).
 *  - `time-only`: no id to join on (ChatGPT sends none), so the call is paired
 *    with the conversation's next unpaired call of the same tool, in order.
 *    The pairing is labeled so nobody reads it as a proven one.
 *  - `wire-only`: the server received a call the conversation never shows.
 *  - `narration-only`: the conversation shows a call no request carried.
 *  - `client-tool`: the vendor's own tool (claude.ai's `ToolSearch`) or
 *    another connector's, which never comes through MCPJam: shown, not graded.
 *
 * The wire is the turn's receipts (`turn-receipts.ts`). A hosted turn's carry
 * the arguments the server got, as the backend's ledger kept them; this
 * process's ledger holds hashes only. A refused receipt is shown with its
 * reason and never graded. Each call's answer, and the arguments a receipt
 * lacks, come from the turn's own call channel (`turn-calls.ts`), joined by
 * ledger entry id, or by tool use id when the backend keeps the row under its
 * own id or the call landed on another replica, or else by tool and in
 * order, as `time-only`.
 */
import type { ModelMessage } from "ai";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { mergeMcpToolOriginMetadata } from "@/shared/mcp-tool-origin-metadata";
import { harnessToolOutputError, toToolResultOutput } from "../../utils/harness/tool-result-output.js";
import { isRecord } from "./forwarding-wire.js";
import type { TurnCall, TurnCallOutcome, TurnReceipt } from "./turn-calls.js";
import type { LedgerEntry } from "./tool-call-ledger.js";
import type { HarnessPolicyBlockRecord } from "../../utils/harness/harness-proxy-policy-enforcement.js";
import type {
  ConversationToolCall,
  SavedConversation,
} from "../../utils/harness/real-ui/page-module.js";

export type WebToolCallMatch =
  | "tool-use-id"
  | "time-only"
  | "wire-only"
  | "narration-only"
  | "client-tool";

export type WebToolCall = {
  toolName: string;
  match: WebToolCallMatch;
  toolUseId?: string;
  ledgerEntryId?: string;
  /** The id the run's tool policy refused a call under, when the vendor gave it none. */
  policyBlockId?: string;
  serverId?: string;
  state?: LedgerEntry["state"];
  refusalReason?: string;
  forwardedAt?: string;
  settledAt?: string;
  /** When the vendor's saved conversation says it made the call, for a call no request carried. */
  at?: string;
  /** The arguments MCPJam forwarded, raw. */
  input?: unknown;
  /** The server's answer, raw, once it came back. */
  outcome?: TurnCallOutcome;
  /** Read back from the shared sink, redacted: shown and counted, never argument-graded. */
  inexactArguments?: true;
};

/** Joins the wire's calls to the conversation's, as described above. */
export function matchWebToolCalls(args: {
  wire: readonly TurnReceipt[];
  conversation: readonly ConversationToolCall[];
  serverOfConnector: (connectorId: string) => string | undefined;
  /** The calls the run's tool policy refused; a local gate's never reach the wire. */
  blocked?: readonly Pick<
    HarnessPolicyBlockRecord,
    "toolName" | "toolCallId"
  >[];
}): WebToolCall[] {
  const byTime = (a: { at?: string }, b: { at?: string }) =>
    (a.at ?? "").localeCompare(b.at ?? "");
  const narrated = args.conversation.filter((call) => !call.clientTool).sort(byTime);
  const paired = new Set<ConversationToolCall>();
  const calls: WebToolCall[] = [];
  const wire = [...args.wire].sort((a, b) => a.forwardedAt.localeCompare(b.forwardedAt));
  for (const entry of wire) {
    const byId = entry.toolUseId
      ? narrated.find((call) => !paired.has(call) && call.toolUseId === entry.toolUseId)
      : undefined;
    const byOrder = byId
      ? undefined
      : narrated.find(
          (call) => !paired.has(call) && !call.toolUseId && call.toolName === entry.toolName,
        );
    const partner = byId ?? byOrder;
    if (partner) paired.add(partner);
    calls.push({
      toolName: entry.toolName,
      match: byId ? "tool-use-id" : byOrder ? "time-only" : "wire-only",
      ...(entry.toolUseId ? { toolUseId: entry.toolUseId } : {}),
      ledgerEntryId: entry.id,
      ...(args.serverOfConnector(entry.connectorId)
        ? { serverId: args.serverOfConnector(entry.connectorId) }
        : {}),
      ...(entry.state === "refused"
        ? { refusalReason: entry.reason }
        : {
            state: entry.state,
            ...(entry.arguments !== undefined ? { input: entry.arguments } : {}),
            // Kept as an upload the ledger never serves: not graded unless
            // the turn's own channel has them exact.
            ...(entry.arguments === undefined && entry.argsInBlob
              ? { inexactArguments: true as const }
              : {}),
            ...(entry.settledAt ? { settledAt: entry.settledAt } : {}),
          }),
      forwardedAt: entry.forwardedAt,
    });
  }
  // A refused call that carries no id (ChatGPT's) takes the one its refusal
  // was recorded under, by tool and in order, so the grade leaves it out by
  // that id as it does a refused call that carries the vendor's own.
  const refusedAs = new Map<ConversationToolCall, string>();
  for (const block of args.blocked ?? []) {
    if (
      !block.toolCallId ||
      narrated.some((call) => call.toolUseId === block.toolCallId)
    )
      continue;
    const partner = narrated.find(
      (call) =>
        !paired.has(call) &&
        !refusedAs.has(call) &&
        !call.toolUseId &&
        call.toolName === block.toolName,
    );
    if (partner) refusedAs.set(partner, block.toolCallId);
  }
  for (const call of narrated) {
    if (paired.has(call)) continue;
    const policyBlockId = refusedAs.get(call);
    calls.push({
      toolName: call.toolName,
      match: "narration-only",
      ...(call.toolUseId ? { toolUseId: call.toolUseId } : {}),
      ...(policyBlockId ? { policyBlockId } : {}),
    });
  }
  for (const call of args.conversation.filter((each) => each.clientTool)) {
    calls.push({
      toolName: call.toolName,
      match: "client-tool",
      ...(call.toolUseId ? { toolUseId: call.toolUseId } : {}),
      ...(call.at ? { at: call.at } : {}),
    });
  }
  return calls;
}

/**
 * Gives each call its raw arguments and answer from the turn's channel. A
 * call the ledger here never saw, forwarded on another replica, or one the
 * backend's ledger keeps under its own id, joins by its tool use id. With none to join on (ChatGPT sends none), it pairs with the
 * conversation's next unpaired call of the same tool, in order, as
 * `matchWebToolCalls` pairs the ledger's; failing that, it is added as
 * `wire-only`.
 */
export function withTurnCalls(calls: readonly WebToolCall[], turnCalls: readonly TurnCall[]): WebToolCall[] {
  const unused = new Set(turnCalls);
  const take = (matches: (each: TurnCall) => boolean) => {
    const found = [...unused].find(matches);
    if (found) unused.delete(found);
    return found;
  };
  // A refused call reached no server, so nothing came back for it.
  const joinable = (call: WebToolCall) => call.refusalReason === undefined;
  // Every call's own entry first, so one joined by tool use id never takes another's.
  const own = calls.map((call) =>
    joinable(call) && call.ledgerEntryId !== undefined
      ? take((each) => each.ledgerEntryId === call.ledgerEntryId)
      : undefined,
  );
  const claimed = new Set<number>();
  const joined = calls.map((call, index) => {
    const raw =
      own[index] ??
      (joinable(call) && call.match !== "client-tool" && call.toolUseId !== undefined
        ? take((each) => each.toolUseId === call.toolUseId)
        : undefined);
    if (raw) claimed.add(index);
    return raw ? fromTurnCall(raw, call) : call;
  });
  // A receipt the backend keeps under its own id, for a vendor that sends no
  // tool use id (ChatGPT), has nothing to join on. Its record pairs with it by
  // tool, in order, before the conversation's narrated calls, and never with a
  // call another record already took, nor one on another server that has a
  // tool of the same name.
  for (const raw of [...unused]) {
    if (raw.toolUseId) continue;
    const index = joined.findIndex(
      (call, at) =>
        !claimed.has(at) &&
        joinable(call) &&
        call.state !== undefined &&
        !call.toolUseId &&
        (!call.serverId || !raw.serverId || call.serverId === raw.serverId) &&
        call.toolName === raw.toolName,
    );
    const partner = joined[index];
    if (!partner) continue;
    claimed.add(index);
    unused.delete(raw);
    joined[index] = fromTurnCall(raw, partner);
  }
  for (const raw of [...unused]) {
    const index = joined.findIndex(
      (call) =>
        call.match === "narration-only" && !call.toolUseId && !call.policyBlockId && call.toolName === raw.toolName,
    );
    const partner = joined[index];
    if (!partner) continue;
    unused.delete(raw);
    joined[index] = fromTurnCall(raw, { ...partner, match: "time-only" });
  }
  return [...joined, ...[...unused].map((raw) => fromTurnCall(raw, { toolName: raw.toolName, match: "wire-only" }))];
}

function fromTurnCall(raw: TurnCall, call: WebToolCall): WebToolCall {
  const { inexactArguments: _, ...rest } = call;
  return {
    ...rest,
    ...(call.match === "narration-only" ? { match: "wire-only" as const } : {}),
    ledgerEntryId: raw.ledgerEntryId,
    ...(raw.toolUseId && !call.toolUseId ? { toolUseId: raw.toolUseId } : {}),
    ...(raw.serverId && !call.serverId ? { serverId: raw.serverId } : {}),
    // The receipt's arguments, else the channel's, exact or not as it says.
    input: call.input ?? raw.arguments,
    ...(raw.outcome ? { outcome: raw.outcome } : {}),
    ...(call.input === undefined && raw.inexactArguments ? { inexactArguments: true as const } : {}),
  };
}

/**
 * A call's id in the stream and the transcript alike. One with no id of its
 * own is named within its turn: the transcript keeps every turn's calls, and
 * two turns' first calls must not share a name.
 */
export const webToolCallId = (call: WebToolCall, index: number, turnId: string) =>
  call.toolUseId ??
  call.ledgerEntryId ??
  call.policyBlockId ??
  `web-call-${turnId}-${index}`;

/** The text parts of an MCP tool result, as a tool that failed (`isError`) reports why. */
function resultText(result: unknown): string | undefined {
  if (!isRecord(result) || !Array.isArray(result.content)) return undefined;
  const text = result.content
    .flatMap((part) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("\n")
    .trim();
  return text || undefined;
}

/** What a failed call's card says: the server's own words when it gave any. */
export function webCallErrorText(outcome: TurnCallOutcome): string {
  const rpc = outcome.error;
  if (rpc && typeof rpc === "object" && "message" in rpc && typeof rpc.message === "string") return rpc.message;
  return (
    harnessToolOutputError(outcome.result) ??
    resultText(outcome.result) ??
    "The server returned an error with no message. Check Logs for the response."
  );
}

/**
 * The assistant's turn as the transcript stores it: its calls with their
 * real arguments, the answers that came back, then the reply. Where each
 * call came from stays beside it, so a reader can tell a call proven by id
 * from one paired by time.
 */
export function webTurnMessages(
  conversation: SavedConversation,
  calls: readonly WebToolCall[],
  turnId: string,
  unread = false,
): ModelMessage[] {
  const incomplete = unread || calls.some((call) =>
    call.state === "forwarded" || call.state === "lost" ||
    (call.match !== "client-tool" && call.match !== "narration-only" &&
      call.state === undefined && call.refusalReason === undefined)
  );
  const reply: ModelMessage = {
    role: "assistant",
    content: [{ type: "text", text: conversation.replyText }],
    ...(incomplete ? { providerOptions: { mcpjam: { webLedgerIncomplete: true } } } : {}),
  };
  if (calls.length === 0) return [reply];
  const ids = calls.map((call, index) => webToolCallId(call, index, turnId));
  const answered = calls.flatMap((call, index) => (call.outcome ? [{ call, id: ids[index]!, outcome: call.outcome }] : []));
  // Where the call came from, and its server. A reopened chat takes a
  // result's options in place of its call's, so the result repeats them.
  const origin = (call: WebToolCall) =>
    mergeMcpToolOriginMetadata(
      {
        mcpjam: {
          webClientMatch: call.match,
          webReceipt: call.state === "result" || call.state === "error",
          ...(call.refusalReason !== undefined ? { webRefusal: call.refusalReason } : {}),
          ...(call.ledgerEntryId ? { ledgerEntryId: call.ledgerEntryId } : {}),
          ...(call.inexactArguments ? { inexactArguments: true } : {}),
        },
      },
      call.serverId,
    );
  // A reopened card shows the server's own result (`result`), as the live
  // one did, rather than the model's `{ type: "json" }` copy, as native
  // forwarding's transcript does.
  const presented = (call: WebToolCall, outcome: TurnCallOutcome) => {
    const base = origin(call);
    if (outcome.isError) return { providerOptions: base };
    return { result: outcome.result, providerOptions: { ...base, mcpjam: { ...base?.mcpjam, resultPresentation: true } } };
  };
  return [
    {
      role: "assistant",
      content: calls.map((call, index) => ({
        type: "tool-call" as const,
        toolCallId: ids[index]!,
        toolName: call.toolName,
        input: call.input ?? {},
        providerExecuted: true,
        providerOptions: origin(call),
      })),
    },
    ...(answered.length > 0
      ? [
          {
            role: "tool" as const,
            content: answered.map(({ call, id, outcome }) => ({
              type: "tool-result" as const,
              toolCallId: id,
              toolName: call.toolName,
              output: outcome.isError
                ? { type: "error-text" as const, value: webCallErrorText(outcome) }
                : toToolResultOutput(outcome.result, false),
              ...presented(call, outcome),
            })),
          } as ModelMessage,
        ]
      : []),
    reply,
  ];
}

/**
 * One step span for the turn and one tool span per call. A turn whose page
 * stopped (`failed`) keeps the calls that reached the server on an errored
 * step.
 */
export function webTurnSpans(args: {
  calls: readonly WebToolCall[];
  turnId: string;
  startedAt: number;
  endedAt: number;
  promptIndex: number;
  modelId: string;
  failed?: boolean;
  /** The turn's ledger couldn't be read: its calls are unknown, not none. */
  unread?: boolean;
}): EvalTraceSpan[] {
  const offset = (iso: string | undefined, fallback: number) =>
    iso ? Math.max(0, Date.parse(iso) - args.startedAt) : fallback;
  const total = args.endedAt - args.startedAt;
  // The turn's, not one call's: while any call is unsettled, a call the wire
  // never showed may simply not have been seen yet. The same holds when the
  // ledger was never read.
  const evidenceStatus =
    args.unread || args.calls.some((call) => call.state === "forwarded")
      ? "incomplete"
      : "complete";
  const step: EvalTraceSpan = {
    id: "web-step-0",
    name: "Web client turn",
    category: "step",
    startMs: 0,
    endMs: total,
    promptIndex: args.promptIndex,
    stepIndex: 0,
    status: args.failed ? "error" : "ok",
    modelId: args.modelId,
  };
  return [
    step,
    ...args.calls.map((call, index): EvalTraceSpan => {
      const onWire = call.refusalReason === undefined && call.match !== "narration-only" && call.match !== "client-tool";
      // A call from another replica has no ledger state here, only its answer.
      const failed = call.state
        ? call.state === "error" || call.state === "lost"
        : call.outcome?.isError === true;
      // The client's own tool has no request to time, only the moment the
      // vendor saved for it: a point in the turn, not a bar across it.
      const clientTool = call.match === "client-tool";
      const startMs = Math.min(total, offset(clientTool ? call.at : call.forwardedAt, 0));
      return {
        id: `web-tool-${index}`,
        parentId: step.id,
        name: call.toolName,
        category: "tool",
        startMs,
        endMs: clientTool ? startMs : Math.max(startMs, offset(call.settledAt, total)),
        promptIndex: args.promptIndex,
        stepIndex: 0,
        status: failed || call.refusalReason !== undefined ? "error" : "ok",
        ...(call.refusalReason ? { error: call.refusalReason } : {}),
        toolCallId: webToolCallId(call, index, args.turnId),
        toolName: call.toolName,
        toolOrigin: clientTool ? "native" : "mcp",
        ...(call.serverId ? { serverId: call.serverId } : {}),
        outputSource: onWire ? (call.match === "wire-only" ? "reconstructed" : "evidence") : "narration",
        wireCorroborated: onWire,
        ...(call.ledgerEntryId ? { evidenceRequestId: call.ledgerEntryId } : {}),
        evidenceStatus,
      };
    }),
  ];
}
