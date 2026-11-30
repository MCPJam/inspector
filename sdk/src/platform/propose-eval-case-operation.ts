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
const MAX_TRACE_PAGES = 50;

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
    "Turn a Playground chat or goal-run session into a proposed eval case: its prompts, the replies and approvals the person gave (approvals capped at how many were made), app clicks and typing, the tool calls each prompt made, and proposed checks the recording satisfies. Returns { case, proposals, notes }. Read-only: save with create_eval_case.",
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
    const firstPrompt = messages.find((message) => message.role === "user" && typeof message.content === "string");
    const compiled = compileSessionCase({
      title: input.title ?? titleFrom(firstPrompt?.content) ?? "Recorded session",
      messages,
      receipts: trace.clientActions ?? [],
      interactions: interactionsFrom(trace),
      toolCallServers,
      ...(servers.size === 1 && { soleServer: [...servers][0] }),
      ...(input.promptIndex !== undefined && { promptIndex: input.promptIndex }),
    });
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

/** Every turn's spans, plus the session's receipts and app recording. */
async function readTrace(
  context: PlatformOperationContext,
  sessionId: string,
  projectId: string | undefined
): Promise<PlatformChatSessionTrace> {
  let trace: PlatformChatSessionTrace | undefined;
  let afterPromptIndex = -1;
  for (let page = 0; page < MAX_TRACE_PAGES; page++) {
    const next = await context.client.getChatSessionTrace(
      { sessionId, projectId, afterPromptIndex, includeSpans: true, includeAppRecording: true },
      { signal: context.signal }
    );
    trace = trace ? { ...trace, turns: [...trace.turns, ...next.turns] } : next;
    const last = next.turns.at(-1);
    if (!last || next.latestPromptIndex === undefined || last.promptIndex >= next.latestPromptIndex) break;
    afterPromptIndex = last.promptIndex;
  }
  if (!trace) throw new Error("The session trace could not be read.");
  return trace;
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

function titleFrom(content: unknown): string | undefined {
  if (typeof content !== "string") return undefined;
  const line = content.trim().split("\n")[0]?.trim();
  return line ? line.slice(0, 80) : undefined;
}
