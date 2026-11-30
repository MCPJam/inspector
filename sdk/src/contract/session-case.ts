import type { ClientActionReceipt } from "./client-action-receipt.js";
import type { InputAnswer } from "./input-answers.js";
import {
  MAX_RECORDED_TOOL_CALLS,
  MAX_TEST_STEPS,
  type ElementLocator,
  type InteractStep,
  type PromptStep,
  type RecordedToolCall,
  type StepAssertionPayload,
  type TestStep,
} from "./steps.js";
import {
  MAX_TOOL_APPROVAL_TIMES,
  MAX_TOOL_APPROVALS,
  type ToolApproval,
} from "./tool-approvals.js";

/**
 * Compiles a recorded session into an eval case (KES-1125): what the person
 * did becomes the script, what happened becomes proposed checks. Pure and
 * browser-safe, so "Save as test case", Record and agents share one compiler
 * through `propose_eval_case`.
 */

/** One stored transcript message, as the v1 session read returns it. */
export interface SessionCaseMessage {
  role: string;
  content: unknown;
}

/** One recorded app action: a click or typing in an app, by the person or a persona. */
export interface SessionCaseInteraction {
  promptIndex: number;
  stepIndex: number;
  toolCallId: string;
  /** The app's tool; read from the transcript when the row lacks it. */
  toolName?: string;
  action: string;
  actor?: string;
  ok?: boolean;
  locator?: ElementLocator;
  target?: { role: string; name: string; scope?: "host" };
  text?: string;
  followUps?: readonly string[];
}

export interface CompileSessionCaseInput {
  title: string;
  messages: readonly SessionCaseMessage[];
  receipts?: readonly ClientActionReceipt[];
  interactions?: readonly SessionCaseInteraction[];
  /** Server name for each tool call id, from the session's trace. */
  toolCallServers?: Readonly<Record<string, string>>;
  /** The server to assume when the session used exactly one. */
  soleServer?: string;
  /** Compile only the turn this prompt opened (0-based, counted over every user message). */
  promptIndex?: number;
}

export interface ProposedAssertion {
  /** The assert step in `case.steps` that holds it. */
  stepId: string;
  assertion: StepAssertionPayload;
  /** True when the recorded session already satisfies it. */
  satisfied: boolean;
}

export interface CompiledSessionCase {
  case: {
    title: string;
    steps: TestStep[];
    inputAnswers?: InputAnswer[];
    toolApprovals?: ToolApproval[];
  };
  proposals: ProposedAssertion[];
  /** What couldn't be compiled, in words an author can act on. */
  notes: string[];
}

/** The header the chat writes on context it adds on the user's side ("[Skill loaded by the user: x]"). */
const CONTEXT_HEADER = /^\[[^\]\n]+: [^\]\n]+\]\n/;
const EVENT_TURN_PREFIX = "Standing instruction:\n";
const CLICKS = new Set(["left_click", "double_click", "right_click"]);
/** What the recorder types in place of a value that looks like a secret. */
export const UNNAMED_SECRET = "{{secret:?}}";
const DECIDERS = new Set(["person", "persona"]);

