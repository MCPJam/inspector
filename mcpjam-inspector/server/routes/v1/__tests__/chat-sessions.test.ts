import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  withSkillsExtensionCapability,
  clientDeclaresSkillsExtension,
  mergeClientCapabilities,
  getDefaultClientCapabilities,
} from "@mcpjam/sdk";
import { Hono } from "hono";
import { isGuestAllowedV1Request } from "../guest-allowed-paths.js";

/**
 * The agent Playground surface (`chat-sessions.ts` + `chat-session-turn.ts`).
 *
 * These pin the properties that would fail QUIETLY — where the wrong answer
 * still looks like a valid response, so nothing downstream notices:
 *
 *   1. UNAVAILABLE IS NOT EMPTY. A transcript or span blob we could not read
 *      must report a flag, never a zero count or an empty array. An agent
 *      reading `spans: []` concludes the turn made no calls and debugs the
 *      wrong thing.
 *   2. INCREMENTAL BY DEFAULT. The trace read returns the LATEST turn, not the
 *      whole session. A regression to "everything" is invisible in a test
 *      fixture with one turn and expensive in production.
 *   3. NO DOUBLE SPEND. The lease is claimed BEFORE any model work: a replayed
 *      idempotencyKey must return without running a turn, and a concurrent
 *      turn must be refused rather than interleaved.
 *   4. CONFIG IS FIRST-TURN-ONLY. A continuation that resends config is
 *      refused. Without this a caller silently flips an approved `read_only`
 *      session to `auto` on turn two.
 *   5. NO GUESSED MODELS. A bare model id resolves to Ollama through the
 *      shared classifier, which on this surface would spend on the wrong rail
 *      and answer with the wrong model.
 *   6. CROSS-PROJECT SCOPING. `getSession` authorizes at the WORKSPACE level,
 *      which is wider than this surface, so a session in another project must
 *      be a 404 — the same answer as absence, never a 403.
 */

const { queryMock, mutationMock, fetchMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  mutationMock: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return queryMock(...args);
    }
    mutation(...args: unknown[]) {
      return mutationMock(...args);
    }
  },
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
}));

import chatSessions from "../chat-sessions.js";
import {
  createSecretScrubber,
  type SecretScrubber,
} from "../../../utils/secrets/secret-scrubber.js";
import { v1OnError } from "../envelope.js";
import { __testing } from "../chat-session-turn.js";
import {
  joinToolCalls,
  MAX_MESSAGE_PAGE_CHARS,
  MAX_MESSAGE_PAYLOAD_CHARS,
  MAX_TOOL_PAYLOAD_CHARS,
  projectMessages,
} from "../chat-session-payloads.js";
import { boundJson } from "../payload-bounds.js";

const PROJECT = "proj_a";
const OTHER_PROJECT = "proj_b";
const SESSION = "cs_1";

function makeApp() {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", chatSessions);
  return app;
}

function call(method: string, path: string, body?: unknown) {
  return makeApp().request(path, {
    method,
    ...(body !== undefined
      ? {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }
      : {}),
  });
}

const sessionRow = (overrides: Record<string, unknown> = {}) => ({
  _id: SESSION,
  chatSessionId: "runtime-uuid",
  projectId: PROJECT,
  origin: "api",
  modelId: "anthropic/claude-sonnet-5",
  version: 3,
  startedAt: 1_000,
  lastActivityAt: 2_000,
  messagesBlobUrl: "https://blob.test/messages",
  resumeConfig: {
    modelId: "anthropic/claude-sonnet-5",
    toolMode: "read_only",
    environmentId: "env_1",
  },
  ...overrides,
});

const traceRow = (
  promptIndex: number,
  overrides: Record<string, unknown> = {},
) => ({
  turnId: `turn_${promptIndex}`,
  promptIndex,
  startedAt: 1_000 + promptIndex,
  endedAt: 2_000 + promptIndex,
  finishReason: "stop",
  modelId: "anthropic/claude-sonnet-5",
  usage: { inputTokens: 10, outputTokens: 5 },
  spanCount: 2,
  spansBlobUrl: `https://blob.test/spans/${promptIndex}`,
  ...overrides,
});

/** Serve blob URLs from a map; anything unmapped answers 500. */
function serveBlobs(map: Record<string, unknown>) {
  fetchMock.mockImplementation(async (input: unknown) => {
    const url = String(input);
    if (url in map) {
      const value = map[url];
      if (value === "ERROR") {
        return new Response("nope", { status: 500 });
      }
      return new Response(JSON.stringify(value), { status: 200 });
    }
    return new Response("missing", { status: 404 });
  });
}

