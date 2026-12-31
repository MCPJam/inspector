import { vi } from "vitest";
import { PlatformApiClient } from "../../src/platform/client.js";
import {
  proposeEvalCasesOperation,
  type ProposeEvalCasesInput,
} from "../../src/platform/propose-eval-cases-operation.js";

/** A fake platform API for propose_eval_cases: one goal run, its sessions and their reads. */
export const PROJECT = "project-1";
export const RUN = "run-1";
export const GOAL_TEXT = "Find the note named Q3";
export const JUDGE_NOTE = "The answer names the note's owner.";

/** A recorded session: a typed prompt, one named call, and an answer. */
export function transcript(
  prompt: string,
  extra: Record<string, unknown> = {}
) {
  return [
    {
      index: 0,
      role: "user",
      content: [{ type: "text", text: prompt }],
      ...extra,
    },
    {
      index: 1,
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: `${prompt}-call`,
          toolName: "search",
          input: { q: "Q3" },
        },
      ],
    },
    {
      index: 2,
      role: "assistant",
      content: [{ type: "text", text: "Found it." }],
    },
  ];
}

export interface Chat {
  messages: unknown[];
  turnCount?: number;
  goalRunId?: string | null;
}

export function chat(prompt: string, overrides: Partial<Chat> = {}): Chat {
  return { messages: transcript(prompt), goalRunId: RUN, ...overrides };
}

/** A goal-run session row. */
export function row(id: string, fields: Record<string, unknown> = {}) {
  return {
    id,
    chatSessionId: `rt_${id}`,
    projectId: PROJECT,
    hostId: "host-claude",
    status: "active",
    outcome: "succeeded",
    verdict: { verdict: "passed", lifecycle: "ran" },
    readiness: null,
    goalScore: null,
    messageCount: 3,
    startedAt: 100,
    lastActivityAt: 200,
    ...fields,
  };
}

export interface Fixture {
  run?: Record<string, unknown>;
  goalText?: string;
  rows?: unknown[];
  chats?: Record<string, Chat>;
  /** A swarm run of these goal runs; each is the one goal run with its own id and goal. */
  swarm?: {
    settled: boolean;
    runs: Array<{ runId: string; goalId: string; createdAt: number }>;
  };
  /** Throttle a chat read: a 429 with this Retry-After for the first N reads. */
  throttle?: { sessionId: string; retryAfter: string; times: number };
}

