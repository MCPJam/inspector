/**
 * A web client turn's evidence after the reply: a picture when the page may
 * be captured, and a named reason, never a thrown error, when it can't.
 */
import { describe, expect, it, vi } from "vitest";
import type { PageDriver } from "../../../../utils/harness/real-ui/page-driver";
import type { RealUiPageModule } from "../../../../utils/harness/real-ui/page-module";
import { captureReplyEvidence } from "../capture";

const JPEG = { mediaType: "image/jpeg" as const, data: new Uint8Array([0xff, 0xd8]) };

function driver(screenshot?: () => Promise<typeof JPEG>): PageDriver {
  return { ...(screenshot ? { screenshot: vi.fn(screenshot) } : {}) } as unknown as PageDriver;
}
const module = (safe: boolean) => ({ id: "claude-web", captureSafe: vi.fn(async () => safe) }) as unknown as RealUiPageModule;

describe("captureReplyEvidence", () => {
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
