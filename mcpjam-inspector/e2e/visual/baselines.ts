// Baselines that later changes to a page must keep: its accessibility tree and
// the turn request its composer sends, committed beside the spec. They run in
// `npm run test:visual:app`; after its build steps, `playwright test --config
// playwright.visual.config.ts playground-turn study-page run-page` runs just
// these. Regenerate with `--update-snapshots` when a change is intended.
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

// The ids a page makes up for each send: the chat, its messages and the
// request's own ids. Everything else in the body comes from the fixture.
const generatedIds = z.object({
  id: z.string(),
  chatSessionId: z.string().optional(),
  harnessStartupRequestId: z.string().optional(),
  hostedTaskOwnerRequestId: z.string().optional(),
  messages: z.array(z.object({ id: z.string() })),
});
const TIMESTAMP_KEY = /(?:At|Ms)$/;

/**
 * Type `prompt` into the composer, press Enter and return the JSON body of
 * the chat turn the page starts with a POST to `path`.
 */
export async function sendPrompt(
  page: Page,
  composerName: string,
  prompt: string,
  path: string,
): Promise<unknown> {
  const composer = page.getByRole("textbox", { name: composerName });
  await expect(composer).toBeEditable();
  await composer.fill(prompt);
  const turn = page.waitForRequest(
    (request) =>
      request.method() === "POST" && new URL(request.url()).pathname === path,
  );
  await composer.press("Enter");
  return (await turn).postDataJSON();
}

/**
 * The body as a stable fixture: each generated id becomes `<id-N>` in order of
 * first use, so ids that must match still do, and timestamps become
 * `<timestamp>`.
 */
function normalizeTurnRequest(body: unknown): string {
  const ids = generatedIds.parse(body);
  const generated = new Set([
    ids.id,
    ids.chatSessionId,
    ids.harnessStartupRequestId,
    ids.hostedTaskOwnerRequestId,
    ...ids.messages.map((message) => message.id),
  ]);
  const names = new Map<string, string>();
  const json = JSON.stringify(
    body,
    (key, value: unknown) => {
      if (typeof value === "string" && generated.has(value)) {
        if (!names.has(value)) names.set(value, `<id-${names.size + 1}>`);
        return names.get(value);
      }
      if (typeof value === "number" && TIMESTAMP_KEY.test(key))
        return "<timestamp>";
      return value;
    },
    2,
  );
  return `${json}\n`;
}

function expectFixture(actual: string, name: string) {
  // Text reads the same on every platform, so one file serves them all.
  test.info().snapshotSuffix = "";
  expect(actual).toMatchSnapshot(name);
}

/** Compare a turn request with the committed `<name>-turn` fixture. */
export function expectTurnBaseline(body: unknown, name: string) {
  expectFixture(normalizeTurnRequest(body), `${name}-turn.json`);
}

/**
 * Compare the page's accessibility tree with the committed `<screen>-aria`
 * fixture. The whole text is compared, so an added control fails as a changed
 * one does.
 */
export async function expectAriaBaseline(page: Page, screen: string) {
  expectFixture(
    await page.locator("body").ariaSnapshot(),
    `${screen}-aria.yml`,
  );
}
