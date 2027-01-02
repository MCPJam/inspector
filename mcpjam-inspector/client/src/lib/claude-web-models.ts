import type { ModelDefinition } from "@/shared/types";
import {
  CLAUDE_WEB_DEFAULT_MODEL,
  CLAUDE_WEB_DEFAULT_MODEL_ID,
  CLAUDE_WEB_MODELS,
  isClaudeWebModelId,
} from "@/shared/claude-web-models";

/**
 * A Claude web client's picker rows: claude.ai's own models, which run on the
 * project's signed-in claude.ai account. The provider is Anthropic's, for the
 * row's logo; the `claude-web/` id is what makes it an account model.
 */
export function claudeWebModelRows(
  savedModelIds: readonly string[] = [],
): ModelDefinition[] {
  const rows: ModelDefinition[] = CLAUDE_WEB_MODELS.map((model) => ({
    id: model.id,
    name: model.name,
    provider: "anthropic",
    hosted: false,
  }));
  const listed = new Set<string>(CLAUDE_WEB_MODELS.map((model) => model.id));
  // Keep a saved choice visible, so it is never switched without a word.
  for (const id of new Set(savedModelIds.map((saved) => saved.trim()))) {
    if (!isClaudeWebModelId(id) || listed.has(id)) continue;
    listed.add(id);
    rows.push(
      id === CLAUDE_WEB_DEFAULT_MODEL_ID
        ? {
            id,
            name: `${CLAUDE_WEB_DEFAULT_MODEL.name} (default)`,
            provider: "anthropic",
            hosted: false,
          }
        : {
            id,
            name: id,
            provider: "anthropic",
            hosted: false,
            disabled: true,
            disabledReason:
              "claude.ai no longer offers this model. Choose another model for this client.",
          },
    );
  }
  return rows;
}

/**
 * `models` followed by a Claude web client's rows. Under the key policy a
 * saved Claude web id also gets a placeholder (`withSavedSelectionLocks`),
 * listed first; claude.ai's own row replaces it, so the saved choice resolves
 * to that row and the reason it carries.
 */
export function withClaudeWebRows(
  models: readonly ModelDefinition[],
  claudeWebRows: readonly ModelDefinition[],
): ModelDefinition[] {
  const listed = new Set(claudeWebRows.map((row) => String(row.id)));
  return [
    ...models.filter((row) => !listed.has(String(row.id))),
    ...claudeWebRows,
  ];
}
