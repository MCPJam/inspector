/**
 * The run page's per-run readers. A case opens runs and lets replies land in
 * any order, even when the fetch ignored its abort. Every render must show the
 * open run's answer or none, and the open run's answer must arrive.
 */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";

type Hold = (runId: string, body: unknown) => Promise<unknown>;
const api = vi.hoisted((): { hold: Hold } => ({
  hold: () => Promise.reject(new Error("No case is running")),
}));
vi.mock("@/lib/apis/eval-route-facts-api", async (original) => ({
  ...(await original<object>()),
  fetchEvalRunRouteFacts: ({ runId }: { runId: string }) =>
    api.hold(runId, { runId }),
}));
vi.mock("@/lib/apis/eval-stage-analytics-api", async (original) => ({
  ...(await original<object>()),
  fetchEvalRunStageAnalytics: ({ runId }: { runId: string }) =>
    api.hold(runId, { runId }),
}));
vi.mock("@/lib/apis/eval-run-iterations-api", async (original) => ({
  ...(await original<object>()),
  fetchEvalRunIterationChains: ({ runId }: { runId: string }) =>
    api.hold(runId, { items: [{ iterationId: runId, chain: {} }] }),
}));
vi.mock("@/lib/apis/eval-run-decision-summary-api", async (original) => ({
  ...(await original<object>()),
  fetchEvalRunDecisionSummary: ({ runId }: { runId: string }) =>
    api.hold(runId, {
      runId,
      diagnostics: { items: [], scannedIterations: 0, complete: true },
    }),
}));

import { evalDecisionSummaryStore } from "@/lib/evals/eval-decision-summary-store";
import { useEvalRunDecisionDetail } from "../use-eval-run-decision-summary";
import { useEvalRunIterationChains } from "../use-eval-run-iteration-chains";
import { useEvalRunRouteFacts } from "../use-eval-run-route-facts";
import { useEvalRunStageAnalytics } from "../use-eval-run-stage-analytics";

const RUNS = ["first", "second", "third"] as const;
const projectId = "project";
/** The run whose answer the reader shows. */
type Reader = (runId: string) => string | undefined;

const useChains: Reader = (_id) => {
  const run = { _id, status: "completed" };
  const { chains } = useEvalRunIterationChains({ projectId, run, enabled: true });
  return [...chains.keys()][0];
};
const useSummary: Reader = (runId) =>
  useEvalRunDecisionDetail({
    projectId,
    runId,
    enabled: true,
    revalidate: false,
  }).summary?.runId;
const useAnalytics: Reader = (runId) =>
  useEvalRunStageAnalytics({ projectId, runId }).document?.runId;
const useRouteFacts: Reader = (runId) =>
  useEvalRunRouteFacts({ projectId, runId }).document?.runId;

async function oneCase(draw: Draw, useReader: Reader) {
  const waiting: { runId: string; land: () => void }[] = [];
  api.hold = (runId, body) =>
    new Promise((resolve) =>
      waiting.push({ runId, land: () => resolve(body) }),
    );
  evalDecisionSummaryStore.reset();
  const seen: { open: string; shown: string | undefined }[] = [];
  let open: string = RUNS[0];
  const { rerender, unmount } = renderHook(() => {
    seen.push({ open, shown: useReader(open) });
  });
  const land = async (reply: { runId: string; land: () => void }) => {
    draw.note(`the reply for ${reply.runId} lands while ${open} is open`);
    if (reply.runId !== open) draw.saw("late reply");
    await act(async () => reply.land());
  };
  try {
    for (let step = 0; step < 4; step++) {
      const move = draw.choice(RUNS.length - 1 + waiting.length);
      if (move < RUNS.length) {
        open = RUNS[move];
        draw.note(`open ${open}`);
        await act(async () => rerender());
      } else await land(waiting.splice(move - RUNS.length, 1)[0]);
    }
    // Newest first, so every older reply is late.
    for (let next = waiting.pop(); next; next = waiting.pop()) await land(next);
    const wrong = seen.find(({ shown, open }) => shown && shown !== open);
    if (wrong)
      return `${wrong.shown}'s answer was shown while ${wrong.open} was open`;
    if (seen.at(-1)?.shown !== open) return `${open} never showed its answer`;
  } finally {
    unmount();
  }
}

async function check(useReader: Reader) {
  const report = await checkProperty((draw) => oneCase(draw, useReader), {
    everyCase: true,
    maxCases: 5_000,
  });
  expect(report.saw["late reply"]).toBeGreaterThan(300);
}

it("iteration chains belong to the open run", () => check(useChains), 60_000);
it("the decision summary belongs to the open run", () => check(useSummary), 60_000);

// Both keep the previous run's document for the one render before their effect
// clears it. Q-9716 tracks the fix; these turn red once it lands.
it.fails("stage analytics belong to the open run", () => check(useAnalytics), 60_000);
it.fails("route facts belong to the open run", () => check(useRouteFacts), 60_000);
