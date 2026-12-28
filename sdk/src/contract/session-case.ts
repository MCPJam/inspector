import type { ClientActionReceipt } from "./client-action-receipt.js";
import {
  MAX_INPUT_ANSWER_MESSAGE_CHARS,
  MAX_INPUT_ANSWERS,
  type InputAnswer,
} from "./input-answers.js";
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
  /** The server every call went to, when the caller knows the session could reach only that one. */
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

/** Why a note was written, so a caller can act on it without reading it. */
export type SessionCaseIssueCode =
  | "no_prompt"
  | "server_unnamed"
  | "calls_over_cap"
  | "steps_over_cap"
  | "approval_unplaced"
  | "approval_times_widened"
  | "unnamed_secret"
  | "app_action_dropped"
  | "reply_unrecorded"
  | "replies_over_cap"
  // Raised by the session reader (`compileSessionRead`), not the compiler.
  | "spans_partial"
  | "transcript_unread";

export interface SessionCaseIssue {
  code: SessionCaseIssueCode;
  message: string;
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
  /** The same notes, in order, each with its code. */
  issues: SessionCaseIssue[];
}

const NO_PROMPT = "This session has no prompt typed by a person to start a case from.";

function note(notes: SessionCaseIssue[], code: SessionCaseIssueCode, message: string) {
  notes.push({ code, message });
}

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
  const notes: SessionCaseIssue[] = [];
  const followUps = new Set(
    (input.interactions ?? []).flatMap((row) => row.followUps ?? [])
  );
  const turns = readTurns(input.messages, followUps, input.promptIndex);
  if (!turns.length) {
    return {
      case: { title: input.title, steps: [] },
      proposals: [],
      notes: [NO_PROMPT],
      issues: [{ code: "no_prompt", message: NO_PROMPT }],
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
        note(notes, "server_unnamed",
          `The server behind the ${call.toolName} call isn't recorded, so a frozen run can't replay it.`
        );
        continue;
      }
      recorded.push({ serverName, toolName: call.toolName, arguments: call.arguments });
    }
    if (recorded.length > MAX_RECORDED_TOOL_CALLS) {
      note(notes, "calls_over_cap",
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

  const decisions = placeApprovals(
    (input.receipts ?? [])
      .filter((receipt) => DECIDERS.has(receipt.actor))
      .filter((receipt) =>
        receiptInScope(receipt, callTool, input.promptIndex)
      ),
    input.promptIndex === undefined
      ? undefined
      : readTurns(input.messages, followUps, undefined).filter(
          (turn) =>
            !turn.promptIndexes.some((index) => promptIndexes.has(index))
        ),
    notes
  );
  const inputAnswers = compileReplies(decisions, notes);
  for (const reply of inputAnswers.proposals) propose(reply);
  const toolApprovals = compileApprovals(
    decisions,
    turns.flatMap((turn) => turn.calls),
    ranCallIds(input.messages),
    serverOf,
    notes
  );
  // Rules split by the order of the calls they cover, so one tool can have
  // two approve rules; the check is the same for both.
  const decided = new Set<string>();
  for (const rule of toolApprovals) {
    const key = JSON.stringify([rule.server, rule.tool, rule.action]);
    if (decided.has(key)) continue;
    decided.add(key);
    propose({
      type: "approvalDecided",
      ...(rule.server && { server: rule.server }),
      toolName: rule.tool,
      decision: rule.action === "approve" ? "approved" : "denied",
    });
  }

  if (steps.length > MAX_TEST_STEPS) {
    note(notes, "steps_over_cap", `The recording needs ${steps.length} steps; a case holds ${MAX_TEST_STEPS}, so the rest were left out.`);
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
    notes: notes.map((issue) => issue.message),
    issues: notes,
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
      const typed =
        text.length > 0 &&
        !isContextHeader(text) &&
        !text.startsWith(EVENT_TURN_PREFIX) &&
        !followUps.has(text);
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

/**
 * Whether a user message starts with the header the chat writes on context it
 * adds on the user's side: "[Skill loaded by the user: x]" and a newline. The
 * subject is one line and may hold brackets ("flights [QA]"), so the header
 * runs to the last `]` on its line. A scan rather than a regex, so a long
 * message can't make it backtrack.
 */
function isContextHeader(text: string): boolean {
  const newline = text.indexOf("\n");
  if (!text.startsWith("[") || newline < 0) return false;
  const header = text.slice(0, newline);
  const colon = header.indexOf(": ");
  return (
    colon > 1 &&
    header.endsWith("]") &&
    header.length > colon + 2 &&
    !header.slice(1, colon).includes("]")
  );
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

/**
 * On a single-prompt save, leaves out an approval that names no call when
 * another prompt called its tool too: it can't be told apart from that
 * prompt's, and keeping it would let this prompt's rule allow an extra call.
 */
function placeApprovals(
  decisions: readonly ClientActionReceipt[],
  otherTurns: readonly Turn[] | undefined,
  notes: SessionCaseIssue[]
): ClientActionReceipt[] {
  if (!otherTurns) return [...decisions];
  const elsewhere = new Set(
    otherTurns.flatMap((turn) => turn.calls.map((call) => call.toolName))
  );
  const unplaced = new Map<string, number>();
  const kept = decisions.filter((receipt) => {
    const tool = receipt.toolName;
    if (
      receipt.kind !== "approval" ||
      (receipt.outcome !== "approved" && receipt.outcome !== "denied") ||
      receipt.invocationId !== undefined ||
      tool === undefined ||
      !elsewhere.has(tool)
    ) {
      return true;
    }
    unplaced.set(tool, (unplaced.get(tool) ?? 0) + 1);
    return false;
  });
  for (const [tool, count] of unplaced) {
    note(notes, "approval_unplaced",
      count === 1
        ? `A ${tool} approval doesn't name its call, and other prompts called ${tool} too, so it was left out. Add an approval rule if this prompt needs one.`
        : `${count} ${tool} approvals don't name their calls, and other prompts called ${tool} too, so they were left out. Add an approval rule if this prompt needs one.`
    );
  }
  return kept;
}

/** Interact steps for each prompt's recorded clicks and typing, in the order they happened. */
function groupInteractions(
  rows: readonly SessionCaseInteraction[],
  promptIndexes: ReadonlySet<number>,
  callTool: ReadonlyMap<string, string>,
  notes: SessionCaseIssue[]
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
    note(notes, "unnamed_secret",
      `${unnamedSecrets === 1 ? "A value typed in an app was" : `${unnamedSecrets} values typed in apps were`} recorded as a secret. Replace {{secret:?}} with {{secret:NAME}}, naming a project secret, before running the case.`
    );
  }
  if (skipped) {
    note(notes, "app_action_dropped",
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
  notes: SessionCaseIssue[]
): { answers: InputAnswer[]; proposals: StepAssertionPayload[] } {
  const questions = decisions.filter((receipt) => receipt.kind === "question");
  const answers: InputAnswer[] = [];
  // Replies that must come before `answers`; see `shadowed` below.
  const ahead: InputAnswer[] = [];
  const proposals: StepAssertionPayload[] = [];
  const action = { accepted: "accept", declined: "decline", cancelled: "cancel" } as const;
  const sameAsker = (a: ClientActionReceipt, b: ClientActionReceipt) =>
    a.serverName === b.serverName && a.toolName === b.toolName;
  const sent = (receipt: ClientActionReceipt) =>
    JSON.stringify([receipt.outcome, receipt.reply?.content ?? null]);
  for (const receipt of questions) {
    const replyAction = action[receipt.outcome as keyof typeof action];
    if (!replyAction) continue;
    const question = receipt.asked?.message
      ? `"${receipt.asked.message}"`
      : "a question";
    if (replyAction === "accept" && !receipt.reply) {
      note(notes, "reply_unrecorded",
        `The reply to ${question} wasn't recorded. Add it before saving.`
      );
      continue;
    }
    // Message text only tells apart two questions from the same tool, and
    // only its stable part: a question can carry an id or a date.
    const twins = questions.filter((other) => other !== receipt && sameAsker(other, receipt));
    const stable =
      twins.length && receipt.asked
        ? stablePart(receipt.asked.message)
        : undefined;
    // Replay answers a question with the first saved reply whose text it
    // contains. When an earlier question had the same stable text ("Seat for
    // passenger 1?", then "2?") and a different reply, this reply keeps the
    // words only its question has and goes ahead of that one's.
    const differing = twins.flatMap((other) =>
      other.asked && sent(other) !== sent(receipt)
        ? [{ receipt: other, message: other.asked.message }]
        : []
    );
    const shadowed = differing.some(
      (other) =>
        questions.indexOf(other.receipt) < questions.indexOf(receipt) &&
        stablePart(other.message) === stable
    );
    const message =
      shadowed && receipt.asked
        ? tellingText(
            receipt.asked.message,
            differing.map((other) => other.message)
          )
        : stable;
    const answer: InputAnswer = {
      ...(receipt.serverName && { server: receipt.serverName }),
      ...(receipt.toolName && { tool: receipt.toolName }),
      ...(message && { message }),
      action: replyAction,
      ...(replyAction === "accept" && receipt.reply && { content: receipt.reply.content }),
    };
    if (
      ![...ahead, ...answers].some(
        (existing) => JSON.stringify(existing) === JSON.stringify(answer)
      )
    ) {
      (shadowed ? ahead : answers).push(answer);
      // The recorder keeps back a reply value that reads as a secret, as it
      // does typing in an app.
      const secrets = Object.values(answer.content ?? {})
        .flatMap((value) => (Array.isArray(value) ? value : [value]))
        .filter(
          (value) => typeof value === "string" && value.includes(UNNAMED_SECRET)
        ).length;
      if (secrets) {
        note(notes, "unnamed_secret",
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
  const all = [...ahead, ...answers];
  if (all.length > MAX_INPUT_ANSWERS) {
    note(notes, "replies_over_cap",
      `The recording has ${all.length} replies; a case holds ${MAX_INPUT_ANSWERS}, so the rest were left out.`
    );
  }
  return { answers: all.slice(0, MAX_INPUT_ANSWERS), proposals };
}

/**
 * The shortest start of a question, in whole words, that none of `others`
 * contains, so a saved reply with it as its text fits only this question.
 */
function tellingText(message: string, others: readonly string[]): string {
  const trimmed = message.trim();
  for (const word of trimmed.matchAll(/\S+/g)) {
    const text = trimmed.slice(0, word.index + word[0].length);
    if (!others.some((other) => other.includes(text))) {
      return text.slice(0, MAX_INPUT_ANSWER_MESSAGE_CHARS);
    }
  }
  return trimmed.slice(0, MAX_INPUT_ANSWER_MESSAGE_CHARS);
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
  const text = withoutTrailingOpeners(stable.join(" ")).slice(0, 500);
  return text.length >= 3 ? text : undefined;
}

/**
 * Drops trailing spaces and the openers a cut leaves behind ("(", "[", "{",
 * "#", "-"). A scan from the end, so a long run of them can't make a regex
 * backtrack.
 */
function withoutTrailingOpeners(text: string): string {
  let end = text.length;
  while (end > 0 && /[\s([{#-]/.test(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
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
 * One rule per tool and decision, split into runs in call order when a tool
 * has both (see `inCallOrder`). A deny rule is capped at the denials the
 * person made. An approve rule is capped at every call to its tool the
 * recording let run: on replay a tool with a rule asks on every call, so the
 * calls that ran before Tool Approval was on use up the cap too.
 */
function compileApprovals(
  decisions: readonly ClientActionReceipt[],
  calls: readonly ToolCall[],
  ran: ReadonlySet<string>,
  serverOf: (toolCallId: string | undefined) => string | undefined,
  notes: SessionCaseIssue[]
): ToolApproval[] {
  const callTool = new Map(
    calls.map((call) => [call.toolCallId, call.toolName])
  );
  const rules = new Map<string, ToolApproval>();
  const ruleFor = (
    server: string | undefined,
    tool: string,
    action: ToolApproval["action"]
  ) => {
    const key = JSON.stringify([server, tool, action]);
    const rule = rules.get(key) ?? {
      ...(server && { server }),
      tool,
      action,
      times: 0,
    };
    rules.set(key, rule);
    return rule;
  };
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
    const rule = ruleFor(server, tool, action);
    rule.times = (rule.times ?? 0) + 1;
    if (action !== "approve") continue;
    const named = approved.get(rule) ?? { ids: new Set<string>(), unnamed: 0 };
    if (id) named.ids.add(id);
    else named.unnamed += 1;
    approved.set(rule, named);
  }
  // A tool the person only denied still ran the calls made before Tool
  // Approval was on. On replay those calls ask too, so it gets an approve
  // rule as well.
  for (const rule of [...rules.values()]) {
    if (rule.action !== "deny") continue;
    const approve = ruleFor(rule.server, rule.tool, "approve");
    if (!approved.has(approve)) {
      approved.set(approve, { ids: new Set<string>(), unnamed: 0 });
    }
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
    note(notes, "approval_times_widened",
      `${before} ${rule.tool} ${before === 1 ? "call" : "calls"} ran before Tool Approval was on, so its approval rule allows ${rule.times} ${rule.times === 1 ? "call" : "calls"}.`
    );
  }
  // The ledger spends a tool's rules in order, so a tool with both decisions
  // gets them in the order of the calls they cover.
  const ordered: ToolApproval[] = [];
  const placed = new Set<string>();
  for (const rule of rules.values()) {
    const pair = JSON.stringify([rule.server, rule.tool]);
    if (placed.has(pair)) continue;
    placed.add(pair);
    const approve = rules.get(
      JSON.stringify([rule.server, rule.tool, "approve"])
    );
    const deny = rules.get(JSON.stringify([rule.server, rule.tool, "deny"]));
    if (!approve || !deny) {
      ordered.push(rule);
      continue;
    }
    const covered = calls.filter(
      (call) =>
        call.toolName === rule.tool &&
        sameServer(rule.server, serverOf(call.toolCallId))
    );
    ordered.push(
      ...inCallOrder(approve, deny, covered, (call) =>
        denied.has(call)
          ? "deny"
          : ran.has(call) || approved.get(approve)?.ids.has(call)
            ? "approve"
            : undefined
      )
    );
  }
  const kept = ordered.filter((rule) => (rule.times ?? 1) > 0);
  return kept.slice(0, MAX_TOOL_APPROVALS).map((rule) => ({
    ...rule,
    times: Math.min(rule.times ?? 1, MAX_TOOL_APPROVAL_TIMES),
  }));
}

/**
 * A tool's approve and deny rules as runs in the order of its calls, so a
 * replay decides each call as the person did: approve, deny, approve when a
 * denied call came between two that ran. When a receipt names no call the
 * runs can't account for every decision; the two rules then go in the order
 * of the first call either covers.
 */
function inCallOrder(
  approve: ToolApproval,
  deny: ToolApproval,
  calls: readonly ToolCall[],
  decisionOf: (toolCallId: string) => ToolApproval["action"] | undefined
): ToolApproval[] {
  const runs: ToolApproval[] = [];
  for (const call of calls) {
    const action = decisionOf(call.toolCallId);
    if (!action) continue;
    const last = runs.at(-1);
    if (last?.action === action) last.times = (last.times ?? 0) + 1;
    else
      runs.push({
        ...(approve.server && { server: approve.server }),
        tool: approve.tool,
        action,
        times: 1,
      });
  }
  const total = (action: ToolApproval["action"]) =>
    runs
      .filter((run) => run.action === action)
      .reduce((sum, run) => sum + (run.times ?? 0), 0);
  if (total("approve") === approve.times && total("deny") === deny.times) {
    return runs;
  }
  return runs[0]?.action === "deny" ? [deny, approve] : [approve, deny];
}

/** An unrecorded server on either side doesn't tell two calls apart. */
function sameServer(a: string | undefined, b: string | undefined): boolean {
  return a === undefined || b === undefined || a === b;
}