interface ToolCall {
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

interface Turn {
  step: PromptStep;
  promptIndexes: number[];
  calls: ToolCall[];
}

export function compileSessionCase(
  input: CompileSessionCaseInput
): CompiledSessionCase {
  const notes: string[] = [];
  const followUps = new Set(
    (input.interactions ?? []).flatMap((row) => row.followUps ?? [])
  );
  const turns = readTurns(input.messages, followUps, input.promptIndex);
  if (!turns.length) {
    return {
      case: { title: input.title, steps: [] },
      proposals: [],
      notes: ["This session has no prompt typed by a person to start a case from."],
    };
  }
  const promptIndexes = new Set(turns.flatMap((turn) => turn.promptIndexes));
  const callTool = new Map(
    turns.flatMap((turn) => turn.calls.map((call) => [call.toolCallId, call.toolName] as const))
  );
  const serverOf = (toolCallId: string | undefined) =>
    (toolCallId && input.toolCallServers?.[toolCallId]) || input.soleServer;

  const steps: TestStep[] = [];
  const proposals: ProposedAssertion[] = [];
  const propose = (assertion: StepAssertionPayload) => {
    const stepId = `check-${proposals.length + 1}`;
    steps.push({ id: stepId, kind: "assert", assertion });
    proposals.push({ stepId, assertion, satisfied: true });
  };
  const interactionsByPrompt = groupInteractions(
    input.interactions ?? [],
    promptIndexes,
    callTool,
    notes
  );

  for (const turn of turns) {
    const recorded: RecordedToolCall[] = [];
    for (const call of turn.calls) {
      const serverName = serverOf(call.toolCallId);
      if (!serverName) {
        notes.push(
          `The server behind the ${call.toolName} call isn't recorded, so a frozen run can't replay it.`
        );
        continue;
      }
      recorded.push({ serverName, toolName: call.toolName, arguments: call.arguments });
    }
    if (recorded.length > MAX_RECORDED_TOOL_CALLS) {
      notes.push(
        `A prompt made ${recorded.length} tool calls; a frozen run replays the first ${MAX_RECORDED_TOOL_CALLS}.`
      );
    }
    steps.push({
      ...turn.step,
      ...(recorded.length && { recordedToolCalls: recorded.slice(0, MAX_RECORDED_TOOL_CALLS) }),
    });
    for (const step of turn.promptIndexes.flatMap((index) => interactionsByPrompt.get(index) ?? [])) {
      steps.push(step);
    }
    const proposedTools = new Set<string>();
    for (const call of turn.calls) {
      if (proposedTools.has(call.toolName)) continue;
      proposedTools.add(call.toolName);
      propose({
        type: "toolCalledWith",
        toolName: call.toolName,
        args: { args: call.arguments, argumentMatching: "partial" },
      });
    }
  }

  const decisions = (input.receipts ?? [])
    .filter((receipt) => DECIDERS.has(receipt.actor))
    .filter((receipt) => receiptInScope(receipt, callTool, input.promptIndex));
  const inputAnswers = compileReplies(decisions, notes);
  for (const reply of inputAnswers.proposals) propose(reply);
  const toolApprovals = compileApprovals(
    decisions,
    turns.flatMap((turn) => turn.calls),
    ranCallIds(input.messages),
    serverOf,
    notes
  );
  for (const rule of toolApprovals) {
    propose({
      type: "approvalDecided",
      ...(rule.server && { server: rule.server }),
      toolName: rule.tool,
      decision: rule.action === "approve" ? "approved" : "denied",
    });
  }

  if (steps.length > MAX_TEST_STEPS) {
    notes.push(`The recording needs ${steps.length} steps; a case holds ${MAX_TEST_STEPS}, so the rest were left out.`);
  }
  return {
    case: {
      title: input.title,
      steps: steps.slice(0, MAX_TEST_STEPS),
      ...(inputAnswers.answers.length && { inputAnswers: inputAnswers.answers }),
      ...(toolApprovals.length && { toolApprovals }),
    },
    proposals: proposals.filter((proposal) =>
      steps.slice(0, MAX_TEST_STEPS).some((step) => step.id === proposal.stepId)
    ),
    notes,
  };
}

/** Typed prompts and the tool calls the model made after each, counting user messages as the server does. */
function readTurns(
  messages: readonly SessionCaseMessage[],
  followUps: ReadonlySet<string>,
  only: number | undefined
): Turn[] {
  const turns: Turn[] = [];
  let promptIndex = -1;
  let current: Turn | undefined;
  for (const message of messages) {
    if (message.role === "user") {
      promptIndex += 1;
      const text = messageText(message.content).trim();
      const typed = text.length > 0 && !CONTEXT_HEADER.test(text) &&
        !text.startsWith(EVENT_TURN_PREFIX) && !followUps.has(text);
      if (typed && (only === undefined || only === promptIndex)) {
        current = {
          step: { id: `prompt-${turns.length + 1}`, kind: "prompt", prompt: text },
          promptIndexes: [promptIndex],
          calls: [],
        };
        turns.push(current);
      } else if (typed) {
        current = undefined;
      } else {
        current?.promptIndexes.push(promptIndex);
      }
      continue;
    }
    if (message.role !== "assistant" || !current || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const call = readToolCall(part);
      if (call) current.calls.push(call);
    }
  }
  return turns;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part && typeof part === "object" && (part as { type?: unknown }).type === "text"
        ? String((part as { text?: unknown }).text ?? "")
        : ""
    )
    .join("");
}

