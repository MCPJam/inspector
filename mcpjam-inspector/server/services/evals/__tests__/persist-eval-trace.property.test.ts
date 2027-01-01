import { isDeepStrictEqual } from "node:util";
import { ConvexHttpClient } from "convex/browser";
import type { ModelMessage } from "ai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import type {
  EvalTraceSpan,
  PromptTraceSummary,
  SerializedBrowserInteractionStep,
  SerializedWidgetRenderObservation,
} from "@/shared/eval-trace";
import { persistEvalTraceFanout } from "../persist-eval-trace.js";

type Sent = { turn: Record<string, unknown> } & Record<string, unknown>;
type Fanout = Parameters<typeof persistEvalTraceFanout>[0];

/** A backend that keeps what it takes; `refuse` answers for a write it won't. */
function backend(refuse: (sent: Sent, at: number) => unknown = () => null) {
  const kept: Sent[] = [];
  let asked = 0;
  const client = new ConvexHttpClient("https://eval.test");
  vi.spyOn(client, "action").mockImplementation(async (name, ...[sent]) => {
    // Locking the session is the caller's, once the trial itself is saved.
    if (String(name) !== "testSuites:appendEvalTurnTrace")
      throw new Error(`unexpected action ${name}`);
    const answer = refuse(sent, asked++);
    if (answer instanceof Error || typeof answer === "string") throw answer;
    if (answer) return answer;
    kept.push(sent);
    return { skipped: false };
  });
  return {
    kept,
    asked: () => asked,
    save: (args: Omit<Fanout, "convexClient" | "iterationId">) =>
      persistEvalTraceFanout({
        ...args,
        convexClient: client,
        iterationId: "iter1",
      }),
  };
}

const span = (id: string, promptIndex?: number): EvalTraceSpan => ({
  id,
  name: "step",
  category: "step",
  startMs: 0,
  endMs: 1,
  ...(promptIndex === undefined ? {} : { promptIndex }),
});
/** Tool arguments can hold `$` keys, which the backend refuses unescaped. */
const args = (key: "$ref" | "__convexReserved__ref") => ({ q: { [key]: "x" } });
const prompt = (
  promptIndex: number,
  key: Parameters<typeof args>[0] = "$ref",
): PromptTraceSummary => ({
  promptIndex,
  prompt: `p${promptIndex}`,
  expectedToolCalls: [],
  actualToolCalls: [{ toolName: "t", arguments: args(key) }],
  passed: true,
  missing: [],
  unexpected: [],
  argumentMismatches: [],
});

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});

const some = <T>(draw: Draw, name: string, value: T) =>
  draw.choice(1) === 1 ? { [name]: value } : {};