beforeEach(() => {
  queryMock.mockReset();
  mutationMock.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  process.env.CONVEX_URL = "https://convex.test";
  process.env.CONVEX_HTTP_URL = "https://convex-http.test";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── Detail read ─────────────────────────────────────────────────────────────

describe("GET /v1/chat-sessions/:id", () => {
  it.each([null, { browserSessionId: "logical", state: "active", internalSecret: "hidden", closedAt: 123 }])("projects only public browser fields: %j", async (browser) => {
    queryMock.mockResolvedValue(sessionRow({ browser }));
    serveBlobs({ "https://blob.test/messages": [] });
    const response = await call("GET", `/api/v1/chat-sessions/${SESSION}`);
    expect((await response.json()).browser).toEqual(browser ? { browserSessionId: "logical", state: "active" } : null);
  });
  it("answers 404 — not 403 — for a session in another project", async () => {
    queryMock.mockResolvedValue(sessionRow({ projectId: OTHER_PROJECT }));
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}?projectId=${PROJECT}`,
    );
    expect(response.status).toBe(404);
    // A 403 here would confirm the session exists, turning the read into an
    // existence oracle for projects the caller cannot see.
    expect((await response.json()).code).toBe("NOT_FOUND");
  });

  it("names the goal run and goal behind a swarm session, and null for any other", async () => {
    queryMock.mockResolvedValue(
      sessionRow({ journeyRunId: "run_1", journeyRefId: "goal_1" }),
    );
    serveBlobs({ "https://blob.test/messages": [] });
    const swarm = await (
      await call("GET", `/api/v1/chat-sessions/${SESSION}`)
    ).json();
    expect(swarm).toMatchObject({ goalRunId: "run_1", goalId: "goal_1" });

    queryMock.mockResolvedValue(sessionRow());
    const playground = await (
      await call("GET", `/api/v1/chat-sessions/${SESSION}`)
    ).json();
    expect(playground).toMatchObject({ goalRunId: null, goalId: null });
  });

  it("reads the goal from the run for a swarm session stored without it", async () => {
    queryMock.mockImplementation(async (name: string, args: { runId?: string }) => {
      if (name === "chatSessions:getSession") {
        return sessionRow({ journeyRunId: "run_1" });
      }
      if (name === "journeyRuns:getJourneyRun" && args.runId === "run_1") {
        return { _id: "run_1", journeyRefId: "goal_1" };
      }
      return null;
    });
    serveBlobs({ "https://blob.test/messages": [] });
    const body = await (
      await call("GET", `/api/v1/chat-sessions/${SESSION}`)
    ).json();
    expect(body).toMatchObject({ goalRunId: "run_1", goalId: "goal_1" });
  });

  it("returns the session with goalId null when its run can't be read", async () => {
    // A workspace member outside the project can read the session, but the
    // run read checks project membership and production redacts the refusal.
    queryMock.mockImplementation(async (name: string) => {
      if (name === "chatSessions:getSession") {
        return sessionRow({ journeyRunId: "run_1" });
      }
      if (name === "journeyRuns:getJourneyRun") throw new Error("Server Error");
      return null;
    });
    serveBlobs({ "https://blob.test/messages": [] });
    const response = await call("GET", `/api/v1/chat-sessions/${SESSION}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      goalRunId: "run_1",
      goalId: null,
      messages: [],
    });
  });

  it("reports an unreadable transcript rather than an empty conversation", async () => {
    queryMock.mockResolvedValue(sessionRow());
    serveBlobs({ "https://blob.test/messages": "ERROR" });
    const response = await call("GET", `/api/v1/chat-sessions/${SESSION}`);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.transcriptUnavailable).toBe(true);
    // `null`, never 0 — zero is a claim that nothing was said.
    expect(body.messageCount).toBeNull();
    expect(body.messages).toEqual([]);
  });

  it("indexes messages ABSOLUTELY so trace spans can join to them", async () => {
    queryMock.mockResolvedValue(sessionRow());
    serveBlobs({
      "https://blob.test/messages": [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
        { role: "user", content: "c" },
      ],
    });
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}?afterMessageIndex=1&limit=1`,
    );
    const body = await response.json();
    expect(body.messageCount).toBe(3);
    // Index 1, not index 0: renumbering per page would break the one join
    // this read exists to enable.
    expect(body.messages).toEqual([
      { index: 1, role: "assistant", content: "b" },
    ]);
    expect(body.nextMessageIndex).toBe(2);
  });

  it("rejects a non-integer window rather than silently defaulting", async () => {
    queryMock.mockResolvedValue(sessionRow());
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}?afterMessageIndex=oops`,
    );
    expect(response.status).toBe(400);
  });
});

// ── Trace read ──────────────────────────────────────────────────────────────

describe("GET /v1/chat-sessions/:id/trace", () => {
  it("includes app replay metadata on request without widget messages", async () => {
    const action = {
      toolCallId: "call-1",
      stepIndex: 0,
      promptIndex: 0,
      elapsedMs: 4,
      ts: 100,
      action: "left_click",
      actor: "persona",
      target: { role: "button", name: "Save" },
      followUps: ["A widget message"],
      ok: true,
    };
    queryMock.mockImplementation(async (name: string) => {
      if (name === "chatSessions:getSession") return sessionRow({ origin: "swarm" });
      if (name === "chatSessions:getSessionTurnTraces") return [traceRow(0)];
      return {
        widgetRenderObservations: [{
          toolCallId: "call-1", toolName: "show_form", status: "rendered",
        }],
        browserInteractionSteps: [action],
        personaAppActions: { attempted: 1, succeeded: 1, elapsedMs: 4 },
      };
    });

    const ordinary = await call("GET", `/api/v1/chat-sessions/${SESSION}/trace?includeSpans=false`);
    expect(await ordinary.json()).not.toHaveProperty("appRecording");
    expect(queryMock).not.toHaveBeenCalledWith("chatSessions:getBrowserArtifacts", expect.anything());

    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace?includeSpans=false&includeAppRecording=true`,
    );
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.appRecording).toMatchObject({
      apps: [{ toolCallId: "call-1", toolName: "show_form" }],
      actions: [{ actor: "persona", target: action.target, requiresModelFollowUp: true }],
      summary: { attempted: 1, succeeded: 1, elapsedMs: 4 },
      truncated: false,
    });
    expect(JSON.stringify(payload)).not.toContain("A widget message");
  });

  it("returns a Playground chat's person steps with their app, locator and typing", async () => {
    const step = {
      toolCallId: "call-1", toolName: "book_flight", promptIndex: 1, ts: 100, actor: "person",
      locator: { role: { role: "textbox", name: "Card" } },
    };
    queryMock.mockImplementation(async (name: string) => {
      if (name === "chatSessions:getSession") return sessionRow({ origin: "playground" });
      if (name === "chatSessions:getSessionTurnTraces") return [traceRow(0), traceRow(1)];
      return {
        widgetRenderObservations: [],
        browserInteractionSteps: [
          { ...step, stepIndex: 0, elapsedMs: 900, action: "left_click" },
          { ...step, stepIndex: 1, elapsedMs: 300, action: "type", text: "{{secret:?}}" },
        ],
      };
    });
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace?includeSpans=false&includeAppRecording=true`,
    );
    const { appRecording } = await response.json();
    expect(appRecording.actions).toEqual([
      expect.objectContaining({ actor: "person", action: "left_click", toolName: "book_flight", locator: step.locator }),
      expect.objectContaining({ actor: "person", action: "type", stepIndex: 1, locator: step.locator, text: "{{secret:?}}" }),
    ]);
    expect(appRecording.summary).toEqual({ attempted: 0, succeeded: 0, elapsedMs: 0 });
  });

  it("returns the LATEST turn by default, not the whole session", async () => {
    queryMock.mockImplementation(async (name: string) =>
      name === "chatSessions:getSession"
        ? sessionRow()
        : [traceRow(0), traceRow(1), traceRow(2)],
    );
    serveBlobs({
      "https://blob.test/spans/2": [{ kind: "llm" }, { kind: "tool" }],
    });
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace`,
    );
    const body = await response.json();
    expect(body.turns).toHaveLength(1);
    expect(body.turns[0].promptIndex).toBe(2);
    expect(body.turnCount).toBe(3);
    expect(body.latestPromptIndex).toBe(2);
    // Only the selected turn's blob is fetched — the whole point of paging.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pages older turns forward with afterPromptIndex", async () => {
    queryMock.mockImplementation(async (name: string) =>
      name === "chatSessions:getSession"
        ? sessionRow()
        : [traceRow(0), traceRow(1), traceRow(2)],
    );
    serveBlobs({
      "https://blob.test/spans/1": [{ kind: "llm" }],
      "https://blob.test/spans/2": [{ kind: "llm" }],
    });
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace?afterPromptIndex=0&limit=5`,
    );
    const body = await response.json();
    expect(
      body.turns.map((t: { promptIndex: number }) => t.promptIndex),
    ).toEqual([1, 2]);
  });

  it("returns the event that started a turn, receive time in epoch ms, and nothing else of it", async () => {
    const eventAtTurn = {
      name: "comment.created",
      eventId: "evt_1",
      timestamp: "2026-09-30T00:00:00Z",
      receivedAt: 1_700_000_000_000,
      delivery: "webhook",
      origin: "server",
      subscriptionId: "esub_1",
      triggerId: "trg_1",
    };
    queryMock.mockImplementation(async (name: string) =>
      name === "chatSessions:getSession"
        ? sessionRow()
        : [
            traceRow(0),
            traceRow(1, { eventAtTurn: { ...eventAtTurn, internalNote: "x" } }),
          ],
    );
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace?includeSpans=false&limit=2`,
    );
    const body = await response.json();
    expect(body.turns[0]).not.toHaveProperty("event");
    expect(body.turns[1].event).toEqual(eventAtTurn);
    expect(typeof body.turns[1].event.receivedAt).toBe("number");
    expect(body.turns[1]).not.toHaveProperty("eventAtTurn");
  });

  it("serves cheap summaries with includeSpans=false", async () => {
    queryMock.mockImplementation(async (name: string) =>
      name === "chatSessions:getSession" ? sessionRow() : [traceRow(0)],
    );
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace?includeSpans=false`,
    );
    const body = await response.json();
    expect(body.turns[0].spanCount).toBe(2);
    expect(body.turns[0].spans).toBeUndefined();
    // No blob fetched at all — that is what makes the summary cheap.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("flags unreadable spans instead of returning an empty span list", async () => {
    queryMock.mockImplementation(async (name: string) =>
      name === "chatSessions:getSession" ? sessionRow() : [traceRow(0)],
    );
    serveBlobs({ "https://blob.test/spans/0": "ERROR" });
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace`,
    );
    const body = await response.json();
    expect(body.turns[0].spansUnavailable).toBe(true);
    // An empty array would read as "this turn made no calls", which is the
    // opposite conclusion.
    expect(body.turns[0].spans).toBeUndefined();
  });

  it("flags a span blob shorter than its recorded count", async () => {
    queryMock.mockImplementation(async (name: string) =>
      name === "chatSessions:getSession" ? sessionRow() : [traceRow(0)],
    );
    serveBlobs({ "https://blob.test/spans/0": [{ kind: "llm" }] });
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace`,
    );
    const body = await response.json();
    expect(body.turns[0].spansTruncated).toBe(true);
  });

  it("refuses two selectors at once rather than picking one", async () => {
    queryMock.mockResolvedValue(sessionRow());
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace?turnId=turn_0&afterPromptIndex=0`,
    );
    expect(response.status).toBe(400);
  });

  it("404s an unknown turnId", async () => {
    queryMock.mockImplementation(async (name: string) =>
      name === "chatSessions:getSession" ? sessionRow() : [traceRow(0)],
    );
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}/trace?turnId=nope`,
    );
    expect(response.status).toBe(404);
  });
});