function readToolCall(part: unknown): ToolCall | undefined {
  if (!part || typeof part !== "object") return undefined;
  const row = part as Record<string, unknown>;
  if (row.type !== "tool-call" || typeof row.toolName !== "string" || typeof row.toolCallId !== "string") {
    return undefined;
  }
  const args = row.input ?? row.args;
  return {
    toolCallId: row.toolCallId,
    toolName: row.toolName,
    arguments: args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {},
  };
}

function receiptInScope(
  receipt: ClientActionReceipt,
  callTool: ReadonlyMap<string, string>,
  only: number | undefined
): boolean {
  if (only === undefined) return true;
  // A single-prompt save keeps only decisions on that prompt's calls: by the
  // call's id or, for a receipt that names no call (a multi-round question
  // names only its tool), by that tool being called in the prompt.
  if (receipt.invocationId !== undefined) return callTool.has(receipt.invocationId);
  return receipt.toolName !== undefined && [...callTool.values()].includes(receipt.toolName);
}

/** Interact steps for each prompt's recorded clicks and typing, in the order they happened. */
function groupInteractions(
  rows: readonly SessionCaseInteraction[],
  promptIndexes: ReadonlySet<number>,
  callTool: ReadonlyMap<string, string>,
  notes: string[]
): Map<number, InteractStep[]> {
  const byPrompt = new Map<number, InteractStep[]>();
  const sorted = [...rows]
    .filter((row) => promptIndexes.has(row.promptIndex))
    .sort((a, b) => a.promptIndex - b.promptIndex || a.stepIndex - b.stepIndex);
  let skipped = 0;
  let unnamedSecrets = 0;
  for (const row of sorted) {
    if (row.ok === false || (row.actor !== undefined && !DECIDERS.has(row.actor))) continue;
    const toolName = row.toolName ?? callTool.get(row.toolCallId);
    const target = row.locator ?? (row.target && {
      ...(row.target.scope && { scope: row.target.scope }),
      role: { role: row.target.role, name: row.target.name, exact: true },
    });
    const action = CLICKS.has(row.action) && target
      ? { kind: "click" as const, target, ...(row.action !== "left_click" && { clickType: row.action === "double_click" ? "double" as const : "right" as const }) }
      : row.action === "type" && target && row.text !== undefined
        ? { kind: "type" as const, target, text: row.text }
        : undefined;
    if (!toolName || !action) {
      skipped += 1;
      continue;
    }
    if (action.kind === "type" && action.text.includes(UNNAMED_SECRET)) unnamedSecrets += 1;
    const steps = byPrompt.get(row.promptIndex) ?? [];
    steps.push({ id: `app-${row.promptIndex}-${row.stepIndex}`, kind: "interact", toolName, action });
    byPrompt.set(row.promptIndex, steps);
  }
  if (unnamedSecrets) {
    notes.push(
      `${unnamedSecrets === 1 ? "A value typed in an app was" : `${unnamedSecrets} values typed in apps were`} recorded as a secret. Replace {{secret:?}} with {{secret:NAME}}, naming a project secret, before running the case.`
    );
  }
  if (skipped) {
    notes.push(
      skipped === 1
        ? "1 app action had no element to target and was left out."
        : `${skipped} app actions had no element to target and were left out.`
    );
  }
  return byPrompt;
}

