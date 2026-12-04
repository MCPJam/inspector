/**
 * The models a Claude web client offers, by claude.ai's own names.
 *
 * claude.ai's model picker is not the Anthropic API catalog: it offers its own
 * set, by plan, under its own names. A Claude web run names one of these, and
 * each chat is set to it in the picker before anything is sent. The picker is
 * the live check: a model it no longer offers stops the turn and says which it
 * does offer, so a stale list shows on the first run that needs it.
 *
 * Read off claude.ai's picker on `WEB_CLIENT_PAGE_MODULE_VERSIONS.claude`;
 * update both together.
 */
import type { ModelReasoningEffort } from "@mcpjam/sdk/host-config/internal";

export type ClaudeWebModel = { id: `claude-web/${string}`; name: string };

export const CLAUDE_WEB_MODELS: readonly ClaudeWebModel[] = [
  { id: "claude-web/fable-5.2", name: "Fable 5.2" },
  { id: "claude-web/opus-5.5", name: "Opus 5.5" },
  { id: "claude-web/sonnet-5.5", name: "Sonnet 5.5" },
  { id: "claude-web/haiku-5.5", name: "Haiku 5.5" },
];

/** The id Claude web clients were created with, before they named a model. */
export const CLAUDE_WEB_DEFAULT_MODEL_ID = "claude-web/default";

/** The model `claude-web/default` runs on, so its turns compare with each other. */
export const CLAUDE_WEB_DEFAULT_MODEL = CLAUDE_WEB_MODELS.find(
  (model) => model.id === "claude-web/sonnet-5.5",
)!;

/** A Claude web model id: one of the catalog's, or the default. */
export function isClaudeWebModelId(modelId: string | null | undefined): boolean {
  return typeof modelId === "string" && /^claude-web\/[^\s/]+$/.test(modelId.trim());
}

/** The catalog entry an id names; `claude-web/default` is its fixed model. */
export function claudeWebModel(modelId: string): ClaudeWebModel | undefined {
  const id = modelId.trim();
  if (id === CLAUDE_WEB_DEFAULT_MODEL_ID) return CLAUDE_WEB_DEFAULT_MODEL;
  return CLAUDE_WEB_MODELS.find((model) => model.id === id);
}

/** The catalog id for a model claude.ai shows by `name`, e.g. "Opus 5.5". */
export function claudeWebModelIdNamed(name: string): string | undefined {
  return CLAUDE_WEB_MODELS.find((model) => model.name === name)?.id;
}

/**
 * claude.ai's effort menu, by MCPJam's level: Low, Medium (its recommended
 * default), High, Extra and Max. A run that names no effort leaves the chat's.
 */
export const CLAUDE_WEB_EFFORT_NAMES: Readonly<
  Partial<Record<ModelReasoningEffort, string>>
> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra", max: "Max" };
