/**
 * One interactive element the caller can address, in the SAME vocabulary
 * `runScriptedStep` accepts.
 *
 * The point is that a snapshot is ACTIONABLE, not merely descriptive: an
 * agent reads `{role: {role: "button", name: "Submit"}}` here and posts it
 * straight back as a step target. A snapshot that described the DOM in some
 * other vocabulary would still leave the caller guessing which locator this
 * harness would accept.
 */
export interface SnapshotElement {
  /**
   * `exact` is always TRUE on a generated target, and that is load-bearing:
   * Playwright's `getByRole` name matching is substring and case-insensitive
   * by default, so a widget with `Save` and `Save as` buttons would emit two
   * unambiguous-looking targets, and posting `{ name: "Save" }` back would
   * match both and fail the step with a strict-mode violation. The names here
   * come from the ARIA tree and are already complete, so exact matching is
   * both correct and what makes them usable.
   */
  role?: { role: string; name?: string; exact?: boolean };
  testId?: string;
  /** Visible text, when neither an accessible name nor a test id is available. */
  text?: string;
  /**
   * Which occurrence this is, when a `(role, name)` pair repeats. Present
   * exactly when `ambiguous` is — a target the caller must disambiguate is
   * given the means to do it in the same object.
   */
  nth?: number;
  /** True when more than one element matched — use `nth` to disambiguate. */
  ambiguous?: true;
}

/**
 * A text view of the mounted widget, for callers that cannot see pixels.
 *
 * WHY THIS EXISTS. Every other way to drive a widget here is COORDINATE-based
 * (`executeAction` takes `[x, y]`), which silently assumes a multimodal
 * caller: a text-only model can be handed a screenshot and still have nothing
 * to click. Chrome DevTools MCP hit the same wall and solved it the same way —
 * pair the pixels with an accessibility tree carrying addressable handles.
 * Without this, half the agents that could debug an MCP App cannot reach it.
 */
export interface WidgetSnapshot {
  mode: "a11y";
  /** Playwright ARIA snapshot (YAML-ish) of the widget frame. */
  tree: string;
  /** Interactive elements, ready to use as `runScriptedStep` targets. */
  elements: SnapshotElement[];
  /** The tree hit the character ceiling and was clipped. */
  truncated?: true;
  capturedAt: number;
  /** `"no_rendered_widget"` when nothing is mounted. */
  note?: string;
}

/**
 * Ceiling on a captured tree.
 *
 * A snapshot is handed to a model, so its cost is tokens. A deeply nested
 * widget can produce an enormous tree, and an unbounded one would blow the
 * caller's context on the one call that was supposed to make the widget
 * legible.
 */
export const SNAPSHOT_MAX_CHARS = 32_000;
/** How many addressable elements to list. Beyond this the tree is the answer. */
const SNAPSHOT_MAX_ELEMENTS = 100;
/** Roles worth listing: the ones a scripted step can actually act on. */
const SNAPSHOT_INTERACTIVE_ROLES = [
  "button",
  "link",
  "textbox",
  "checkbox",
  "radio",
  "combobox",
  "slider",
  "switch",
  "tab",
  "menuitem",
  "option",
  "searchbox",
  "spinbutton",
] as const;

/** Per-element attribute lookup budget while enriching a snapshot. */
export const SNAPSHOT_ATTRIBUTE_TIMEOUT_MS = 1_000;

/**
 * Pull addressable `(role, name)` pairs out of a Playwright ARIA snapshot.
 *
 * The snapshot is line-oriented YAML-ish: `- button "Submit"`, `- textbox`,
 * `- link "Docs" [ref=e3]`. Only the roles a scripted step can act on are
 * listed, because a target the caller cannot use is noise they still pay
 * tokens for.
 *
 * A `(role, name)` pair seen more than once is marked `ambiguous` on EVERY
 * occurrence — including the first, which only the second sighting proves —
 * so a caller knows to add `nth` before using it rather than discovering the
 * collision when the step fails.
 */
export function parseSnapshotElements(tree: string): SnapshotElement[] {
  const roles = new Set<string>(SNAPSHOT_INTERACTIVE_ROLES);
  const elements: SnapshotElement[] = [];
  const counts = new Map<string, number>();
  for (const line of tree.split("\n")) {
    if (elements.length >= SNAPSHOT_MAX_ELEMENTS) break;
    // `- <role>` optionally followed by a quoted accessible name. Anything
    // after (refs, state flags like `[checked]`) is deliberately ignored.
    const match = /^\s*-\s+([a-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?/.exec(line);
    if (!match) continue;
    const role = match[1]!;
    if (!roles.has(role)) continue;
    const name = match[2] ? match[2].replace(/\\(["\\])/g, "$1") : undefined;
    const key = `${role}\u0000${name ?? ""}`;
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    elements.push({
      role: { role, ...(name ? { name, exact: true } : {}) },
      // Carried on every element and only KEPT below for the ambiguous ones —
      // an unambiguous target reads cleaner without it, and `nth` on a unique
      // match adds nothing.
      nth: occurrence,
    });
  }
  for (const element of elements) {
    const key = `${element.role!.role}\u0000${element.role!.name ?? ""}`;
    if ((counts.get(key) ?? 0) > 1) element.ambiguous = true;
    else delete element.nth;
  }
  return elements;
}
