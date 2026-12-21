/**
 * Runs are compared by the client page they drew (`CLIENT_PAGE_VERSION`), so
 * the version must change whenever that page does. This test records the run
 * page's accessibility snapshot for a fixture session, and each run surface's
 * run-only tools, with the version they were recorded at, and fails when
 * either changes while the version stays.
 *
 * After a deliberate change, bump CLIENT_PAGE_VERSION in
 * `shared/client-page-version.ts`, then run this file with
 * RECORD_CLIENT_PAGE=1 to record the page at the new version. Recording
 * refuses a changed page under the version it was recorded at.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { CLIENT_PAGE_VERSION } from "../../../../shared/client-page-version";
import { modelToolPolicy } from "../../../../shared/client-presentation/model-tools";
import { resolveClientPresentation } from "../../../../shared/client-presentation/resolve";
import { isChromiumInstalled } from "../../mcp-app-browser-harness";
import { appDocumentHtml, openRunPage, SEAT_MAP_APP } from "./client-page-fixture";

const CHROMIUM_AVAILABLE = await isChromiumInstalled();
const FIXTURE = fileURLToPath(
  new URL("./__fixtures__/client-page-version.json", import.meta.url),
);

interface PageRecord {
  runOnlyTools: { evals: string[]; swarms: string[] };
  /** The run page's accessibility snapshot, a line each. */
  page: string[];
}
type Recorded = PageRecord & { version: string };

const BUMP =
  "The run's client page or a run's own tools changed. Bump CLIENT_PAGE_VERSION in shared/client-page-version.ts, then rerun this test with RECORD_CLIENT_PAGE=1.";

function read(): Recorded | undefined {
  return existsSync(FIXTURE)
    ? (JSON.parse(readFileSync(FIXTURE, "utf8")) as Recorded)
    : undefined;
}

describe.skipIf(!CHROMIUM_AVAILABLE)("CLIENT_PAGE_VERSION", () => {
  it("is bumped whenever the page an agent sees, or the tools a run offers its model, change", async () => {
    const { page, harness } = await openRunPage({
      appHtml: await appDocumentHtml(SEAT_MAP_APP),
      clientPage: {
        client: { hostContext: resolveClientPresentation({}, "swarms").hostContext },
      },
    });
    try {
      const current: PageRecord = {
        runOnlyTools: {
          evals: [...modelToolPolicy("evals").runOnly],
          swarms: [...modelToolPolicy("swarms").runOnly],
        },
        page: (await page.locator("body").ariaSnapshot()).split("\n"),
      };
      const recorded = read();
      const changed =
        !recorded ||
        !isDeepStrictEqual(current, {
          runOnlyTools: recorded.runOnlyTools,
          page: recorded.page,
        });
      if (process.env.RECORD_CLIENT_PAGE) {
        if (changed && recorded?.version === CLIENT_PAGE_VERSION) throw new Error(BUMP);
        const next: Recorded = { version: CLIENT_PAGE_VERSION, ...current };
        writeFileSync(FIXTURE, `${JSON.stringify(next, null, 2)}\n`);
        return;
      }
      expect(recorded, `Nothing is recorded yet. ${BUMP}`).toBeDefined();
      expect(current, BUMP).toEqual({
        runOnlyTools: recorded?.runOnlyTools,
        page: recorded?.page,
      });
      expect(
        recorded?.version,
        "CLIENT_PAGE_VERSION changed: rerun this test with RECORD_CLIENT_PAGE=1 to record the page at it.",
      ).toBe(CLIENT_PAGE_VERSION);
    } finally {
      await harness.dispose();
    }
  }, 60_000);
});
