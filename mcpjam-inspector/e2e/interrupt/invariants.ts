/** What must be true of the screen after an interruption. */
import type { Page } from "@playwright/test";
import { ALPHA, BETA, PROJECTS } from "./data";

export type Project = (typeof PROJECTS)[number];

export const DRAFT = "unsent draft";
export const COMPOSER = "Try a prompt that could call your tools...";

/** Text a person should never be shown: stacks, internals, raw payloads. */
const RAW_ERROR =
  /An error occurred:|\b(TypeError|ReferenceError|SyntaxError|ZodError|AbortError)\b|\[object Object\]|\bECONN\w+|\n\s+at \S+ \(\S+:\d+:\d+\)|Failed to fetch|signal is aborted|\{\s*"(error|code|message)"\s*:|\{\s*"success"\s*:\s*false\b/;

export const otherThan = (project: Project) =>
  project === ALPHA ? BETA : ALPHA;

export type Expected = {
  /** The project the person should be looking at. */
  project: Project;
  /** Text of the answer to what they sent, and whose project sent it. */
  answer?: { text: string; from: Project; storedIn?: string[] };
  /** They were warned before the draft was discarded. */
  warned?: boolean;
};

export async function violations(
  page: Page,
  expected: Expected,
): Promise<string[]> {
  const found: string[] = [];
  const { project, answer, warned } = expected;
  const other = otherThan(project);

  const path = new URL(page.url()).pathname;
  const context = await page
    .getByRole("button", { name: /^Switch context:/ })
    .getAttribute("aria-label");
  if (!path.startsWith(`/p/${project.id}/`) || !context?.endsWith(project.name))
    found.push(`url: ${path} does not match the screen (${context})`);

  // Only the Playground has the composer, the draft and the answer.
  const composer = page.getByPlaceholder(COMPOSER);
  const onPlayground = (await composer.count()) > 0;
  if (path.endsWith("/playground") !== onPlayground)
    found.push(`url: ${path} is not the screen shown`);

  for (const dialog of await page.getByRole("dialog").all()) {
    // The project switcher lists every project on purpose.
    const name = await dialog.getAttribute("aria-label");
    if (name === "Switch project or organization") continue;
    const text = await dialog.innerText();
    if (
      [other.name, other.serverName, other.tool].some((s) => text.includes(s))
    )
      found.push(`dialog: one of ${other.name} is open on ${project.name}`);
  }

  const body = await page.locator("body").innerText();
  const raw = body.match(RAW_ERROR);
  if (raw) found.push(`raw-error: ${raw[0]}`);

  if (answer?.storedIn?.some((id) => id !== answer.from.id))
    found.push("destination: the answer is stored in another project");

  if (answer) {
    const here = (await page.getByRole("main").first().innerText()).includes(
      answer.text,
    );
    if (here && project !== answer.from)
      found.push(
        `destination: ${answer.from.name}'s answer is on ${project.name}`,
      );
    else if (!here && project === answer.from && onPlayground)
      found.push(`destination: the answer is missing on ${project.name}`);
  }

  if (onPlayground && !warned) {
    const value = await composer.inputValue();
    if (value !== DRAFT)
      found.push(`draft: lost without a warning ("${value}")`);
  }
  return found;
}

/** Every chat turn handed to the backend: whose project, and with what. */
export const keptTurns = (
  stored: { projectId: string; turn: string }[],
  answer: string | undefined,
) =>
  stored.map(({ projectId, turn }) => {
    const slug = PROJECTS.find((p) => p.id === projectId)?.slug ?? projectId;
    return `${slug}: ${answer && turn.includes(answer) ? "with" : "without"} the answer`;
  });

/** Requests that act for the person, as the page sends and finishes them. */
export function countActions(page: Page, url: RegExp) {
  let sent = 0;
  let settled = 0;
  const done = (r: { url(): string }) => void (url.test(r.url()) && settled++);
  page.on("request", (r) => void (url.test(r.url()) && sent++));
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return { sent: () => sent, settled: () => settled };
}
