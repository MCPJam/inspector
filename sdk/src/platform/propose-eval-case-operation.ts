import { z } from "zod";
import {
  compileSessionCase,
  type CompiledSessionCase,
  type SessionCaseInteraction,
  type SessionCaseIssueCode,
  type SessionCaseMessage,
} from "../contract/session-case.js";
import { resolveProjectOrThrow } from "./operation-support.js";
import type {
  PlatformOperation,
  PlatformOperationContext,
} from "./operations.js";
import { derivePermalinks } from "./permalinks.js";
import type { PlatformChatMessage, PlatformChatSessionTrace } from "./types.js";

const MAX_MESSAGE_PAGES = 20;
const TITLE_CHARS = 80;
/** The most turns one trace read returns; it reads the latest ones. */
const MAX_TRACE_TURNS = 20;

const proposeEvalCaseInput = z.object({
  session: z
    .string()
    .trim()
    .min(1)
    .describe("The chat or goal-run session ID to turn into a case."),
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Project name or ID. Defaults to the session's project."),
  promptIndex: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "Compile only the turn this prompt opened (0-based over the session's user messages). Omit for the whole session."
    ),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("The case title. Defaults to the first prompt."),
});
export type ProposeEvalCaseInput = z.infer<typeof proposeEvalCaseInput>;

export type ProposedEvalCase = Omit<CompiledSessionCase, "issues"> & {
  sessionId: string;
  projectId: string | null;
};

/** A session read for compiling: its transcript, trace and the server of each call. */
export interface SessionCaseRead {
  sessionId: string;
  projectId: string | null;
  /** The goal run behind a swarm session; null for any other session. */
  goalRunId: string | null;
  messages: SessionCaseMessage[];
  /** True when the page limit stopped the read before the transcript's end. */
  unread: boolean;
  total: number | null;
  /** Messages the read cut where a replay needs them whole: a prompt or a tool call's arguments. */
  cutMessages: number;
  trace: PlatformChatSessionTrace;
  toolCallServers: Record<string, string>;
  unnamedCalls: number;
}

/**
 * Reads a session and proposes the eval case it becomes: the person's side as
 * the script and what happened as checks. Read-only; save the case with
 * `create_eval_case` to record the source on the first revision.
 */
export const proposeEvalCaseOperation: PlatformOperation<
  ProposeEvalCaseInput,
  ProposedEvalCase
> = {
  name: "propose_eval_case",
  title: "Propose an eval case from a session",
  description:
    "Propose an eval case from a Playground chat or goal-run session. Includes prompts, replies, approvals capped at the recorded calls, app clicks and typing, tool calls and suggested checks. " +
    "Read-only. Returns { sessionId, projectId, case, proposals, notes }. " +
    "After review, pass the case fields and suite to create_eval_case. On create only, set source.chatSessionId to the returned sessionId. " +
    "For one prompt, copy promptIndex to source.promptIndex (including 0). Omit source.promptIndex for the whole session. " +
    "Set source.contentTransferAcknowledged to true only with explicit consent to transfer the session content.",
  readOnly: true,
  permalink: derivePermalinks((result) =>
    result.projectId
      ? [
          {
            type: "chat_session",
            id: result.sessionId,
            projectId: result.projectId,
          },
        ]
      : []
  ),
  inputSchema: proposeEvalCaseInput,
  async execute(input, context) {
    const projectId = input.project
      ? (await resolveProjectOrThrow(context, input.project)).project.id
      : undefined;
    const read = await readSessionForCase(context, input.session, projectId);
    const { issues: _issues, ...compiled } = compileSessionRead(read, input);
    return {
      sessionId: read.sessionId,
      projectId: read.projectId,
      ...compiled,
    };
  },
};

/**
 * Reads what a session's case compiles from. `serverNames` reads a project's
 * server names; pass a cached one when reading several sessions.
 */
export async function readSessionForCase(
  context: PlatformOperationContext,
  sessionId: string,
  projectId: string | undefined,
  serverNames: (projectId: string) => Promise<ReadonlyMap<string, string>> = (
    id
  ) => readServerNames(context, id)
): Promise<SessionCaseRead> {
  const transcript = await readMessages(context, sessionId, projectId);
  const trace = await readTrace(context, sessionId, projectId);
  const sessionProjectId = trace.projectId ?? projectId ?? null;
  const names = sessionProjectId
    ? await serverNames(sessionProjectId)
    : new Map<string, string>();
  return {
    ...transcript,
    sessionId: trace.sessionId,
    projectId: sessionProjectId,
    trace,
    ...callServers(trace, transcript.messages, names),
  };
}

