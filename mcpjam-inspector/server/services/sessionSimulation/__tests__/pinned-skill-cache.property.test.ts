import { checkProperty } from "@mcpjam/testing/property";
import { deferred, type Deferred } from "@mcpjam/testing/unit";
import { afterEach, expect, it, vi } from "vitest";
import {
  PinnedSkillIntegrityError,
  SwarmAgentError,
  type FetchedPinnedSkill,
} from "../../swarm-agent.js";
import {
  __clearPinnedSkillCacheForTest,
  __pinnedSkillCacheSizeForTest,
  PINNED_SKILL_CACHE_MAX,
  PINNED_SKILL_CACHE_TTL_MS,
  resolvePinnedSkillCached,
} from "../pinned-skill-cache.js";

afterEach(() => {
  __clearPinnedSkillCacheForTest();
  vi.useRealTimers();
});

const body = (contentHash: string) =>
  ({
    name: "s",
    description: "d",
    content: contentHash,
    contentHash,
  }) as FetchedPinnedSkill;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type Caller = {
  hash: string;
  leave: AbortController;
  left: boolean;
  got?: unknown;
};

it("fetches a body once for everyone who wants it, whatever each of them does", async () => {
  const lost: unknown[] = [];
  const onLost = (reason: unknown) => void lost.push(reason);
  process.on("unhandledRejection", onLost);
  try {
    const report = await checkProperty(
      async (draw) => {
        __clearPinnedSkillCacheForTest();
        lost.length = 0;
        const open = new Map<string, Deferred<FetchedPinnedSkill>>();
        const stored = new Set<string>();
        const callers: Caller[] = [];
        let twice = false;

        const ask = (hash: string, gone: boolean) => {
          const caller: Caller = {
            hash,
            leave: new AbortController(),
            left: gone,
          };
          if (gone) caller.leave.abort();
          callers.push(caller);
          resolvePinnedSkillCached({
            projectId: "p",
            contentHash: hash,
            signal: caller.leave.signal,
            retryDelaysMs: [],
            fetcher: () => {
              twice ||= open.has(hash) || stored.has(hash);
              open.set(hash, deferred<FetchedPinnedSkill>());
              return open.get(hash)!.promise;
            },
          }).then(
            (value) => void (caller.got = value.contentHash),
            (error: Error) => void (caller.got = error.name),
          );
        };

        for (let left = draw.choice(8); left > 0; left -= 1) {
          const step = draw.pick([
            "ask",
            "ask, already stopped",
            "stop a run",
            "answer",
            "fail",
          ]);
          const hash = draw.pick(["a", "b"]);
          draw.note(`${step} ${hash}`);
          if (step.startsWith("ask")) ask(hash, step !== "ask");
          if (step === "stop a run") {
            const caller = callers.find(
              (one) => !one.left && one.got === undefined,
            );
            caller?.leave.abort();
            if (caller) caller.left = true;
          }
          const fetching = open.get(hash);
          if (step === "answer" && fetching) {
            fetching.resolve(body(hash));
            stored.add(hash);
          }
          if (step === "fail" && fetching) {
            fetching.reject(new SwarmAgentError(404, "", "gone"));
            draw.saw("failed");
          }
          if (step === "answer" || step === "fail") open.delete(hash);
          await settle();
          if (twice)
            return "asks for a body once at a time, and never again once stored";
          for (const { hash: wanted, left, got } of callers) {
            if (
              left
                ? got !== "AbortError" && got !== wanted
                : got === "AbortError"
            ) {
              return "only the stopped run stops waiting";
            }
            if (!left && got === undefined && !open.has(wanted)) {
              return "everyone still waiting hears the answer";
            }
          }
          if (lost.length)
            return "a failure nobody waits for is not an unhandled one";
          if (__pinnedSkillCacheSizeForTest() !== stored.size) {
            return "stores what arrived and never a failure";
          }
        }
      },
      { runs: 2_000, seed: 1 },
    );
    expect(report.saw.failed).toBeGreaterThan(200);
  } finally {
    process.off("unhandledRejection", onLost);
  }
});