/** A saved reply for each answered question, matched by server and tool (decision 13). */
function compileReplies(
  decisions: readonly ClientActionReceipt[],
  notes: string[]
): { answers: InputAnswer[]; proposals: StepAssertionPayload[] } {
  const questions = decisions.filter((receipt) => receipt.kind === "question");
  const answers: InputAnswer[] = [];
  const proposals: StepAssertionPayload[] = [];
  const action = { accepted: "accept", declined: "decline", cancelled: "cancel" } as const;
  const sameAsker = (a: ClientActionReceipt, b: ClientActionReceipt) =>
    a.serverName === b.serverName && a.toolName === b.toolName;
  for (const receipt of questions) {
    const replyAction = action[receipt.outcome as keyof typeof action];
    if (!replyAction) continue;
    const question = receipt.asked?.message
      ? `"${receipt.asked.message}"`
      : "a question";
    if (replyAction === "accept" && !receipt.reply) {
      notes.push(
        `The reply to ${question} wasn't recorded. Add it before saving.`
      );
      continue;
    }
    // Message text only tells apart two questions from the same tool, and
    // only its stable part: a question can carry an id or a date.
    const twins = questions.filter((other) => other !== receipt && sameAsker(other, receipt));
    const message = twins.length && receipt.asked ? stablePart(receipt.asked.message) : undefined;
    const answer: InputAnswer = {
      ...(receipt.serverName && { server: receipt.serverName }),
      ...(receipt.toolName && { tool: receipt.toolName }),
      ...(message && { message }),
      action: replyAction,
      ...(replyAction === "accept" && receipt.reply && { content: receipt.reply.content }),
    };
    if (
      !answers.some(
        (existing) => JSON.stringify(existing) === JSON.stringify(answer)
      )
    ) {
      answers.push(answer);
      // The recorder keeps back a reply value that reads as a secret, as it
      // does typing in an app.
      const secrets = Object.values(answer.content ?? {})
        .flatMap((value) => (Array.isArray(value) ? value : [value]))
        .filter(
          (value) => typeof value === "string" && value.includes(UNNAMED_SECRET)
        ).length;
      if (secrets) {
        notes.push(
          `${secrets === 1 ? "A value" : `${secrets} values`} in the reply to ${question} ${secrets === 1 ? "was" : "were"} recorded as a secret. Replace {{secret:?}} with {{secret:NAME}}, naming a project secret, before running the case.`
        );
      }
    }
    const asked = receipt.asked && stablePart(receipt.asked.message);
    if (asked && !proposals.some((p) => "messageContains" in p && p.messageContains === asked)) {
      proposals.push({
        type: "serverAsked",
        ...(receipt.serverName && { server: receipt.serverName }),
        messageContains: asked,
      });
    }
  }
  return { answers: answers.slice(0, 20), proposals };
}

/**
 * The part of a question that stays the same between runs: its first
 * sentence when that carries no number, else the words before the first
 * number (an id, a date, a count).
 */