// ── Turn route: everything that must happen BEFORE a model call ─────────────

describe("POST /v1/chat-sessions/messages", () => {
  const turn = (body: Record<string, unknown>) =>
    call("POST", "/api/v1/chat-sessions/messages", body);

  it("refuses config on a continuation, naming the offending fields", async () => {
    queryMock.mockResolvedValue(sessionRow());
    const response = await turn({
      sessionId: SESSION,
      idempotencyKey: "k1",
      message: "hi",
      toolMode: "auto",
    });
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.details.reason).toBe("CONFIG_ON_CONTINUATION");
    // Naming the field is the point: "you may not send config" alone leaves
    // the caller to bisect their own payload.
    expect(body.details.fields).toEqual(["toolMode"]);
    // Nothing was claimed, so nothing needs releasing.
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("refuses a restated reasoningEffort on a continuation: it is pinned on the first turn", async () => {
    queryMock.mockResolvedValue(sessionRow());
    const response = await turn({
      sessionId: SESSION,
      idempotencyKey: "k1",
      message: "hi",
      reasoningEffort: "high",
    });
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.details.reason).toBe("CONFIG_ON_CONTINUATION");
    expect(body.details.fields).toEqual(["reasoningEffort"]);
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("validates reasoningEffort against the effort union and refuses it beside temperature", async () => {
    const unknown = await turn({
      projectId: PROJECT,
      modelId: "openai/gpt-5",
      idempotencyKey: "k1",
      message: "hi",
      reasoningEffort: "turbo",
    });
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).message).toContain("reasoningEffort");

    const both = await turn({
      projectId: PROJECT,
      modelId: "openai/gpt-5",
      idempotencyKey: "k2",
      message: "hi",
      reasoningEffort: "high",
      temperature: 0.2,
    });
    expect(both.status).toBe(400);
    expect((await both.json()).message).toMatch(/reasoningEffort or temperature/);
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("ACCEPTS per-turn bounds on a continuation", async () => {
    // These are not session config, and refusing them was actively harmful:
    // a first turn could narrow to two tools, every continuation would be
    // rejected for restating the narrowing, and the turn would then run
    // against the full set — the restriction evaporating while the API
    // insisted the caller must not repeat it.
    queryMock.mockResolvedValue(sessionRow());
    mutationMock.mockResolvedValue({
      status: "in_progress",
      retryAfterMs: 10,
    });
    serveBlobs({ "https://blob.test/messages": [] });
    const response = await turn({
      sessionId: SESSION,
      idempotencyKey: "k9",
      message: "hi",
      allowedTools: ["search"],
      allowedServerIds: ["srv_1"],
      maxToolCalls: 1,
      maxSteps: 3,
    });
    // Reached the lease rather than being refused at the boundary.
    expect(response.status).toBe(409);
    expect((await response.json()).details.reason).toBe("TURN_IN_PROGRESS");
  });

  it("refuses to append to a session this surface did not create", async () => {
    queryMock.mockResolvedValue(sessionRow({ origin: "playground" }));
    const response = await turn({
      sessionId: SESSION,
      idempotencyKey: "k1",
      message: "hi",
    });
    const body = await response.json();
    expect(response.status).toBe(409);
    expect(body.details.reason).toBe("CONTINUATION_NOT_ALLOWED");
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("replays a completed idempotencyKey WITHOUT running a turn", async () => {
    queryMock.mockResolvedValue(sessionRow());
    mutationMock.mockResolvedValue({
      status: "completed",
      turnId: "turn_7",
      sessionId: SESSION,
    });
    serveBlobs({ "https://blob.test/messages": [] });
    const response = await turn({
      sessionId: SESSION,
      idempotencyKey: "same-key",
      message: "hi",
    });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.persisted.outcome).toBe("duplicate");
    expect(body.turnId).toBe("turn_7");
    expect(body.replay).toBe(true);
    // A CONTINUATION never sends a project — this one comes off the session
    // row. It is the only thing in the response that says where the session
    // lives, and a caller composing the session's app URL has nothing else
    // to read it from.
    expect(body.projectId).toBe(PROJECT);
    // The lease claim is the ONLY mutation: no second turn, no second bill.
    expect(mutationMock).toHaveBeenCalledTimes(1);
    expect(mutationMock.mock.calls[0]![0]).toBe("chatSessions:claimTurnLease");
  });

  it("refuses a concurrent turn on one session with a retry hint", async () => {
    queryMock.mockResolvedValue(sessionRow());
    mutationMock.mockResolvedValue({
      status: "in_progress",
      retryAfterMs: 4_200,
    });
    serveBlobs({ "https://blob.test/messages": [] });
    const response = await turn({
      sessionId: SESSION,
      idempotencyKey: "k2",
      message: "hi",
    });
    const body = await response.json();
    expect(response.status).toBe(409);
    expect(body.details.reason).toBe("TURN_IN_PROGRESS");
    expect(body.details.retryAfterMs).toBe(2_000);
  });

  it("rejects a bare model id instead of resolving it to Ollama", async () => {
    const response = await turn({
      projectId: PROJECT,
      idempotencyKey: "k3",
      message: "hi",
      modelId: "claude-sonnet-5",
    });
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.details.reason).toBe("MODEL_AMBIGUOUS");
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("requires a project and an execution target to start a session", async () => {
    expect((await turn({ idempotencyKey: "k4", message: "hi" })).status).toBe(
      400,
    );
    expect(
      (await turn({ projectId: PROJECT, idempotencyKey: "k4", message: "hi" }))
        .status,
    ).toBe(400);
  });

  it("refuses a target named two ways at once", async () => {
    const response = await turn({
      projectId: PROJECT,
      idempotencyKey: "k5",
      message: "hi",
      modelId: "anthropic/claude-sonnet-5",
      environmentId: "env_1",
      serverIds: ["srv_1"],
    });
    expect(response.status).toBe(400);
  });

  it("requires an idempotencyKey — there is no unsafe fallback", async () => {
    const response = await turn({
      projectId: PROJECT,
      message: "hi",
      modelId: "anthropic/claude-sonnet-5",
      serverIds: ["srv_1"],
    });
    expect(response.status).toBe(400);
  });

  it("rejects an unknown field rather than silently dropping it", async () => {
    const response = await turn({
      projectId: PROJECT,
      idempotencyKey: "k6",
      message: "hi",
      modelId: "anthropic/claude-sonnet-5",
      serverIds: ["srv_1"],
      // A knob we do not support. A non-strict body would 200 and ignore it,
      // which is the silent-no-op class this codebase has been bitten by.
      temperatureCelsius: 20,
    });
    expect(response.status).toBe(400);
  });
});

// ── Model-id policy ─────────────────────────────────────────────────────────

describe("assertUnambiguousModelId", () => {
  const { assertUnambiguousModelId } = __testing;

  it("accepts every shape whose provider is explicit", () => {
    for (const id of [
      "anthropic/claude-sonnet-5",
      "openai/gpt-5",
      "ollama/llama3",
      "custom:acme:my-model",
    ]) {
      expect(() => assertUnambiguousModelId(id)).not.toThrow();
    }
  });

  it("rejects ids whose provider would have to be guessed", () => {
    for (const id of ["claude-sonnet-5", "llama3", "not-a-provider/x"]) {
      expect(() => assertUnambiguousModelId(id)).toThrow();
    }
  });

  it("rejects a runtime-chosen sentinel unless the target client's harness picks it", () => {
    // `cursor/auto` has an explicit provider prefix, so the ambiguity rule
    // above waves it through. It names no model until a Cursor CLI client
    // runs it as its own, and asking the org-provider config about it
    // answered `provider_not_configured: cursor`, i.e. "configure a key" for
    // a provider that has no keys.
    //
    // A body's model is checked before `claimTurnLease`, which CREATES the
    // session row before the model is resolved, so a sentinel there is
    // refused: a turn that dies after the claim leaves a row whose `modelId`
    // was never written, a session that reads as having run on nothing.
    expect(() => assertUnambiguousModelId("cursor/auto")).toThrow(
      /Cursor Auto.*Target that client without modelId/,
    );
    expect(() => assertUnambiguousModelId("  cursor/auto  ")).toThrow();
    // A Cursor CLI client's own model, read off the resolved client.
    expect(() => assertUnambiguousModelId("cursor/auto", true)).not.toThrow();
    expect(() => assertUnambiguousModelId("claude-sonnet-5", true)).toThrow();
  });
});

// ── Tool policy ─────────────────────────────────────────────────────────────

describe("computeExcludedToolNames", () => {
  const { computeExcludedToolNames } = __testing;
  it("applies policy to connected servers while reporting a failed server", async () => {
    const failure = new Error("Server unreachable");
    const getTools = vi.fn(async (ids: string[]) => {
      if (ids.includes("dead")) throw failure;
      return [{ name: "read", annotations: { readOnlyHint: true } }, { name: "write" }];
    });
    const onUnavailable = vi.fn();
    const result = await computeExcludedToolNames(
      Object.assign(manager([]), { getTools }),
      ["live", "dead"],
      { toolMode: "read_only", onUnavailable },
    );
    expect(result).toEqual({
      excluded: ["write"],
      advertised: 1,
      // Each server's own listing, which a harness turn's read_only policy is
      // built from; the unreachable server lists nothing.
      listed: [
        {
          serverId: "live",
          tools: [
            { name: "read", annotations: { readOnlyHint: true } },
            { name: "write" },
          ],
        },
        { serverId: "dead", tools: [] },
      ],
    });
    expect(onUnavailable).toHaveBeenCalledWith("dead", failure);
  });

  const manager = (tools: unknown[]) =>
    ({ getTools: async () => tools } as never);

  it("excludes UNANNOTATED tools under read_only", async () => {
    const result = await computeExcludedToolNames(
      manager([
        { name: "search", annotations: { readOnlyHint: true } },
        { name: "delete_all", annotations: { readOnlyHint: false } },
        // No annotations at all. MCP's default for an absent hint is "assume
        // it mutates" — treating silence as consent would make the mode
        // meaningless against exactly the servers least likely to annotate.
        { name: "mystery" },
      ]),
      ["srv"],
      { toolMode: "read_only" },
    );
    expect(result.excluded.sort()).toEqual(["delete_all", "mystery"]);
    expect(result.advertised).toBe(1);
  });

  it("advertises everything under auto, minus an explicit allowlist", async () => {
    const tools = [
      { name: "search", annotations: { readOnlyHint: true } },
      { name: "delete_all" },
    ];
    expect(
      (
        await computeExcludedToolNames(manager(tools), ["srv"], {
          toolMode: "auto",
        })
      ).excluded,
    ).toEqual([]);
    expect(
      (
        await computeExcludedToolNames(manager(tools), ["srv"], {
          toolMode: "auto",
          allowedTools: ["search"],
        })
      ).excluded,
    ).toEqual(["delete_all"]);
  });

  it("fails CLOSED when the target's tools cannot be listed", async () => {
    // Failing open would advertise every tool on a `read_only` turn — exactly
    // the outcome the mode exists to prevent.
    await expect(
      computeExcludedToolNames(
        { getTools: async () => Promise.reject(new Error("boom")) } as never,
        ["srv"],
        { toolMode: "read_only" },
      ),
    ).rejects.toThrow(/tool policy cannot be applied/);
  });

  it("fails CLOSED, and in bounded time, when tools/list never answers", async () => {
    // The failure this exists for: a server that answers `initialize` and then
    // hangs on `tools/list`. Connecting was already bounded; listing was not,
    // so the turn sat on a promise that never settled until the edge proxy
    // killed the request and returned a 502 with no body — no code, no
    // message, nothing naming the server. Now it is this route's own 502.
    vi.useFakeTimers();
    try {
      const hangs = { getTools: () => new Promise(() => {}) } as never;
      const pending = computeExcludedToolNames(hangs, ["srv"], {
        toolMode: "read_only",
      });
      const assertion = expect(pending).rejects.toThrow(
        /did not answer tools\/list/,
      );
      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("unappliedBuiltInToolIds", () => {
  const { unappliedBuiltInToolIds } = __testing;

  // This surface does not wire built-in tools — `bash` and `web_search` are
  // applied in routes/web/chat-v2.ts, not here. Observed on a real turn: a
  // client with a computer attached and `builtInToolIds: ["bash"]` ran with
  // the MCP server's tools alone and the model answered "I don't actually
  // have a bash tool", which a caller cannot tell apart from the model
  // declining to use one. Naming it is the fix; refusing the turn is not.
  it("names the built-ins a client asked for", () => {
    expect(unappliedBuiltInToolIds({ builtInToolIds: ["bash"] })).toEqual([
      "bash",
    ]);
    expect(
      unappliedBuiltInToolIds({ builtInToolIds: ["bash", "web_search"] }),
    ).toEqual(["bash", "web_search"]);
  });

  // A client that asked for nothing must not grow a field in the response.
  it("is empty for a client that configures none", () => {
    expect(unappliedBuiltInToolIds({})).toEqual([]);
    expect(unappliedBuiltInToolIds({ builtInToolIds: [] })).toEqual([]);
    expect(unappliedBuiltInToolIds(undefined)).toEqual([]);
  });

  // The config blob is opaque to this route, so it is not assumed well-formed.
  it("ignores a malformed builtInToolIds", () => {
    expect(unappliedBuiltInToolIds({ builtInToolIds: "bash" })).toEqual([]);
    expect(unappliedBuiltInToolIds({ builtInToolIds: [1, "", null] })).toEqual(
      [],
    );
  });
});

// ── Target narrowing ────────────────────────────────────────────────────────

describe("allowedServerIds narrowing", () => {
  const { narrowTarget } = __testing;

  it("treats an EMPTY allowlist as none, not as omitted", () => {
    // Reading `[]` as "no filter" would run the turn against every server in
    // the target — the opposite of what the field says, and unsafe under
    // toolMode:"auto" where it enables side effects on servers the caller just
    // tried to exclude.
    expect(narrowTarget({ serverIds: ["a", "b"] }, []).selected).toHaveLength(
      0,
    );
    // Omitted is the "no filter" case, and stays that way.
    expect(
      narrowTarget({ serverIds: ["a", "b"] }, undefined).selected,
    ).toHaveLength(2);
  });

  it("keeps names paired with their own ids", () => {
    // `createManualHostedConnection` pairs ids and names POSITIONALLY, so
    // filtering ids while passing the original name array relabels every
    // server after the first gap: picking only "b" would give it "Server A"'s
    // name, and a connection failure would then blame the wrong server.
    const result = narrowTarget(
      { serverIds: ["a", "b", "c"], serverNames: ["A", "B", "C"] },
      ["b", "c"],
    );
    expect(result.selected.map((entry) => entry.id)).toEqual(["b", "c"]);
    expect(result.names).toEqual(["B", "C"]);
  });

  it("drops names entirely rather than half-aligning them", () => {
    // A partially-populated name array is worse than none: the manager falls
    // back to showing the id when a name is absent, but a MISALIGNED name is
    // confidently wrong.
    const result = narrowTarget(
      { serverIds: ["a", "b"], serverNames: ["A"] },
      undefined,
    );
    expect(result.names).toBeUndefined();
  });
});

// ── Server-skill namespacing ────────────────────────────────────────────────

describe("serverLabels on the agent turn", () => {
  const { narrowTarget, serverLabelsFor } = __testing;

  it("namespaces skill refs by the user-assigned name, not the raw id", () => {
    // The bug this pins: the hosted turn called `prepareChatV2` without
    // `serverLabels`, so every SEP-2640 ref fell back to the server id and the
    // model (and the user) saw `p176vpy587jn4v51vd9bm5g3rx8d8yry/run-evals`
    // instead of `mcpjam-staging-skills/run-evals` — in the prompt's skill
    // list AND in the origin banner on loaded skill content.
    const { selected } = narrowTarget(
      {
        serverIds: ["p176vpy587jn4v51vd9bm5g3rx8d8yry"],
        serverNames: ["mcpjam-staging-skills"],
      },
      undefined,
    );
    expect(serverLabelsFor(selected)).toEqual({
      p176vpy587jn4v51vd9bm5g3rx8d8yry: "mcpjam-staging-skills",
    });
  });

  it("keys by id, so a missing name only costs that one server its label", () => {
    // Keyed rather than positional precisely BECAUSE `narrowTarget().names` is
    // all-or-nothing: reusing that array would let one unnamed server strip
    // the labels off every named one. An entry with no name is simply absent
    // here and falls back to the id in `prepareChatV2` — never to a neighbor's
    // name, which would be confidently wrong.
    const { selected, names } = narrowTarget(
      { serverIds: ["a", "b", "c"], serverNames: ["Alpha"] },
      undefined,
    );
    expect(names).toBeUndefined();
    expect(serverLabelsFor(selected)).toEqual({ a: "Alpha" });
  });

  it("returns undefined when nothing is labelled", () => {
    // So the call site can keep to spread-only-when-present and leave the
    // option off entirely rather than passing an empty map.
    const { selected } = narrowTarget({ serverIds: ["a", "b"] }, undefined);
    expect(serverLabelsFor(selected)).toBeUndefined();
  });
});

// ── Skills extension declaration ────────────────────────────────────────────

describe("skills capability on the agent turn", () => {
  it("declares the extension in a form the SDK's own gate recognises", () => {
    // The bug this pins: a hosted turn that advertises nothing leaves the
    // extension inactive, so `prepareChatV2` lists none of the server's
    // skills and the model is handed none of them — a server that serves
    // skills is then indistinguishable from one that does not.
    //
    // Asserted through `clientDeclaresSkillsExtension`, the same predicate the
    // dispatch gate uses, rather than against a hand-written object: a
    // declaration the gate does not accept is not a declaration. `true` or a
    // misspelled id would satisfy a shape check and fail this.
    expect(
      clientDeclaresSkillsExtension(withSkillsExtensionCapability({})),
    ).toBe(true);
  });

  it("MERGES with the SDK defaults instead of replacing them", () => {
    // The regression this exists to prevent, named concretely. Passing the
    // extension as a per-server `clientCapabilities` takes
    // `MCPClientManager`'s exact-set branch, which advertises the object
    // VERBATIM — and the default set declares `io.modelcontextprotocol/ui`,
    // so the agent turn would silently stop advertising MCP Apps and lose
    // widget rendering. The fix sets it on the manager's DEFAULTS, which
    // merge.
    const UI = "io.modelcontextprotocol/ui";
    const SKILLS = "io.modelcontextprotocol/skills";

    const alone = withSkillsExtensionCapability({}) as {
      extensions?: Record<string, unknown>;
    };
    // The counterfactual is what gives the merge its point: alone, this
    // object carries skills and nothing else.
    expect(alone.extensions).toHaveProperty(SKILLS);
    expect(alone.extensions).not.toHaveProperty(UI);

    // `mergeClientCapabilities(getDefaultClientCapabilities(), …)` is exactly
    // what the manager constructor does with `defaultCapabilities`, so this
    // asserts the real composition rather than an approximation.
    const merged = mergeClientCapabilities(
      getDefaultClientCapabilities(),
      withSkillsExtensionCapability({}),
    ) as { extensions?: Record<string, unknown> };
    expect(merged.extensions).toHaveProperty(SKILLS);
    expect(merged.extensions).toHaveProperty(UI);
    expect(clientDeclaresSkillsExtension(merged)).toBe(true);
  });

  it("leaves a connection that declares nothing inactive", () => {
    // The other half of advertise = enforce: absence stays absent, so an
    // emulated third-party host does not start claiming skills support it
    // was never configured for.
    expect(clientDeclaresSkillsExtension({})).toBe(false);
    expect(clientDeclaresSkillsExtension(undefined)).toBe(false);
  });

  it("keeps the turn path guest-closed", () => {
    // The turn builds a LIVE capability set from the project skill pool, which
    // resolves `projectSkills:listSkills` — a signed-in-only Convex query that
    // refuses a guest bearer (CONVEX-19R). Default-deny already covers this
    // path; asserted so an allowlist edit has to break this test to reach it.
    // `/chat-sessions` itself IS guest-allowed, so the two live one exact-match
    // pattern apart.
    const TURN = "/api/v1/chat-sessions/messages";
    expect(isGuestAllowedV1Request("POST", TURN)).toBe(false);
    expect(isGuestAllowedV1Request("POST", "/api/v1/chat-sessions")).toBe(true);
  });
});

// ── Lease release ───────────────────────────────────────────────────────────

describe("shouldReleaseLease", () => {
  const { shouldReleaseLease } = __testing;

  it("KEEPS the lease once the engine was entered, even on timeout", () => {
    // The bug this pins: a turn that timed out after tool calls already ran
    // used to hand its lease back, so the caller's retry with the required
    // stable idempotencyKey claimed a fresh one, billed the model again, and
    // repeated the side effects. The TTL — not a release — is what settles a
    // turn that may have spent.
    expect(
      shouldReleaseLease({
        leaseTurnId: "t1",
        leaseSettled: false,
        modelCallStarted: true,
      }),
    ).toBe(false);
  });

  it("releases a lease whose turn never reached the engine", () => {
    // Bad target, dead server, unresolvable model. Nothing spent, so holding
    // the session for the full TTL would be a self-inflicted outage on the
    // failure path that most needs to stay usable.
    expect(
      shouldReleaseLease({
        leaseTurnId: "t1",
        leaseSettled: false,
        modelCallStarted: false,
      }),
    ).toBe(true);
  });

  it("leaves a settled lease alone", () => {
    // The ingest completed it inside its own mutation.
    expect(
      shouldReleaseLease({
        leaseTurnId: "t1",
        leaseSettled: true,
        modelCallStarted: true,
      }),
    ).toBe(false);
  });

  it("is a no-op when nothing was ever claimed", () => {
    expect(
      shouldReleaseLease({
        leaseTurnId: undefined,
        leaseSettled: false,
        modelCallStarted: false,
      }),
    ).toBe(false);
  });
});

// ── Tool-call budget ────────────────────────────────────────────────────────

describe("maxToolCalls", () => {
  const { capToolCalls, computeExcludedToolNames } = __testing;
  const manager = (tools: unknown[]) =>
    ({ getTools: async () => tools } as never);

  it("treats an empty allowedTools the same as a zero cap", () => {
    // Two ways of saying "no tools". Letting them diverge would make one of
    // them the subtly broken one.
    const { wantsNoTools } = __testing;
    expect(wantsNoTools({ maxToolCalls: 0 })).toBe(true);
    expect(wantsNoTools({ allowedTools: [] })).toBe(true);
    expect(wantsNoTools({ allowedTools: ["search"] })).toBe(false);
    expect(wantsNoTools({})).toBe(false);
  });

  it("advertises NOTHING when the cap is zero", async () => {
    // Enforcing zero by refusing at dispatch would be worse than useless: the
    // tool has already cost prompt tokens and shaped the model's plan, and the
    // turn answers "I tried to call a tool and was blocked" instead of
    // answering the question.
    const result = await computeExcludedToolNames(
      manager([
        { name: "search", annotations: { readOnlyHint: true } },
        { name: "fetch", annotations: { readOnlyHint: true } },
      ]),
      ["srv"],
      { toolMode: "read_only", excludeAll: true },
    );
    expect(result.excluded.sort()).toEqual(["fetch", "search"]);
    expect(result.advertised).toBe(0);
  });

  it("caps CALLS, not steps — including parallel calls in one step", async () => {
    // The bug this pins: a step budget bounds round trips, and one step can
    // emit several tool calls, so "at most 2" could execute five.
    const executed: string[] = [];
    const make = (name: string) => ({
      execute: async () => {
        executed.push(name);
        return { ok: true };
      },
    });
    const capped = capToolCalls(
      { a: make("a"), b: make("b") } as never,
      2,
    ) as unknown as Record<
      string,
      { execute: (...a: unknown[]) => Promise<unknown> }
    >;

    // Four calls issued together, as one step's parallel fan-out would.
    const results = await Promise.all([
      capped.a!.execute({}),
      capped.b!.execute({}),
      capped.a!.execute({}),
      capped.b!.execute({}),
    ]);

    expect(executed).toHaveLength(2);
    const refused = results.filter(
      (r) => (r as { isError?: boolean }).isError === true,
    );
    expect(refused).toHaveLength(2);
    // The refusal is RETURNED, not thrown: a throw would surface as an engine
    // failure and lose the turn's answer entirely.
    expect(
      JSON.stringify((refused[0] as { content: unknown }).content),
    ).toMatch(/budget/);
  });

  it("passes client-fulfilled entries through untouched", async () => {
    // No `execute` means the server never dispatches it, so there is nothing
    // to count — and inventing one would defeat the engine's no-execute gates.
    const entry = { description: "client tool" };
    const capped = capToolCalls(
      { ui_x: entry } as never,
      1,
    ) as unknown as Record<string, unknown>;
    expect(capped.ui_x).toBe(entry);
  });
});

// ── Payload economics ───────────────────────────────────────────────────────

describe("payload bounding", () => {
  const LENGTH_MARKER = /…\[\+\d+ chars\]$/;

  /**
   * 480 objects at the depth cap beneath a 12,000-character key. Every depth
   * marker's path repeats the key, so listing them all came to about 5.8
   * million characters.
   */
  function deepUnderLongKey(): Record<string, unknown> {
    let rows: unknown = Array.from({ length: 480 }, (_, i) => ({ i }));
    for (let level = 0; level < 6; level++) rows = { n: rows };
    return { ["k".repeat(12_000)]: rows };
  }

  it("drops protocol annotations, not caller data", () => {
    const { value } = boundJson(
      {
        city: "SF",
        _meta: { progressToken: 1 },
        $schema: "http://example",
        nested: { $ref: "x", keep: true },
      },
      MAX_TOOL_PAYLOAD_CHARS,
    );
    expect(value).toEqual({ city: "SF", nested: { keep: true } });
  });

  it("announces truncation and keeps the payload's JSON type", () => {
    const result = boundJson(
      { blob: "x".repeat(50_000) },
      MAX_TOOL_PAYLOAD_CHARS,
    );
    expect(result.truncated).toBe(true);
    // Still an object: the old bound handed back a sliced JSON string here.
    expect(result.value).toEqual({
      blob: expect.stringMatching(LENGTH_MARKER),
    });
  });

  it("contains a cycle rather than failing the turn", () => {
    // A cyclic tool result must never take down a turn that already ran and
    // already spent, and it must not need `JSON.stringify` to throw first.
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    let result!: ReturnType<typeof boundJson>;
    expect(() => {
      result = boundJson({ a: { b: { c: cyclic } } }, MAX_TOOL_PAYLOAD_CHARS);
    }).not.toThrow();
    expect(result.truncatedFields).toEqual([
      { path: "a.b.c.self", reason: "depth" },
    ]);
  });

  it("renders a bigint instead of throwing on it", () => {
    // `JSON.stringify` THROWS on bigint, which would turn one odd tool result
    // into a 500 for the whole turn.
    expect(boundJson({ n: 10n }, MAX_TOOL_PAYLOAD_CHARS).value).toEqual({
      n: "10",
    });
  });

  it("reports a tool call with no result as an error, not as missing", () => {
    const joined = joinToolCalls(
      [{ toolCallId: "t1", toolName: "search", input: { q: "x" } }],
      [],
    );
    expect(joined).toHaveLength(1);
    expect(joined[0]!.status).toBe("error");
    // "No result reached us" and "the tool returned an error" lead an agent to
    // different next moves, so the message says which one this is.
    expect(joined[0]!.errorMessage).toMatch(/No tool result/);
  });

  it("unwraps the AI SDK output envelope and flags error tags", () => {
    const joined = joinToolCalls(
      [
        { toolCallId: "t1", toolName: "ok", input: {} },
        { toolCallId: "t2", toolName: "bad", input: {} },
      ],
      [
        { toolCallId: "t1", output: { type: "json", value: { temp: 12 } } },
        { toolCallId: "t2", output: { type: "error-json", value: "nope" } },
      ],
    );
    expect(joined[0]!.output).toEqual({ temp: 12 });
    expect(joined[0]!.status).toBe("ok");
    expect(joined[1]!.status).toBe("error");
  });

  it("keeps isError a boolean on a 100,000-character tool result", () => {
    // The bug this pins: the old bound sliced the serialized result, so a long
    // error came back as a broken JSON string with `isError` inside it.
    const joined = joinToolCalls(
      [
        {
          toolCallId: "t1",
          toolName: "fetch",
          input: { query: "q".repeat(20_000) },
        },
      ],
      [
        {
          toolCallId: "t1",
          output: {
            type: "json",
            value: {
              content: [{ type: "text", text: "z".repeat(100_000) }],
              isError: true,
            },
          },
        },
      ],
    );
    const call = joined[0]!;
    expect(call.status).toBe("error");
    expect(call.output).toEqual({
      content: [{ type: "text", text: expect.stringMatching(LENGTH_MARKER) }],
      isError: true,
    });
    expect(JSON.stringify(call.output).length).toBeLessThanOrEqual(
      MAX_TOOL_PAYLOAD_CHARS,
    );
    expect(call.truncated).toBe(true);
    // Each path says which side of the call it is on.
    expect(call.truncatedFields).toEqual([
      { path: "input.query", reason: "length", originalLength: 20_000 },
      {
        path: "output.content[0].text",
        reason: "length",
        originalLength: 100_000,
      },
    ]);
  });

  it("scrubs a credential that STRADDLES the truncation boundary", () => {
    // Scrubbing runs on the structured value before anything is cut, so a cut
    // can only ever land inside `[secret:NAME]`. A credential split by the cut
    // would leave a fragment no needle matches, and a partial credential is
    // not safe; it is a shorter one.
    //
    // The credential sits inside the string the cut shortens, and the tail
    // keeps that string over the cap after redaction, so the cut happens with
    // the scrubber too rather than redaction alone bringing it under.
    const value = `sk_live_${"a".repeat(192)}`;
    const scrubber = createSecretScrubber([{ name: "STRIPE_API_KEY", value }])!;
    const input = { text: `${"x".repeat(15_800)}${value}${"y".repeat(1_000)}` };
    const run = (secrets?: SecretScrubber) =>
      joinToolCalls(
        [{ toolCallId: "t1", toolName: "run", input }],
        [{ toolCallId: "t1", output: { type: "json", value: input } }],
        secrets,
      );

    // Without the scrubber the cut lands inside the credential. Bounding
    // before scrubbing would keep this fragment, and no needle matches it.
    const unscrubbed = JSON.stringify(run());
    expect(unscrubbed).toContain(value.slice(0, 20));
    expect(unscrubbed).not.toContain(value);

    const joined = run(scrubber);
    // Truncation really happened — without this the assertions below could
    // pass on a payload that was never cut.
    expect(joined[0]!.truncated).toBe(true);

    const serialized = JSON.stringify(joined);
    expect(serialized).toContain("[secret:STRIPE_API_KEY]");
    // The FRAGMENT is the assertion that matters. The whole value never
    // survives bounding under either ordering, so asserting only on it would
    // pass while the bug was live.
    expect(serialized).not.toContain(value.slice(0, 20));
    expect(serialized).not.toContain(value);
  });

  it("keeps a tool call's input and output, cut lists included, within the ceiling", () => {
    const deep = deepUnderLongKey();
    const [call] = joinToolCalls(
      [{ toolCallId: "t1", toolName: "run", input: deep }],
      [{ toolCallId: "t1", output: { type: "json", value: deep } }],
    );
    for (const side of ["input", "output"] as const) {
      const cuts = call!.truncatedFields!.filter((field) =>
        field.path.startsWith(side),
      );
      expect(cuts.length).toBeGreaterThan(0);
      expect(
        JSON.stringify(call![side]).length + JSON.stringify(cuts).length,
      ).toBeLessThanOrEqual(MAX_TOOL_PAYLOAD_CHARS);
    }
  });

  it("holds a page's first message, cut list included, to its ceiling", () => {
    // A page takes its first message before any size check, so that
    // message's own bound is what keeps the page bounded.
    const page = projectMessages(
      [
        { role: "tool", content: deepUnderLongKey() },
        { role: "user", content: "next" },
      ],
      0,
    );
    const [first] = page;
    expect(
      JSON.stringify(first!.content).length +
        JSON.stringify(first!.truncatedFields).length,
    ).toBeLessThanOrEqual(MAX_MESSAGE_PAYLOAD_CHARS);
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(
      MAX_MESSAGE_PAGE_CHARS,
    );
    expect(page.map((message) => message.index)).toEqual([0, 1]);
  });

  it("survives a CYCLIC payload while it scrubs", () => {
    // `boundJson` scrubs as it copies, so its cycle guard is what stands
    // between a third-party server's cyclic result and a blown stack.
    const value = "sk_live_cyclictest_value";
    const cyclic: Record<string, unknown> = { key: value };
    cyclic.self = cyclic;

    const joined = joinToolCalls(
      [{ toolCallId: "t1", toolName: "run", input: cyclic }],
      [{ toolCallId: "t1", output: { type: "json", value: cyclic } }],
      createSecretScrubber([{ name: "STRIPE_API_KEY", value }])!,
    );

    expect(joined).toHaveLength(1);
    expect(JSON.stringify(joined)).not.toContain(value);
  });

  it("survives a pathologically DEEP payload", () => {
    // The other half of the same shield: depth, not just cycles.
    const value = "sk_live_deeptest_value_here";
    let deep: Record<string, unknown> = { key: value };
    for (let i = 0; i < 2_000; i++) deep = { nested: deep };

    const joined = joinToolCalls(
      [{ toolCallId: "t1", toolName: "run", input: deep }],
      [],
      createSecretScrubber([{ name: "STRIPE_API_KEY", value }])!,
    );
    expect(joined).toHaveLength(1);
  });

  it("still scrubs when nothing is truncated", () => {
    // The guard on the guard: reordering must not break the ordinary path.
    const value = "sk_live_shortbutlongenough";
    const joined = joinToolCalls(
      [{ toolCallId: "t1", toolName: "run", input: { key: value } }],
      [{ toolCallId: "t1", output: { type: "json", value: { key: value } } }],
      createSecretScrubber([{ name: "STRIPE_API_KEY", value }])!,
    );
    expect(joined[0]!.input).toEqual({ key: "[secret:STRIPE_API_KEY]" });
    expect(joined[0]!.output).toEqual({ key: "[secret:STRIPE_API_KEY]" });
  });

  it("keeps absolute message indices when projecting a page", () => {
    expect(projectMessages([{ role: "user", content: "c" }], 5)).toEqual([
      { index: 5, role: "user", content: "c" },
    ]);
  });

  it("keeps a stored tool result's isError, listing cuts under content", () => {
    const [message] = projectMessages(
      [
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "t1",
              toolName: "fetch",
              output: {
                type: "json",
                value: {
                  content: [{ type: "text", text: "z".repeat(100_000) }],
                  isError: true,
                },
              },
            },
          ],
        },
      ],
      0,
    );
    expect(message!.content).toEqual([
      {
        type: "tool-result",
        toolCallId: "t1",
        toolName: "fetch",
        output: {
          type: "json",
          value: {
            content: [
              { type: "text", text: expect.stringMatching(LENGTH_MARKER) },
            ],
            isError: true,
          },
        },
      },
    ]);
    expect(message!.truncatedFields).toEqual([
      {
        path: "content[0].output.value.content[0].text",
        reason: "length",
        originalLength: 100_000,
      },
    ]);
  });

  it("pages by size, and following nextMessageIndex returns every message once", async () => {
    // Mixed sizes, so pages break at different points and some hold one
    // message. A page that skipped or repeated a message at its edge would
    // show up as a gap or a duplicate below.
    const sizes = [10, 30_000, 5, 50_000, 20_000, 100, 40_000, 7, 30_000, 1];
    const transcript = sizes.map((size, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: "m".repeat(size),
    }));
    queryMock.mockResolvedValue(sessionRow());
    serveBlobs({ "https://blob.test/messages": transcript });

    const seen: number[] = [];
    let pages = 0;
    let after: number | undefined = 0;
    while (after !== undefined && pages < transcript.length) {
      const response = await call(
        "GET",
        `/api/v1/chat-sessions/${SESSION}?afterMessageIndex=${after}`,
      );
      const body = await response.json();
      pages += 1;
      expect(body.messageCount).toBe(transcript.length);
      seen.push(...body.messages.map((m: { index: number }) => m.index));
      if (body.messages.length > 1) {
        expect(JSON.stringify(body.messages).length).toBeLessThanOrEqual(
          MAX_MESSAGE_PAGE_CHARS,
        );
      }
      after = body.nextMessageIndex;
    }

    // The walk ended on its own, not at the iteration limit.
    expect(after).toBeUndefined();
    expect(seen).toEqual(transcript.map((_, index) => index));
    // The size cap stopped pages well short of the default limit of 50.
    expect(pages).toBeGreaterThan(1);
  });

  it("still applies limit when the messages are small", async () => {
    queryMock.mockResolvedValue(sessionRow());
    serveBlobs({
      "https://blob.test/messages": ["a", "b", "c"].map((content) => ({
        role: "user",
        content,
      })),
    });
    const response = await call(
      "GET",
      `/api/v1/chat-sessions/${SESSION}?limit=2`,
    );
    const body = await response.json();
    expect(body.messages.map((m: { index: number }) => m.index)).toEqual([
      0, 1,
    ]);
    expect(body.nextMessageIndex).toBe(2);
  });
});
