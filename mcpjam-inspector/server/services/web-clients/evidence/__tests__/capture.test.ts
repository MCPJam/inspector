/**
 * A web client turn's evidence after the reply: a picture when the page may
 * be captured, taken once the page's App has drawn, and a named reason,
 * never a thrown error, when it can't.
 *
 * Evidence: fixture (a recorded claude.ai tree), not a live vendor.
 */
import { describe, expect, it, vi } from "vitest";
import { claudeWebPageModule } from "../../../../utils/harness/real-ui/claude-web";
import { pollUntil, type PageDriver } from "../../../../utils/harness/real-ui/page-driver";
import { CLAUDE_APP_TREE } from "../../../../utils/harness/real-ui/__tests__/claude-app-tree.fixture";
import type { RealUiPageModule } from "../../../../utils/harness/real-ui/page-module";
import { captureReplyEvidence } from "../capture";
import { appsShown } from "../../vendor-app-wait";

const JPEG = { mediaType: "image/jpeg" as const, data: new Uint8Array([0xff, 0xd8]) };

function driver(screenshot?: () => Promise<typeof JPEG>): PageDriver {
  return { ...(screenshot ? { screenshot: vi.fn(screenshot) } : {}) } as unknown as PageDriver;
}
const module = (safe: boolean) => ({ id: "claude-web", captureSafe: vi.fn(async () => safe) }) as unknown as RealUiPageModule;

/** The card claude.ai shows with the reply, before it loads the App into it. */
const LOADING = CLAUDE_APP_TREE.replace(/\n {8}- main \[ref=f14e2\]:[\s\S]*?(?=\n  - paragraph)/, "");
const NO_APP = `- main [ref=e1]:\n  - paragraph [ref=e2]: Hello`;

/** A claude.ai page whose tree reads as `trees` in turn, the last one from then on. */
function appPage(trees: string[]) {
  let reads = 0;
  const shotAfterReads: number[] = [];
  const page = {
    waitFor: pollUntil,
    accessibilityTree: vi.fn(async () => trees[Math.min(reads++, trees.length - 1)]!),
    screenshot: vi.fn(async () => {
      shotAfterReads.push(reads);
      return JPEG;
    }),
  } as unknown as PageDriver;
  const apps = { ...module(true), appFrames: claudeWebPageModule.appFrames } as RealUiPageModule;
  return { page, apps, shotAfterReads };
}

