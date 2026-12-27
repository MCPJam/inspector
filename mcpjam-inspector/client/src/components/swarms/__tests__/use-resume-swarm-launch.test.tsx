import { checkProperty, type Property } from "@mcpjam/testing/property";
import { deferred, type Deferred } from "@mcpjam/testing/unit";
import { act, cleanup, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LaunchJourneyRunError, LaunchSwarmRunError } from "@/lib/swarm-api";
import { useResumeSwarmLaunch } from "../use-resume-swarm-launch";

type Resumed = { projectId: string; swarmRunId: string };
const server = vi.hoisted(() => ({
  resume: (_: Resumed) => Promise.resolve(),
}));
vi.mock("@/lib/swarm-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/swarm-api")>()),
  resumeSwarmRun: (args: Resumed) => server.resume(args),
}));

const refusal = (limitDialogRaised: boolean) =>
  new LaunchSwarmRunError(
    new LaunchJourneyRunError(403, "Not yours.", limitDialogRaised),
  );
const ANSWERS = {
  resumed: undefined,
  refused: refusal(false),
  "over a limit": refusal(true),
  offline: new TypeError("Failed to fetch"),
};
const FAILED = "Couldn't resume the launch. Try again.";

const PAGES = {
  "the launch": ["p", "A"],
  "no launch": ["p", null],
  "no project": [null, "A"],
} as const;

/**
 * One page, which is about one launch for as long as it is open:
 * swarm-resume-page.test.tsx checks that another run gets a page of its own.
 */
const resumesOnce: Property = async (draw) => {
  const asked: Resumed[] = [];
  let open: Deferred | undefined;
  let twice = false;
  server.resume = (args) => {
    asked.push(args);
    twice ||= open !== undefined;
    open = deferred();
    return open.promise;
  };
  let page = draw.pick(Object.keys(PAGES) as (keyof typeof PAGES)[]);
  draw.note(`the page has ${page}`);
  const view = renderHook(
    ({ at }: { at: keyof typeof PAGES }) => useResumeSwarmLaunch(...PAGES[at]),
    { initialProps: { at: page } },
  );
  let line: string | null = null;
  try {
    for (let left = draw.choice(6); left > 0; left -= 1) {
      const step = draw.pick(["click", "click twice", "answer", "load"]);
      const before = asked.length;
      const click = step.startsWith("click");
      const sends = click && page === "the launch" && !open;
      if (click) {
        draw.note(`${step}`);
        if (page !== "the launch") draw.saw("nothing to resume");
        if (open) draw.saw("clicked while waiting");
        await act(async () => {
          void view.result.current.resume();
          if (step === "click twice") void view.result.current.resume();
        });
        if (sends) line = null;
      }
      if (step === "load" && page !== "the launch") {
        page = "the launch";
        draw.note("the launch loads");
        view.rerender({ at: page });
      }
      if (step === "answer" && open) {
        const answer = draw.pick(
          Object.keys(ANSWERS) as (keyof typeof ANSWERS)[],
        );
        draw.note(`answer: ${answer}`);
        draw.saw(answer);
        const request = open;
        open = undefined;
        await act(async () =>
          ANSWERS[answer] ? request.reject(ANSWERS[answer]) : request.resolve(),
        );
        line = answer === "refused" || answer === "offline" ? FAILED : null;
      }
      const { resuming, error } = view.result.current;
      if (twice) return "never sends a second request while one is open";
      if (asked.length !== before + (sends ? 1 : 0))
        return "a click sends one request, and only for a launch it was given";
      if (asked.some((a) => a.projectId !== "p" || a.swarmRunId !== "A"))
        return "asks for its own launch";
      if (resuming !== (open !== undefined))
        return "busy exactly while its request is open";
      if (error !== line) return "says how the last request ended";
    }
  } finally {
    cleanup();
  }
};

it("sends one request at a time, stays busy until it answers, and says how it ended", async () => {
  const report = await checkProperty(resumesOnce, { runs: 3_000, seed: 1 });
  for (const reached of [
    ...Object.keys(ANSWERS),
    "clicked while waiting",
    "nothing to resume",
  ]) {
    expect(report.saw[reached], reached).toBeGreaterThan(50);
  }
});