it("keeps the most recently used bodies, for 15 minutes", async () => {
  vi.useFakeTimers();
  let fetched: string[] = [];
  const read = (hash: string) =>
    resolvePinnedSkillCached({
      projectId: "p",
      contentHash: hash,
      fetcher: async () => {
        fetched.push(hash);
        return body(hash);
      },
    });
  for (let at = 0; at < PINNED_SKILL_CACHE_MAX; at++) await read(`h${at}`);
  await read("h0");
  await read("one more");
  expect(__pinnedSkillCacheSizeForTest()).toBe(PINNED_SKILL_CACHE_MAX);
  fetched = [];
  await read("h0");
  await read("h2");
  expect(fetched).toEqual([]);
  await read("h1");
  expect(fetched).toEqual(["h1"]);

  vi.advanceTimersByTime(PINNED_SKILL_CACHE_TTL_MS - 1);
  await read("h0");
  expect(fetched).toEqual(["h1"]);
  vi.advanceTimersByTime(1);
  await read("h0");
  expect(fetched).toEqual(["h1", "h0"]);
});

it("keeps every project's, server's and skill's body apart", async () => {
  const names = ["1", "2"];
  await checkProperty(
    async (draw) => {
      __clearPinnedSkillCacheForTest();
      const pick = () => ({
        projectId: draw.pick(names),
        contentHash: "same",
        aggregateHash: draw.pick([undefined, ...names]),
        serverSkill: draw.pick([
          undefined,
          ...names.flatMap((serverId) =>
            names.map((skillUri) => ({ serverId, skillUri })),
          ),
        ]),
      });
      const [first, second] = [pick(), pick()];
      const stored = await resolvePinnedSkillCached({
        ...first,
        fetcher: async () => body("first"),
      });
      const read = await resolvePinnedSkillCached({
        ...second,
        fetcher: async () => body("second"),
      });
      draw.note(JSON.stringify([first, second]));
      const same = JSON.stringify(first) === JSON.stringify(second);
      if ((read === stored) !== same) return "shares only the very same body";
    },
    { everyCase: true, maxCases: 1_000 },
  );
});

it("tries again only when another try can help", async () => {
  const tries = async (error: unknown) => {
    let count = 0;
    await resolvePinnedSkillCached({
      projectId: "p",
      contentHash: "h",
      retryDelaysMs: [0, 0],
      fetcher: () => {
        count += 1;
        return Promise.reject(error);
      },
    }).catch(() => undefined);
    return count;
  };
  for (const status of [500, 503]) {
    expect(await tries(new SwarmAgentError(status, "", "down"))).toBe(3);
  }
  expect(await tries(new TypeError("fetch failed"))).toBe(3);
  expect(await tries(new SwarmAgentError(404, "", "gone"))).toBe(1);
  expect(await tries(new PinnedSkillIntegrityError("changed"))).toBe(1);
  expect(await tries(new DOMException("Aborted", "AbortError"))).toBe(1);
  const aborted = Object.assign(new Error("Aborted"), { name: "AbortError" });
  expect(await tries(aborted)).toBe(1);
});

it("waits its turn before each new try", async () => {
  vi.useFakeTimers({ now: 0 });
  const triedAt: number[] = [];
  const read = resolvePinnedSkillCached({
    projectId: "p",
    contentHash: "h",
    retryDelaysMs: [1_000, 5_000],
    fetcher: async () => {
      triedAt.push(Date.now());
      if (triedAt.length < 3) throw new TypeError("fetch failed");
      return body("h");
    },
  });
  await vi.runAllTimersAsync();
  expect((await read).contentHash).toBe("h");
  expect(triedAt).toEqual([0, 1_000, 6_000]);
});