test("each turn is saved once, with its own work and the talk so far", async () => {
  const report = await checkProperty(
    async (draw) => {
      const count = 1 + draw.choice(3);
      // Turn numbers can skip, and pass 9.
      const gap = draw.pick([1, 5]);
      // Either every message names its turn, or each turn opens with its user.
      const named = draw.choice(1) === 1;
      const messages: ModelMessage[] = [];
      const talk: ModelMessage[] = [];
      const spans: EvalTraceSpan[] = [];
      const captured = new Map<EvalTraceSpan, number>();
      const prompts: PromptTraceSummary[] = [];
      const observations: SerializedWidgetRenderObservation[] = [];
      const steps: SerializedBrowserInteractionStep[] = [];
      const owners = new Map<ModelMessage, number>();
      const payloads: NonNullable<Fanout["requestPayloads"]> = [];
      const routes: Array<
        NonNullable<Fanout["harnessMcpByPromptIndex"]> extends ReadonlyMap<
          number,
          infer Route
        >
          ? [number, Route]
          : never
      > = [];
      const loose = draw.choice(1) === 1 ? [span("loose")] : [];

      const expected = Array.from({ length: count }, (_, at) => {
        const promptIndex = at * gap;
        const say = (key: Parameters<typeof args>[0]): ModelMessage => ({
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: `c${promptIndex}`,
              toolName: "t",
              input: args(key),
            },
          ],
        });
        const said: ModelMessage[] = [
          ...(named && draw.choice(1) === 1
            ? []
            : [{ role: "user" as const, content: `q${promptIndex}` }]),
          say("$ref"),
        ];
        messages.push(...said);
        talk.push(...said.slice(0, -1), say("__convexReserved__ref"));
        if (named) for (const one of said) owners.set(one, promptIndex);

        // Something has to say that a turn happened.
        const by = draw.pick([
          "span",
          "prompt",
          "both",
          ...(named ? ["message"] : []),
        ]);
        const own =
          by === "span" || by === "both"
            ? [span(`s${promptIndex}`, promptIndex)]
            : [];
        const graded =
          by === "prompt" || by === "both" ? [prompt(promptIndex)] : [];
        if (by === "message") draw.saw("known from its messages");
        // A captured span is numbered beside the trace, not on itself.
        const { promptIndex: _numbered, ...bare } = span(`s${promptIndex}`);
        if (own.length > 0 && draw.choice(1) === 1) {
          spans.push(bare);
          captured.set(bare, promptIndex);
        } else spans.push(...own);
        prompts.push(...graded);

        const seen = draw.list(2, () => ({
          toolCallId: `tc-${observations.length}`,
          toolName: "create_view",
          serverId: "excalidraw",
          status: "rendered" as const,
          screenshotBlobId: "blob",
          elapsedMs: 5,
          ts: 1,
        }));
        const clicked = draw.list(2, () => ({
          toolCallId: "tc",
          stepIndex: steps.length,
          action: "left_click" as const,
          elapsedMs: 3,
          ts: 1,
        }));
        observations.push(...seen.map((one) => ({ ...one, promptIndex })));
        steps.push(...clicked.map((one) => ({ ...one, promptIndex })));
        const tools = { t: { name: "t", inputSchema: { $ref: "#/$defs/q" } } };
        const asked = Array.from(
          { length: draw.choice(2) },
          (_, stepIndex) => ({
            turnId: `turn-${promptIndex}`,
            promptIndex,
            stepIndex,
            payload: { system: "s", tools, messages: [] },
          }),
        );
        payloads.push(...asked);
        // A later request in a turn does not repeat what it shares.
        const requests = asked.map((one, step) =>
          step === 0
            ? one
            : {
                ...one,
                payload: { messages: [] },
                inherits: { system: true, tools: true },
              },
        );
        const route =
          draw.choice(1) === 1
            ? {
                version: 1 as const,
                upstream: "mcpjam" as const,
                delivery: "mcp-endpoint" as const,
                profile: "client" as const,
                gaps: [],
                reasons: [`turn ${promptIndex}`],
                pinnedRuntimeVersion: "1.0.35",
                plannerVersion: "harness-mcp-plan-v1",
              }
            : undefined;
        if (route) routes.push([promptIndex, route]);
        return {
          promptIndex,
          turnStartedAt: 7,
          turnEndedAt: 7,
          sessionMessages: [...talk],
          spans: [...(at === count - 1 ? loose : []), ...own],
          requestPayloadsJson: JSON.stringify(requests),
          ...(graded.length
            ? { prompts: [prompt(promptIndex, "__convexReserved__ref")] }
            : {}),
          widgets: [],
          ...(seen.length ? { widgetRenderObservations: seen } : {}),
          ...(clicked.length ? { browserInteractionSteps: clicked } : {}),
          ...(route ? { harnessMcpAtTurn: route } : {}),
        };
      });

      const whole = {
        ...some(draw, "attemptId", "attempt"),
        ...some(draw, "displayLabel", "Case 1"),
        ...some(draw, "systemPrompt", ""),
      };
      const model = {
        ...some(draw, "modelId", "m1"),
        ...some(draw, "modelSource", "byok" as const),
      };
      const started = some(draw, "iterationStartedAt", 5);
      const video = some(draw, "videoBlobId", "video");
      const about = { source: "vendor" as const, durationMs: 3 };
      vi.setSystemTime(7);
      const server = backend();
      const result = await server.save({
        ...whole,
        ...model,
        ...video,
        videoMeta: about,
        ...started,
        messages,
        spans: [...loose, ...spans],
        prompts,
        capturedSpanPromptIndices: captured,
        ...(named ? { traceMessagePromptIndices: owners } : {}),
        requestPayloads: payloads,
        harnessMcpByPromptIndex: new Map(routes),
        widgetRenderObservations: observations,
        browserInteractionSteps: steps,
      });
      draw.note(JSON.stringify(server.kept));
      if (!isDeepStrictEqual(result, { persisted: true, turnsWritten: count }))
        return "wrong count";
      const last = "videoBlobId" in video ? { ...video, videoMeta: about } : {};
      const want = expected.map((turn, at) => ({
        iterationId: "iter1",
        modelId: "eval/unknown",
        modelSource: "mcpjam",
        ...model,
        startedAt: started.iterationStartedAt ?? 7,
        lastActivityAt: 7,
        ...whole,
        ...(at === count - 1 ? last : {}),
        turn:
          payloads.length > 0
            ? turn
            : (({ requestPayloadsJson: _none, ...rest }) => rest)(turn),
      }));
      if (!isDeepStrictEqual(server.kept, want)) return "a turn is wrong";
      if (owners.size > count) draw.saw("named");
      if (loose.length > 0 && count > 1) draw.saw("loose");
    },
    { runs: 1500, seed: 131 },
  );
  expect(report.saw.named).toBeGreaterThan(200);
  expect(report.saw["known from its messages"]).toBeGreaterThan(200);
  expect(report.saw.loose).toBeGreaterThan(200);
});

