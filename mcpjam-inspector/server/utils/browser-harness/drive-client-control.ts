import type { Page } from "playwright";
import { isDeepStrictEqual } from "node:util";
import type {
  RunClientControl,
  RunClientControlView,
} from "@/shared/run-client-control";

type SavedAnswer = {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, string | number | boolean | string[]>;
};

export type ScriptedClientAction =
  | { control: Extract<RunClientControl, { kind: "question" }>; expected: SavedAnswer }
  | { control: Extract<RunClientControl, { kind: "approval" }>; expected: boolean };

type ControlPage = typeof globalThis & {
  __mcpjamClientControls: RunClientControlView;
};

const browserTimeout = 5_000;

function fieldSelector(name: string): string {
  // Escape each character for an exact CSS attribute match. Names come from MCP.
  const escaped = Array.from(name, (char) => "\\" + char.codePointAt(0)?.toString(16) + " ").join("");
  return `[id="elicitation-field-${escaped}"]`;
}

async function fillQuestion(page: Page, content: SavedAnswer["content"], signal?: AbortSignal) {
  const fields = await page.evaluate(() =>
    (globalThis as ControlPage).__mcpjamClientControls.questionFields(),
  );
  const values = content ?? {};
  for (const field of fields) {
    signal?.throwIfAborted();
    if (!Object.hasOwn(values, field.name)) continue;
    const value = values[field.name];
    const input = page.locator(fieldSelector(field.name));
    const options = field.options ?? [];
    if (field.kind === "enum") {
      const optionIndex = options.findIndex((option) => option.value === value);
      if (optionIndex < 0) throw new Error("A saved reply references an unavailable option.");
      await input.click({ timeout: browserTimeout });
      signal?.throwIfAborted();
      await page.getByRole("option").nth(optionIndex).click({ timeout: browserTimeout });
    } else if (field.kind === "multi-enum" && Array.isArray(value)) {
      // The form records selection order, including for defaults already checked.
      for (const option of options) {
        signal?.throwIfAborted();
        await page.locator(fieldSelector(`${field.name}-${option.value}`))
          .setChecked(false, { timeout: browserTimeout });
      }
      for (const selected of value) {
        signal?.throwIfAborted();
        await page.locator(fieldSelector(`${field.name}-${selected}`))
          .setChecked(true, { timeout: browserTimeout });
      }
    } else if (field.kind === "boolean" && typeof value === "boolean") {
      // An untouched optional checkbox sends no answer. Toggle it to record false.
      if (!value && !(await input.isChecked({ timeout: browserTimeout }))) {
        signal?.throwIfAborted();
        await input.check({ timeout: browserTimeout });
      }
      signal?.throwIfAborted();
      await input.setChecked(value, { timeout: browserTimeout });
    } else {
      await input.fill(field.kind === "json" ? JSON.stringify(value) : String(value), {
        timeout: browserTimeout,
      });
    }
  }
}

export async function driveClientControl(
  page: Page,
  action: ScriptedClientAction,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const entries = typeof action.expected !== "boolean" && action.expected.action === "accept"
    ? Object.entries(action.expected.content ?? {})
    : undefined;
  try {
    await page.evaluate(({ control, replay }) => {
      const harness = globalThis as ControlPage;
      harness.__mcpjamClientControls.show(control, replay);
    }, {
      control: action.control,
      replay: entries && {
        answeredFields: entries.map(([name]) => name),
        emptySelections: entries
          .filter(([, value]) => Array.isArray(value) && value.length === 0)
          .map(([name]) => name),
      },
    });
    signal?.throwIfAborted();

    if (typeof action.expected === "boolean") {
      await page.getByRole("button", {
        name: action.expected ? "Approve" : "Deny",
        exact: true,
      }).click({ timeout: browserTimeout });
    } else {
      if (action.expected.action === "accept" && action.control.kind === "question") {
        await fillQuestion(page, action.expected.content, signal);
      }
      signal?.throwIfAborted();
      const button = { accept: "Accept", decline: "Decline", cancel: "Cancel" }[action.expected.action];
      await page.getByRole("dialog").getByRole("button", {
        name: button,
        exact: true,
      }).click({ timeout: browserTimeout });
    }
    signal?.throwIfAborted();
    const intent = await page.evaluate(() => {
      const harness = globalThis as ControlPage;
      return harness.__mcpjamClientControls.takeIntent();
    });
    signal?.throwIfAborted();
    if (action.control.kind === "question" && typeof action.expected !== "boolean" &&
        intent?.kind === "question" &&
        intent.answer.rendezvousId === action.control.request.rendezvousId &&
        intent.answer.action === action.expected.action &&
        isDeepStrictEqual(intent.answer.content ?? {}, action.expected.content ?? {}) &&
        Date.now() < action.control.request.expiresAt) return;
    if (action.control.kind === "approval" && intent?.kind === "approval" &&
        intent.requestId === action.control.requestId && intent.approved === action.expected) return;
    throw new Error("The rendered control did not submit the saved decision.");
  } finally {
    if (!page.isClosed()) {
      await page.evaluate(() => {
        const harness = globalThis as ControlPage;
        harness.__mcpjamClientControls?.clear();
      });
    }
  }
}