export function setup(fixture: Fixture = {}) {
  const chats: Record<string, Chat> = fixture.chats ?? {
    s1: chat("Find Q3 with many calls"),
    s2: chat("Find Q3"),
  };
  const run = {
    id: RUN,
    projectId: PROJECT,
    goalId: "goal-1",
    swarmRunId: "swarm-run-1",
    status: "completed",
    canceled: false,
    stale: false,
    summary: { total: 2, succeeded: 2, failed: 0, rateLimited: 0 },
    targets: [{ hostId: "host-claude", hostName: "Claude" }],
    createdAt: 10,
    frozenGoal: {
      goal: GOAL_TEXT,
      judgeNote: JUDGE_NOTE,
      sources: [{ url: "https://docs.example.com/notes" }],
    },
    ...fixture.run,
  };
  const rows = fixture.rows ?? [
    row("s1", { toolCallCount: 9 }),
    row("s2", { toolCallCount: 1 }),
  ];
  let throttled = 0;
  const requests: Array<{ method: string; path: string; body?: any }> = [];
  const fetch = vi.fn(async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    const path = url.pathname.replace("/api/v1", "");
    const method = init?.method ?? "GET";
    requests.push({
      method,
      path,
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    if (path === "/projects")
      return Response.json({
        items: [{ id: PROJECT, name: "Notes", organizationId: "org-1" }],
      });
    if (path === `/projects/${PROJECT}/servers`) {
      return Response.json({
        items: [
          {
            id: "srv_1",
            projectId: PROJECT,
            name: "notes",
            enabled: true,
            transportType: "http",
            url: "https://notes.example.com/mcp",
            useOAuth: false,
            hasClientSecret: false,
            createdAt: null,
            updatedAt: null,
          },
        ],
      });
    }
    if (path === `/projects/${PROJECT}/swarm-runs/swarm-run-1` && fixture.swarm)
      return Response.json({ swarmRunId: "swarm-run-1", ...fixture.swarm });
    const runs = fixture.swarm?.runs ?? [{ runId: RUN, goalId: "goal-1" }];
    const goalRun = /^\/projects\/[^/]+\/goal-runs\/([^/]+)(\/sessions)?$/.exec(
      path
    );
    const listed = runs.find((entry) => entry.runId === goalRun?.[1]);
    if (goalRun && listed)
      return Response.json(
        goalRun[2]
          ? { items: rows }
          : { ...run, id: listed.runId, goalId: listed.goalId }
      );
    if (path === `/projects/${PROJECT}/goals`) {
      return Response.json({
        items: [
          {
            id: "goal-1",
            name: "Q3 lookup",
            goal: fixture.goalText ?? GOAL_TEXT,
            judgeNote: JUDGE_NOTE,
          },
        ],
      });
    }
    if (path === `/projects/${PROJECT}/eval-suites` && method === "POST") {
      return Response.json(
        {
          suiteId: "suite-new",
          name: "s",
          servers: [],
          caseUpsert: { committed: [], failed: [] },
        },
        { status: 201 }
      );
    }
    if (path === `/projects/${PROJECT}/eval-suites`)
      return Response.json({
        items: [{ id: "suite-1", name: "Saved", projectId: PROJECT }],
      });
    if (path.endsWith("/cases/batch"))
      return Response.json({ created: [], failed: [] }, { status: 201 });
    const match = /^\/chat-sessions\/([^/]+)(\/trace)?$/.exec(path);
    const id = match?.[1] ?? "";
    const stored = chats[id];
    if (!match || !stored)
      return Response.json(
        { code: "NOT_FOUND", message: "Session not found." },
        { status: 404 }
      );
    if (
      fixture.throttle?.sessionId === id &&
      throttled < fixture.throttle.times
    ) {
      throttled++;
      return Response.json(
        { code: "RATE_LIMITED", message: "Too many requests." },
        { status: 429, headers: { "retry-after": fixture.throttle.retryAfter } }
      );
    }
    if (match[2]) {
      const turnCount = stored.turnCount ?? 1;
      return Response.json({
        sessionId: id,
        projectId: PROJECT,
        origin: "swarm",
        traceVersion: 1,
        turnCount,
        latestPromptIndex: 0,
        clientActions: [],
        turns: turnCount
          ? [
              {
                turnId: "t0",
                promptIndex: 0,
                startedAt: 0,
                endedAt: 1,
                spanCount: 1,
                spans: [
                  {
                    id: "sp",
                    name: "search",
                    category: "tool",
                    toolCallId: (stored.messages[1] as any)?.content?.[0]
                      ?.toolCallId,
                    serverId: "srv_1",
                    startMs: 0,
                    endMs: 1,
                  },
                ],
              },
            ]
          : [],
      });
    }
    return Response.json({
      sessionId: id,
      projectId: PROJECT,
      origin: "swarm",
      goalRunId: stored.goalRunId ?? null,
      goalId: stored.goalRunId ? "goal-1" : null,
      modelId: null,
      version: 1,
      startedAt: 0,
      lastActivityAt: 1,
      toolMode: null,
      environmentId: null,
      messageCount: stored.messages.length,
      messages: stored.messages,
    });
  });
  const client = new PlatformApiClient({
    baseUrl: "https://fixture.example/api/v1",
    getAuth: () => "test",
    fetch,
  });
  const propose = (input: ProposeEvalCasesInput) =>
    proposeEvalCasesOperation.execute(input, { client });
  return { client, requests, propose };
}