/**
 * Compiles a read session. The read's own limits are notes and issues too:
 * `spans_partial` and `transcript_unread`.
 */
export function compileSessionRead(
  read: SessionCaseRead,
  options: { title?: string; promptIndex?: number }
): CompiledSessionCase {
  const { trace, messages } = read;
  const compiled = compileSessionCase({
    title: options.title ?? "Recorded session",
    messages,
    receipts: trace.clientActions ?? [],
    interactions: interactionsFrom(trace),
    // No sole server: the reads don't say which servers the session could
    // reach, and the servers its named calls used don't prove a call that
    // names none went to one of them.
    toolCallServers: read.toolCallServers,
    ...(options.promptIndex !== undefined && {
      promptIndex: options.promptIndex,
    }),
  });
  if (!options.title) {
    const firstPrompt = compiled.case.steps.find(
      (step) => step.kind === "prompt"
    );
    const title =
      firstPrompt?.kind === "prompt"
        ? titleFrom(firstPrompt.prompt)
        : undefined;
    if (title) compiled.case.title = title;
  }
  const note = (code: SessionCaseIssueCode, message: string) => {
    compiled.notes.push(message);
    compiled.issues.push({ code, message });
  };
  // Receipts, the app recording and the transcript cover the whole session;
  // spans come from the latest turns only, so a call none of the others
  // names may be in a turn that wasn't read.
  if (trace.turnCount > trace.turns.length && read.unnamedCalls > 0) {
    note(
      "spans_partial",
      `Servers were read from the last ${trace.turns.length} of ${trace.turnCount} turns. Name the server of any earlier call before running the case frozen.`
    );
  }
  if (read.unread) {
    const of = read.total === null ? "" : ` of ${read.total}`;
    note(
      "transcript_unread",
      `Only the first ${messages.length}${of} messages were read, so later prompts are left out of this case.`
    );
  }
  return compiled;
}

async function readMessages(
  context: PlatformOperationContext,
  sessionId: string,
  projectId: string | undefined
): Promise<
  Pick<
    SessionCaseRead,
    "goalRunId" | "messages" | "unread" | "total" | "cutMessages"
  >
> {
  const messages: SessionCaseMessage[] = [];
  let afterMessageIndex: number | undefined;
  let total: number | null = null;
  let goalRunId: string | null = null;
  let cutMessages = 0;
  for (let page = 0; page < MAX_MESSAGE_PAGES; page++) {
    const detail = await context.client.getChatSession(
      {
        sessionId,
        projectId,
        ...(afterMessageIndex !== undefined && { afterMessageIndex }),
      },
      { signal: context.signal }
    );
    messages.push(
      ...detail.messages.map(({ role, content }) => ({ role, content }))
    );
    cutMessages += detail.messages.filter(cutForReplay).length;
    total = detail.messageCount;
    goalRunId = detail.goalRunId ?? goalRunId;
    if (detail.nextMessageIndex === undefined) {
      return { messages, unread: false, total, goalRunId, cutMessages };
    }
    // The route's window starts AT this index: it is the first unread message.
    afterMessageIndex = detail.nextMessageIndex;
  }
  return { messages, unread: true, total, goalRunId, cutMessages };
}

/**
 * Whether the read cut a prompt, or a tool call's arguments, that a replay
 * needs whole. A cut with no path named is assumed to. A reply stored as a
 * plain string holds no tool call, so its cut counts no more than the same
 * text cut in a text part.
 */
function cutForReplay(message: PlatformChatMessage): boolean {
  if (!message.truncated) return false;
  if (message.role === "user" || !message.truncatedFields?.length) return true;
  if (typeof message.content === "string") return false;
  const parts = Array.isArray(message.content) ? message.content : [];
  return message.truncatedFields.some(({ path }) => {
    const index = /^(?:content)?\[(\d+)\]/.exec(path)?.[1];
    const part =
      index === undefined
        ? undefined
        : (parts[Number(index)] as { type?: unknown } | undefined);
    return index === undefined || part?.type === "tool-call";
  });
}

