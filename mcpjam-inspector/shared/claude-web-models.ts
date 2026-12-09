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

/** The model `claude-web/default` runs on, so its turns compare with each other. */
export const CLAUDE_WEB_DEFAULT_MODEL: ClaudeWebModel = {
  id: "claude-web/sonnet-5.5",
  name: "Sonnet 5.5",
};

export const CLAUDE_WEB_MODELS: readonly ClaudeWebModel[] = [
  { id: "claude-web/fable-5.2", name: "Fable 5.2" },
  { id: "claude-web/opus-5.5", name: "Opus 5.5" },
  CLAUDE_WEB_DEFAULT_MODEL,
  { id: "claude-web/haiku-5.5", name: "Haiku 5.5" },
];

/** The id Claude web clients were created with, before they named a model. */
export const CLAUDE_WEB_DEFAULT_MODEL_ID = "claude-web/default";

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

/**
 * Why a run can't use `modelId` on Claude web: a `claude-web/` id the catalog
 * doesn't name (saved through the API, say). Such a run stops before anything
 * is sent rather than run on whatever model the new chat opened with.
 */
export function claudeWebUnknownModelReason(modelId: string): string | undefined {
  if (!isClaudeWebModelId(modelId) || claudeWebModel(modelId)) return undefined;
  const ids = CLAUDE_WEB_MODELS.map((model) => model.id).join(", ");
  return `${modelId.trim()} isn't one of the claude.ai models MCPJam can set: ${ids}. Choose one of them for this client, then run again. Nothing was sent.`;
}

/**
 * Claude web runs on the project's claude.ai account, never on an
 * organization's key, so an organization that requires its own AI keys can't
 * run it. The backend refuses the runtime under that policy too
 * (`org_runtime_unsupported`); the Playground, the pickers and launch
 * preflight all read this one rule.
 */
export const CLAUDE_WEB_ORG_KEYS_REASON =
  "Your organization requires its own AI keys. Claude web runs on a claude.ai account, so it isn't available under that setting. Choose another client.";

/**
 * {@link CLAUDE_WEB_ORG_KEYS_REASON} for a Claude web model or client while
 * the organization requires its own keys; null otherwise.
 */
export function claudeWebOrgKeysRefusal(args: {
  requireOrgKeys: boolean;
  modelId?: string | null;
  harnessId?: string | null;
}): string | null {
  if (!args.requireOrgKeys) return null;
  return args.harnessId === "claude-web" || isClaudeWebModelId(args.modelId)
    ? CLAUDE_WEB_ORG_KEYS_REASON
    : null;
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
