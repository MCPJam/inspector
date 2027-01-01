import { act, renderHook } from "@testing-library/react";
import { checkProperty } from "@mcpjam/testing/property";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useScenarioTurnRating,
  type TurnScoreKey,
} from "../useScenarioTurnRating";

interface Score {
  key: TurnScoreKey;
  turnId: string;
  value: number;
  comment?: string;
}
interface Request {
  sent: Score & {
    scenarioId: string;
    accessVersion: number;
    chatSessionId: string;
  };
  answer: (result: { status: string }) => void;
  refuse: (error: Error) => void;
}

const server = vi.hoisted(() => ({
  submit: (_sent: unknown): Promise<unknown> => Promise.resolve(),
  scores: (_args: unknown): unknown => undefined,
}));
vi.mock("convex/react", () => ({
  useMutation: () => server.submit,
  useQuery: (_name: string, args: unknown) => server.scores(args),
}));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const ANSWERS = ["saved", "not ready", "access is stale", "refused"] as const;
/** How often a rating is sent again while its turn is still being stored. */
const RETRIES = 4;
const STEPS = [
  "rate",
  "rate",
  ...ANSWERS,
  "time passes",
  "new access",
  "other widget",
  "identity goes missing",
  "other scenario",
  "reload",
] as const;

it("shows and keeps the last rating given, and always says how it ended", async () => {
  const report = await checkProperty(
    async (draw) => {
      let queue: Request[] = [];
      /** What the server holds for the first scenario's chat. */
      const stored = new Map<TurnScoreKey, Score>();
      server.submit = (sent) =>
        new Promise((answer, refuse) =>
          queue.push({ sent: sent as Request["sent"], answer, refuse }),
        );
      // Rated on an earlier visit.
      if (draw.choice(2) === 2) {
        const [key, turnId] = ["user_rating" as const, "turn"];
        stored.set(key, { key, turnId, value: -1, comment: "from before" });
      }
      const rows = () => [...stored.values()];
      server.scores = (args) => (args === "skip" ? undefined : rows());
      let props = {
        enabled: true,
        scenarioId: "s1" as string | undefined,
        accessVersion: 1,
        scoreKey: "user_rating" as TurnScoreKey,
      };
      let home = "s1";
      let asks = 0;
      const open = () => {
        const page = renderHook(
          (now: typeof props) =>
            useScenarioTurnRating({
              ...now,
              onStaleHostedAccess: () => (asks += 1),
            }),
          { initialProps: props },
        );
        act(() => page.result.current.observeChatSession("chat"));
        return page;
      };
      let page = open();
      const show = (next: Partial<typeof props>) =>
        act(async () => page.rerender((props = { ...props, ...next })));
      /** The last rating given in each widget, until its scenario is left. */
      const last = new Map<
        TurnScoreKey,
        { value: number; comment?: string; left?: boolean }
      >();
      /** Ratings whose access went stale, until sent again or replaced. */
      const waiting = new Set<TurnScoreKey>();
      /** "Not ready" answers in a row to the last rating in each widget. */
      const early = new Map<TurnScoreKey, number>();
      let staleAt: number | undefined;
      let clicks = 0;
      let checked = 0;
      const shown = () => page.result.current.getState("chat", "turn");

      const answer = async (how: (typeof ANSWERS)[number]) => {
        const request = queue.shift();
        if (!request) return;
        draw.saw(how);
        checked = Math.max(0, checked - 1);
        const { key, turnId, value, comment } = request.sent;
        if (how === "saved") {
          // No comment sent leaves the stored one alone, as the backend does.
          stored.set(key, {
            key,
            turnId,
            value,
            comment: comment ?? stored.get(key)?.comment,
          });
        }
        const before = asks;
        await act(async () => {
          if (how === "saved") request.answer({ status: "ok" });
          else if (how === "not ready") request.answer({ status: "not_ready" });
          else if (how === "refused") request.refuse(new Error("Down"));
          else
            request.refuse(new ConvexError({ code: "scenario_access_stale" }));
        });
        const current = last.get(key)?.value === value;
        if (!current || last.get(key)?.left) return;
        if (how === "access is stale") {
          early.delete(key);
          waiting.add(key);
          if (asks === before) return "asks for new access";
        }
        if (how === "not ready") early.set(key, (early.get(key) ?? 0) + 1);
        if (key !== props.scoreKey) return;
        const { status } = shown();
        staleAt =
          how === "access is stale" ? (staleAt ?? Date.now()) : undefined;
        if (staleAt === Date.now() && status !== "pending")
          return "waits for new access";
        if (how === "refused" && status !== "error")
          return "says at once that it failed";
        if (
          how === "not ready" &&
          early.get(key)! <= RETRIES &&
          status !== "pending"
        ) {
          return "keeps trying while the turn is being stored";
        }
      };

      const wrong = () => {
        for (; checked < queue.length; checked += 1) {
          const { sent } = queue[checked]!;
          const want = last.get(sent.key);
          if (sent.scenarioId !== props.scenarioId || want?.left)
            return "sends to the rating's own scenario";
          if (sent.accessVersion !== props.accessVersion)
            return "sends with the access it has now";
          if (sent.value !== want?.value)
            return "never sends a rating that was replaced";
        }
        const { getState } = page.result.current;
        if (
          getState("chat", "another turn").status !== "idle" ||
          getState("another chat", "turn").status !== "idle"
        ) {
          return "rates only the reply that was rated";
        }
        const state = shown();
        const want = last.get(props.scoreKey);
        const held = stored.get(props.scoreKey);
        if (want?.left) return;
        if (!want && !held)
          return state.status !== "idle" && "shows nothing for an unrated turn";
        if (state.status === "idle")
          return Boolean(props.scenarioId) && "a rating stays on screen";
        const value = want?.value ?? held?.value;
        if (state.value !== value)
          return "shows the last rating given in this widget";
        // The app never carries one chat into another scenario, as this does.
        if (want && home === "s1" && state.comment !== want.comment)
          return "keeps the comment until it is replaced";
        return (
          state.status === "submitted" &&
          held?.value !== value &&
          "says saved only once it is"
        );
      };

      try {
        for (let at = 0; at < 8; at += 1) {
          const step = draw.pick(STEPS);
          let broken: string | false | undefined;
          draw.note(step);
          if (step === "rate") {
            const comment = draw.pick([undefined, `because ${at}`, ""]);
            const key = props.scoreKey;
            const known = last.get(key) ?? stored.get(key);
            clicks += 1;
            // With no scenario there is nowhere to send it, so nothing changes.
            if (props.scenarioId) {
              last.set(key, {
                value: clicks,
                comment: comment ?? known?.comment,
              });
              waiting.delete(key);
              early.delete(key);
            }
            await act(async () =>
              page.result.current.submit({
                chatSessionId: "chat",
                turnId: "turn",
                value: clicks,
                comment,
              }),
            );
          } else if (step === "time passes") {
            const wait = draw.pick([400, 3_000, 20_000]);
            const before = asks;
            await act(
              async () => void (await vi.advanceTimersByTimeAsync(wait)),
            );
            if (asks > before && props.scenarioId && !waiting.size)
              return "asks for access only while a rating waits for it";
          } else if (step === "new access") {
            const hangs =
              waiting.has(props.scoreKey) && shown().status === "pending";
            // The same access can come back after the identity went missing.
            const same = !props.scenarioId && draw.choice(1) === 1;
            await show({
              scenarioId: home,
              accessVersion: props.accessVersion + (same ? 0 : 1),
            });
            const again = queue.some(({ sent }) => sent.key === props.scoreKey);
            if (hangs && !again) return "sends what waited once access is back";
            waiting.clear();
          } else if (step === "other widget") {
            await show({
              scoreKey:
                props.scoreKey === "user_rating" ? "user_thumb" : "user_rating",
            });
          } else if (step === "identity goes missing") {
            await show({ scenarioId: undefined });
          } else if (step === "other scenario") {
            if (home === "s2") continue;
            for (const rating of last.values()) rating.left = true;
            home = "s2";
            await show({
              scenarioId: home,
              accessVersion: props.accessVersion + 1,
            });
          } else if (step === "reload") {
            page.unmount();
            const before = asks;
            for (const { refuse } of queue)
              refuse(new ConvexError({ code: "scenario_access_stale" }));
            queue = [];
            checked = 0;
            last.clear();
            waiting.clear();
            early.clear();
            await vi.advanceTimersByTimeAsync(60_000);
            if (queue.length > 0 || asks > before)
              return "a page that is gone does nothing more";
            page = open();
          } else broken = await answer(step);
          draw.note(
            `shows ${JSON.stringify(shown())}, ${queue.length} on their way`,
          );
          broken ||= wrong();
          if (broken) return broken;
        }
        // From here the server takes everything, or never does.
        const end = draw.pick(ANSWERS);
        draw.note(`then every answer is: ${end}`);
        for (let at = 0; at < 14; at += 1) {
          while (queue.length > 0) {
            const broken = await answer(end);
            if (broken) return broken;
          }
          await act(
            async () => void (await vi.advanceTimersByTimeAsync(16_000)),
          );
        }
        const { status } = shown();
        if (status === "pending") return "never leaves a rating hanging";
        if (last.get(props.scoreKey)) draw.saw(`${end}: ends ${status}`);
        const before = asks;
        await act(
          async () => void (await vi.advanceTimersByTimeAsync(120_000)),
        );
        if (queue.length > 0 || asks > before) return "gives up in the end";
        return wrong();
      } finally {
        page.unmount();
      }
    },
    { runs: 1_000, seed: 1 },
  );
  for (const [label, least] of [
    ["saved: ends submitted", 50],
    ["access is stale: ends error", 50],
    ["not ready: ends error", 50],
    ["access is stale", 100],
  ] as const) {
    expect(report.saw[label], label).toBeGreaterThan(least);
  }
});