/** The latest turns' spans, with the session's receipts and app recording. */
function readTrace(
  context: PlatformOperationContext,
  sessionId: string,
  projectId: string | undefined
): Promise<PlatformChatSessionTrace> {
  return context.client.getChatSessionTrace(
    {
      sessionId,
      projectId,
      limit: MAX_TRACE_TURNS,
      includeSpans: true,
      includeAppRecording: true,
    },
    { signal: context.signal }
  );
}

async function readServerNames(
  context: PlatformOperationContext,
  projectId: string
) {
  const page = await context.client.listProjectServers(
    { projectId },
    { signal: context.signal }
  );
  return new Map(page.items.map((server) => [server.id, server.name]));
}

/**
 * The server each tool call went to, by name, and how many of the
 * transcript's calls nothing names. A span names a call's server, but a call
 * that ran once the person approved it has none, so the transcript's own
 * record of the call, the app it opened and the person's receipt for it name
 * the server too. Earlier sources win.
 */
function callServers(
  trace: PlatformChatSessionTrace,
  messages: readonly SessionCaseMessage[],
  names: ReadonlyMap<string, string>
) {
  const byCall = new Map<string, string>();
  const name = (toolCallId: unknown, server: string | undefined) => {
    if (typeof toolCallId === "string" && server && !byCall.has(toolCallId))
      byCall.set(toolCallId, server);
  };
  // Spans, the transcript and the app recording name a server by its id.
  const byId = (serverId: unknown) =>
    typeof serverId === "string" && serverId
      ? (names.get(serverId) ?? serverId)
      : undefined;
  for (const turn of trace.turns) {
    for (const span of turn.spans ?? []) {
      const { toolCallId, serverId } = (span ?? {}) as {
        toolCallId?: unknown;
        serverId?: unknown;
      };
      name(toolCallId, byId(serverId));
    }
  }
  const calls = new Set<string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const { type, toolCallId, serverId, providerOptions } = (part ?? {}) as {
        type?: unknown;
        toolCallId?: unknown;
        serverId?: unknown;
        providerOptions?: { mcpjam?: { serverId?: unknown } };
      };
      if (type !== "tool-call" && type !== "tool-result") continue;
      if (type === "tool-call" && typeof toolCallId === "string")
        calls.add(toolCallId);
      // The engine writes the call's server on its provider options; older
      // transcripts carry it on the part itself.
      name(
        toolCallId,
        byId(serverId) ?? byId(providerOptions?.mcpjam?.serverId)
      );
    }
  }
  for (const app of trace.appRecording?.apps ?? [])
    name(app.toolCallId, byId(app.serverId));
  // A receipt already names its server as a suite does.
  for (const receipt of trace.clientActions ?? [])
    name(receipt.invocationId, receipt.serverName);
  return {
    toolCallServers: Object.fromEntries(byCall),
    unnamedCalls: [...calls].filter((id) => !byCall.has(id)).length,
  };
}

function interactionsFrom(
  trace: PlatformChatSessionTrace
): SessionCaseInteraction[] {
  const recording = trace.appRecording;
  if (!recording) return [];
  const appTool = new Map(
    recording.apps.map((app) => [app.toolCallId, app.toolName])
  );
  return recording.actions.map((action) => ({
    ...action,
    toolName: appTool.get(action.toolCallId),
  }));
}

/**
 * The first line of the first typed prompt. A line too long for a title ends
 * at its first sentence when that fits, else at the last whole word that
 * fits, marked with an ellipsis as Save as test case marks a cut prompt.
 */
function titleFrom(prompt: string): string | undefined {
  const line = prompt.trim().split("\n")[0]?.trim();
  if (!line || line.length <= TITLE_CHARS) return line || undefined;
  const sentence = /^.*?[.!?](?=\s)/.exec(line)?.[0];
  if (sentence && sentence.length <= TITLE_CHARS) return sentence;
  // One character is left for the ellipsis.
  const room = line.slice(0, TITLE_CHARS - 1);
  const words = /\s/.test(line.charAt(room.length))
    ? room
    : room.replace(/\s+\S*$/, "");
  return `${words.replace(/[\s.,;:!?([{/\-–—]+$/, "") || room}…`;
}