describe("captureReplyEvidence", () => {
  it("waits for the App claude.ai is still loading into its card, then takes the picture", async () => {
    const { page, apps, shotAfterReads } = appPage([LOADING, LOADING, CLAUDE_APP_TREE]);
    const evidence = await captureReplyEvidence({ driver: page, module: apps, appSettleMs: 0 });
    expect(shotAfterReads).toEqual([3]);
    expect(evidence).toEqual({
      captures: [expect.objectContaining({ label: "The vendor's page after the reply" })],
      unavailable: [],
    });
  });

  it("takes the picture anyway when the App never draws, and says so", async () => {
    const { page, apps } = appPage([LOADING]);
    const evidence = await captureReplyEvidence({ driver: page, module: apps, appWaitMs: 300 });
    expect(evidence.unavailable).toEqual([]);
    expect(evidence.captures).toEqual([expect.objectContaining({ label: expect.stringMatching(/App hadn't drawn/) })]);
  });

  it("waits for an App the turn's tool declared, even before claude.ai puts its frame on the page", async () => {
    const { page, apps, shotAfterReads } = appPage([NO_APP, NO_APP, LOADING, CLAUDE_APP_TREE]);
    const evidence = await captureReplyEvidence({ driver: page, module: apps, expectApp: () => true, appSettleMs: 0 });
    expect(shotAfterReads).toEqual([4]);
    expect(evidence.captures).toEqual([expect.objectContaining({ label: "The vendor's page after the reply" })]);
  });

  it("in a continued chat, waits for this turn's App, never an earlier turn's drawn one", async () => {
    const { page, apps } = appPage([CLAUDE_APP_TREE]);
    expect(await appsShown(page, apps)).toBe(1);
    const evidence = await captureReplyEvidence({
      driver: page,
      module: apps,
      expectApp: () => true,
      appsBefore: 1,
      appWaitMs: 300,
    });
    expect(evidence.captures).toEqual([expect.objectContaining({ label: expect.stringMatching(/App hadn't drawn/) })]);
  });

  it("lets a drawn App finish animating in before the picture", async () => {
    const { page, apps } = appPage([CLAUDE_APP_TREE]);
    const started = Date.now();
    await captureReplyEvidence({ driver: page, module: apps, appSettleMs: 250 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
    expect(page.screenshot).toHaveBeenCalledTimes(1);
  });

  it("says the App hadn't drawn when the turn's App never appears in time", async () => {
    const { page, apps } = appPage([NO_APP]);
    const evidence = await captureReplyEvidence({ driver: page, module: apps, expectApp: () => true, appWaitMs: 300 });
    expect(evidence.unavailable).toEqual([]);
    expect(evidence.captures).toEqual([expect.objectContaining({ label: expect.stringMatching(/App hadn't drawn/) })]);
  });

  it("doesn't wait on a page with no App card, or on a vendor whose Apps it can't find", async () => {
    const { page, apps } = appPage([NO_APP]);
    expect((await captureReplyEvidence({ driver: page, module: apps })).captures).toHaveLength(1);
    expect(page.accessibilityTree).toHaveBeenCalledTimes(1);
    const noApps = appPage([LOADING]);
    expect((await captureReplyEvidence({ driver: noApps.page, module: module(true) })).captures).toHaveLength(1);
    expect(noApps.page.accessibilityTree).not.toHaveBeenCalled();
  });

  it("keeps no picture when the run is stopped while the App loads", async () => {
    const { page, apps } = appPage([LOADING]);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const evidence = await captureReplyEvidence({ driver: page, module: apps, signal: stop.signal, appWaitMs: 5_000 });
    expect(evidence.unavailable).toEqual([expect.stringMatching(/stopped/)]);
    expect(page.screenshot).not.toHaveBeenCalled();
  });

  it("takes one picture of a page that may be captured", async () => {
    const evidence = await captureReplyEvidence({ driver: driver(async () => JPEG), module: module(true) });
    expect(evidence.unavailable).toEqual([]);
    expect(evidence.captures).toEqual([expect.objectContaining({ screenshot: JPEG, label: expect.any(String) })]);
  });

  it("names why there is no picture, and never throws", async () => {
    const cases = [
      { driver: driver(), module: module(true), reason: /can't capture/ },
      { driver: driver(async () => JPEG), module: module(false), reason: /sign-in, a check or a dialog/ },
      {
        driver: driver(async () => {
          throw new Error("target closed");
        }),
        module: module(true),
        reason: /couldn't be captured/,
      },
    ];
    for (const each of cases) {
      const evidence = await captureReplyEvidence({ driver: each.driver, module: each.module });
      expect(evidence.captures).toEqual([]);
      expect(evidence.unavailable).toEqual([expect.stringMatching(each.reason)]);
    }
  });

  it("drops a picture when a dialog or a sign-in shows up while it is taken", async () => {
    const turnsUnsafe = module(true);
    vi.mocked(turnsUnsafe.captureSafe).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const shoot = driver(async () => JPEG);
    const evidence = await captureReplyEvidence({ driver: shoot, module: turnsUnsafe });
    expect(shoot.screenshot).toHaveBeenCalledTimes(1);
    expect(turnsUnsafe.captureSafe).toHaveBeenCalledTimes(2);
    expect(evidence).toEqual({ captures: [], unavailable: [expect.stringMatching(/sign-in, a check or a dialog/)] });
  });

  it("keeps no picture once the run is stopped, and takes none after", async () => {
    const stop = new AbortController();
    stop.abort();
    const shoot = driver(async () => JPEG);
    const evidence = await captureReplyEvidence({ driver: shoot, module: module(true), signal: stop.signal });
    expect(evidence.unavailable).toEqual([expect.stringMatching(/stopped/)]);
    expect(shoot.screenshot).not.toHaveBeenCalled();
  });
});