export function stablePart(message: string): string | undefined {
  const trimmed = message.trim();
  const sentence = /^[^?.!:\n]*[?.!:]/.exec(trimmed)?.[0];
  if (sentence && !/\d/.test(sentence)) return sentence.slice(0, 500);
  const stable: string[] = [];
  for (const word of trimmed.split(/\s+/)) {
    if (/\d/.test(word)) break;
    stable.push(word);
  }
  const text = stable.join(" ").replace(/[\s([{#-]+$/, "").slice(0, 500);
  return text.length >= 3 ? text : undefined;
}

/** The calls whose result is in the transcript: the calls that ran. A denied call's result says so. */
function ranCallIds(messages: readonly SessionCaseMessage[]): Set<string> {
  const ran = new Set<string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const row = (part ?? {}) as {
        type?: unknown;
        toolCallId?: unknown;
        output?: unknown;
      };
      const output = row.output as { type?: unknown } | null | undefined;
      if (row.type !== "tool-result" || typeof row.toolCallId !== "string")
        continue;
      if (output?.type !== "execution-denied") ran.add(row.toolCallId);
    }
  }
  return ran;
}

/**
 * One rule per tool and decision. A deny rule is capped at the denials the
 * person made. An approve rule is capped at every call to its tool the
 * recording let run: on replay a tool with a rule asks on every call, so the
 * calls that ran before Tool Approval was on use up the cap too.
 */
function compileApprovals(
  decisions: readonly ClientActionReceipt[],
  calls: readonly ToolCall[],
  ran: ReadonlySet<string>,
  serverOf: (toolCallId: string | undefined) => string | undefined,
  notes: string[]
): ToolApproval[] {
  const callTool = new Map(
    calls.map((call) => [call.toolCallId, call.toolName])
  );
  const rules = new Map<string, ToolApproval>();
  // For each approve rule, the calls its receipts name and how many name none.
  const approved = new Map<
    ToolApproval,
    { ids: Set<string>; unnamed: number }
  >();
  const denied = new Set<string>();
  for (const receipt of decisions) {
    if (receipt.kind !== "approval") continue;
    if (receipt.outcome !== "approved" && receipt.outcome !== "denied")
      continue;
    const id = receipt.invocationId;
    if (receipt.outcome === "denied" && id) denied.add(id);
    const tool = receipt.toolName ?? (id ? callTool.get(id) : undefined);
    if (!tool) continue;
    const server = receipt.serverName ?? serverOf(id);
    const action = receipt.outcome === "approved" ? "approve" : "deny";
    const key = JSON.stringify([server, tool, action]);
    const rule = rules.get(key) ?? {
      ...(server && { server }),
      tool,
      action,
      times: 0,
    };
    rule.times = (rule.times ?? 0) + 1;
    rules.set(key, rule);
    if (action !== "approve") continue;
    const named = approved.get(rule) ?? { ids: new Set<string>(), unnamed: 0 };
    if (id) named.ids.add(id);
    else named.unnamed += 1;
    approved.set(rule, named);
  }
  // A tool the person only denied still ran the calls made before Tool
  // Approval was on. On replay those calls ask too, so they get an approve
  // rule ahead of the deny rule.
  const ordered: ToolApproval[] = [];
  for (const rule of rules.values()) {
    const approveKey = JSON.stringify([rule.server, rule.tool, "approve"]);
    if (rule.action === "deny" && !rules.has(approveKey)) {
      const earlier: ToolApproval = {
        ...(rule.server && { server: rule.server }),
        tool: rule.tool,
        action: "approve",
        times: 0,
      };
      approved.set(earlier, { ids: new Set<string>(), unnamed: 0 });
      ordered.push(earlier);
    }
    ordered.push(rule);
  }
  for (const [rule, named] of approved) {
    const unasked = calls.filter(
      (call) =>
        call.toolName === rule.tool &&
        ran.has(call.toolCallId) &&
        !denied.has(call.toolCallId) &&
        !named.ids.has(call.toolCallId) &&
        sameServer(rule.server, serverOf(call.toolCallId))
    ).length;
    // A receipt that names no call may be for one of these calls.
    const before = Math.max(0, unasked - named.unnamed);
    if (!before) continue;
    rule.times = Math.min((rule.times ?? 0) + before, MAX_TOOL_APPROVAL_TIMES);
    notes.push(
      `${before} ${rule.tool} ${before === 1 ? "call" : "calls"} ran before Tool Approval was on, so its approval rule allows ${rule.times} ${rule.times === 1 ? "call" : "calls"}.`
    );
  }
  const kept = ordered.filter((rule) => (rule.times ?? 1) > 0);
  return kept.slice(0, MAX_TOOL_APPROVALS).map((rule) => ({
    ...rule,
    times: Math.min(rule.times ?? 1, MAX_TOOL_APPROVAL_TIMES),
  }));
}

/** An unrecorded server on either side doesn't tell two calls apart. */
function sameServer(a: string | undefined, b: string | undefined): boolean {
  return a === undefined || b === undefined || a === b;
}
