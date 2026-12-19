import type { AskUserAnswer } from "./ask-user-store";

// The call's name and its recorded answer, apart from the questions the
// session parks in `ask-user-store`: rendering a call needs neither store.

/**
 * The tool name, shared by the catalog entry and the thread renderer so the
 * card can never be wired to a name the tool doesn't register under.
 */
export const ASK_USER_TOOL_NAME = "ui_ask_user";

/**
 * The answer recorded in a settled tool part's output, or null when the output
 * isn't one of ours / can't be read. Single source of truth for decoding the
 * `okResult`-wrapped payload: the thread card reads it to paint the outcome,
 * and the auto-resume gate reads it to recognise a dismissal.
 *
 * Defensive by construction — a shape we don't recognise returns null rather
 * than throwing inside a render or a stream predicate.
 */
export function readAskUserAnswerFromOutput(
  output: unknown,
): { kind: AskUserAnswer["kind"]; label?: string } | null {
  const content = (output as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return null;
  const first = content[0] as { type?: unknown; text?: unknown } | undefined;
  if (first?.type !== "text" || typeof first.text !== "string") return null;
  try {
    const parsed = JSON.parse(first.text) as {
      data?: { kind?: unknown; label?: unknown };
    };
    const kind = parsed?.data?.kind;
    if (kind !== "selected" && kind !== "freeText" && kind !== "dismissed") {
      return null;
    }
    return {
      kind,
      ...(typeof parsed.data?.label === "string"
        ? { label: parsed.data.label }
        : {}),
    };
  } catch {
    return null;
  }
}