test("a turn that can't be saved stops there, and says how many were", async () => {
  await checkProperty(
    async (draw) => {
      const count = 1 + draw.choice(2);
      const fails = draw.choice(count);
      const answer = draw.pick([
        new Error("offline"),
        new Error("Object contains extra field `other`"),
        "offline",
        { skipped: true },
      ]);
      const server = backend((_sent, at) => (at === fails ? answer : null));
      const result = await server.save({
        messages: [{ role: "user", content: "q" }],
        spans: Array.from({ length: count }, (_, at) => span(`s${at}`, at)),
        prompts: undefined,
        // A field an older backend may refuse: this is another refusal.
        skillsAtTurn: [],
      });
      draw.note(JSON.stringify({ count, fails, result }));
      const reached = Math.min(fails, count);
      if (result.persisted !== (fails === count)) return "wrong outcome";
      if (result.turnsWritten !== reached) return "wrong count";
      if (server.asked() !== Math.min(fails + 1, count)) return "kept going";
      if (result.persisted) return;
      if (
        answer instanceof Error
          ? result.error !== answer
          : !result.error.message.includes(
              typeof answer === "string" ? answer : "skipped",
            )
      )
        return "lost the reason";
    },
    { everyCase: true, maxCases: 36 },
  );
});

/** What a backend may not know yet, and how its refusal names it. */
const NEWER = {
  skillsAtTurn: "Object contains extra field `skillsAtTurn`",
  discoveryAtTurn: "Object contains extra field `discoveryAtTurn`",
  recordedEvidence: "Object contains extra field `recordedEvidence`",
  videoMeta: "Value does not match validator. Path: .videoMeta.source",
};

test("a backend that refuses skills, discovery, evidence or video details still gets every turn", async () => {
  let clock = 0;
  await checkProperty(
    async (draw) => {
      const names = Object.keys(NEWER);
      const lacks = Object.entries(NEWER).filter(() => draw.choice(1) === 1);
      const older = () =>
        backend((sent) => {
          const bad = lacks.find(([name]) => name in sent || name in sent.turn);
          return bad ? new Error(`ArgumentValidationError: ${bad[1]}`) : null;
        });
      const trace = {
        messages: [],
        spans: [span("s0", 0), span("s1", 1)],
        prompts: undefined,
        skillsAtTurn: [],
        discoveryAtTurn: { engineVersion: "1" },
        browserInteractionSteps: [0, 1].map((promptIndex) => ({
          toolCallId: "web-evidence:t",
          stepIndex: 0,
          promptIndex,
          action: "screenshot" as const,
          elapsedMs: 0,
          ts: 1,
        })),
        videoBlobId: "video",
        videoMeta: { source: "vendor" as const },
      };
      const has = (sent: Sent) =>
        names.filter((name) => name in sent || name in sent.turn);
      const takes = names.filter((name) => !lacks.some(([no]) => no === name));
      draw.note(`lacks ${lacks.map(([name]) => name)}`);

      // It asks once for each field, then leaves it off for ten minutes.
      vi.setSystemTime((clock += 60 * 60_000));
      for (const [wait, refusals] of [
        [0, lacks.length],
        [10 * 60_000 - 1, 0],
        [1, lacks.length],
      ] as const) {
        vi.setSystemTime(Date.now() + wait);
        const server = older();
        const result = await server.save(trace);
        if (!result.persisted || server.kept.length !== 2) return "lost a turn";
        const [first, last] = server.kept.map(has);
        const early = takes.filter((name) => name !== "videoMeta");
        if (!isDeepStrictEqual([first, last], [early, takes]))
          return "dropped a field it takes";
        if (server.kept[1]?.videoBlobId !== "video") return "lost the video";
        if (server.asked() !== 2 + refusals) return `asked ${server.asked()}`;
      }
    },
    { everyCase: true, maxCases: 16 },
  );
});
