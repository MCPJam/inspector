import { z } from "zod";
import {
  compileSessionCase,
  type CompiledSessionCase,
  type SessionCaseInteraction,
  type SessionCaseMessage,
} from "../contract/session-case.js";
import { resolveProjectOrThrow } from "./operation-support.js";
import type { PlatformOperation, PlatformOperationContext } from "./operations.js";
import { derivePermalinks } from "./permalinks.js";
import type { PlatformChatSessionTrace } from "./types.js";

const MAX_MESSAGE_PAGES = 20;
const TITLE_CHARS = 80;
/** The most turns one trace read returns; it reads the latest ones. */
const MAX_TRACE_TURNS = 20;

const proposeEvalCaseInput = z.object({
  session: z.string().trim().min(1).describe("The chat or goal-run session ID to turn into a case."),
  project: z.string().trim().min(1).optional().describe("Project name or ID. Defaults to the session's project."),
  promptIndex: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Compile only the turn this prompt opened (0-based over the session's user messages). Omit for the whole session."),
  title: z.string().trim().min(1).max(200).optional().describe("The case title. Defaults to the first prompt."),
});
export type ProposeEvalCaseInput = z.infer<typeof proposeEvalCaseInput>;

export type ProposedEvalCase = CompiledSessionCase & {
  sessionId: string;
  projectId: string | null;
};

/**
 * Reads a session and proposes the eval case it becomes: the person's side as
 * the script and what happened as checks. Read-only; save the case with
 * `create_eval_case` (or `update_eval_case`), passing the proposal's fields.
 */
export const proposeEvalCaseOperation: PlatformOperation<ProposeEvalCaseInput, ProposedEvalCase> = {
  name: "propose_eval_case",
  title: "Propose an eval case from a session",
  description:
    "Turn a Playground chat or goal-run session into a proposed eval case: its prompts, the replies and approvals the person gave (each approval rule capped at the calls to its tool the recording let run), app clicks and typing, the tool calls each prompt made, and proposed checks the recording satisfies. Returns { case, proposals, notes }. Read-only: save with create_eval_case.",
  readOnly: true,
  permalink: derivePermalinks((result) =>
    result.projectId ? [{ type: "chat_session", id: result.sessionId, projectId: result.projectId }] : []
  ),
  inputSchema: proposeEvalCaseInput,
  async execute(input, context) {
    const projectId = input.project
      ? (await resolveProjectOrThrow(context, input.project)).project.id
      : undefined;
    const messages = await readMessages(context, input.session, projectId);
    const trace = await readTrace(context, input.session, projectId);
    const sessionProjectId = trace.projectId ?? projectId ?? null;
    const serverNames = sessionProjectId ? await readServerNames(context, sessionProjectId) : new Map<string, string>();
    const { toolCallServers, servers } = spanServers(trace, serverNames);
    const compiled = compileSessionCase({
      title: input.title ?? "Recorded session",
      messages,
      receipts: trace.clientActions ?? [],
      interactions: interactionsFrom(trace),
      toolCallServers,
      ...(servers.size === 1 && { soleServer: [...servers][0] }),
      ...(input.promptIndex !== undefined && { promptIndex: input.promptIndex }),
    });
    if (!input.title) {
      const firstPrompt = compiled.case.steps.find((step) => step.kind === "prompt");
      const title = firstPrompt?.kind === "prompt" ? titleFrom(firstPrompt.prompt) : undefined;
      if (title) compiled.case.title = title;
    }
    // Receipts and the app recording cover the whole session; spans, which
    // name each call's server, come from the latest turns only.
    if (trace.turnCount > trace.turns.length) {
      compiled.notes.push(
        `Servers were read from the last ${trace.turns.length} of ${trace.turnCount} turns. Name the server of any earlier call before running the case frozen.`
      );
    }
    return { sessionId: trace.sessionId, projectId: sessionProjectId, ...compiled };
  },
};

async function readMessages(
  context: PlatformOperationContext,
  sessionId: string,
  projectId: string | undefined
): Promise<SessionCaseMessage[]> {
  const messages: SessionCaseMessage[] = [];
  let afterMessageIndex: number | undefined;
  for (let page = 0; page < MAX_MESSAGE_PAGES; page++) {
    const detail = await context.client.getChatSession(
      { sessionId, projectId, ...(afterMessageIndex !== undefined && { afterMessageIndex }) },
      { signal: context.signal }
    );
    messages.push(...detail.messages.map(({ role, content }) => ({ role, content })));
    if (detail.nextMessageIndex === undefined) break;
    afterMessageIndex = detail.nextMessageIndex - 1;
  }
  return messages;
}

/** The latest turns' spans, with the session's receipts and app recording. */
function readTrace(
  context: PlatformOperationContext,
  sessionId: string,
  projectId: string | undefined
): Promise<PlatformChatSessionTrace> {
  return context.client.getChatSessionTrace(
    { sessionId, projectId, limit: MAX_TRACE_TURNS, includeSpans: true, includeAppRecording: true },
    { signal: context.signal }
  );
}

async function readServerNames(context: PlatformOperationContext, projectId: string) {
  const page = await context.client.listProjectServers({ projectId }, { signal: context.signal });
  return new Map(page.items.map((server) => [server.id, server.name]));
}

/** The server each tool call went to, by name, and the set of servers the session used. */
function spanServers(trace: PlatformChatSessionTrace, names: ReadonlyMap<string, string>) {
  const toolCallServers: Record<string, string> = {};
  const servers = new Set<string>();
  for (const turn of trace.turns) {
    for (const span of turn.spans ?? []) {
      const { toolCallId, serverId } = (span ?? {}) as { toolCallId?: unknown; serverId?: unknown };
      if (typeof toolCallId !== "string" || typeof serverId !== "string") continue;
      const name = names.get(serverId) ?? serverId;
      toolCallServers[toolCallId] = name;
      servers.add(name);
    }
  }
  return { toolCallServers, servers };
}

function interactionsFrom(trace: PlatformChatSessionTrace): SessionCaseInteraction[] {
  const recording = trace.appRecording;
  if (!recording) return [];
  const appTool = new Map(recording.apps.map((app) => [app.toolCallId, app.toolName]));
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
