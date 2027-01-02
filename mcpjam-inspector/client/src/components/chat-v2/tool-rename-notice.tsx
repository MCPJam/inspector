import { ChevronRight, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import type { EvalTraceSpan } from "@/shared/eval-trace";

type Rename = NonNullable<EvalTraceSpan["toolRenames"]>[number];

const ruleLabels = new Map([
  ["rule-openai", "OpenAI"],
  ["rule-azure", "Azure OpenAI"],
  ["rule-anthropic", "Anthropic"],
  ["rule-deepseek", "DeepSeek"],
  ["rule-bedrock", "Amazon Bedrock"],
  ["rule-google", "Gemini"],
  ["rule-mistral", "Mistral"],
  ["rule-claude-code", "Claude Code"],
]);

function explanation(reasons: string[] = []) {
  const rules = new Set(reasons);
  // Historical traces used one shared policy, with no provider attribution.
  const source =
    reasons.map((reason) => ruleLabels.get(reason)).find(Boolean) ?? "MCPJam";
  const why: string[] = [];
  if (rules.has("google-first-character"))
    why.push("Gemini requires tool names to start with a letter or underscore");
  if (rules.has("google-multiple-colons"))
    why.push("Gemini allows at most one colon in a tool name");
  if (rules.has("characters")) {
    const allowed =
      source === "Gemini"
        ? "letters, numbers, underscores, hyphens, dots, and colons"
        : "letters, numbers, underscores, and hyphens";
    why.push(`${source} allows only ${allowed}`);
  } else if (rules.has("dots") || rules.has("slashes")) {
    const symbols =
      rules.has("dots") && rules.has("slashes")
        ? "dots and slashes"
        : rules.has("dots")
          ? "dots"
          : "slashes";
    why.push(`${source} disallows ${symbols} in tool names`);
  }
  if (
    rules.has("length") ||
    rules.has("length-64") ||
    rules.has("length-128")
  ) {
    const limit = rules.has("length-128") ? 128 : 64;
    const provider = rules.has("rule-google") ? "Gemini" : source;
    why.push(`${provider} limits tool names to ${limit} characters`);
  }
  if (rules.has("claude-code-qualified-length"))
    why.push("Claude Code limits tool names to 128 characters including prefixes");
  if (rules.has("collision"))
    why.push("another tool already used the resulting name");
  if (!why.length) return "for compatibility with this environment.";
  return `because ${new Intl.ListFormat("en").format(why)}.`;
}

function RenameDescription({ pair }: { pair: Rename }) {
  return (
    <>
      <code>{pair.originalName}</code> to <code>{pair.modelName}</code>{" "}
      {explanation(pair.reasons)}
    </>
  );
}

// Saved evals may predate this field. Only read mappings recorded at send time.
function uniqueRenames(spans: unknown): Rename[] {
  const pairs = new Map<string, Rename>();
  if (!Array.isArray(spans)) return [];
  for (const span of spans) {
    if (span?.category !== "llm" && span?.category !== "error") continue;
    if (!Array.isArray(span.toolRenames)) continue;
    for (const pair of span.toolRenames) {
      if (
        typeof pair?.originalName !== "string" ||
        typeof pair.modelName !== "string" ||
        pair.originalName === pair.modelName
      )
        continue;
      const { originalName, modelName } = pair;
      const reasons = Array.isArray(pair.reasons)
        ? pair.reasons.filter(
            (reason: unknown): reason is string => typeof reason === "string",
          )
        : [];
      // Older runs recorded the bridge's internal prefix removal as a rename.
      const visible = reasons.filter(
        (reason: string) =>
          reason !== "codex-prefix" && reason !== "copilot-cli-prefix",
      );
      if (reasons.length && !visible.length) continue;
      const key = JSON.stringify([originalName, modelName, visible]);
      pairs.set(key, { originalName, modelName, reasons: visible });
    }
  }
  return [...pairs.values()];
}

export function ToolRenameNotice({ spans }: { spans: unknown }) {
  const pairs = useMemo(() => uniqueRenames(spans), [spans]);
  const first = pairs[0];
  if (!first) return null;

  return (
    <div
      role="status"
      className="flex min-w-0 shrink-0 items-start gap-2 border-b border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground"
    >
      <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" />
      {pairs.length === 1 ? (
        <p className="max-h-32 overflow-auto [overflow-wrap:anywhere]">
          MCPJam renamed <RenameDescription pair={first} />
        </p>
      ) : (
        <details className="group min-w-0 flex-1">
          <summary className="flex cursor-pointer items-start justify-between gap-2">
            MCPJam renamed {pairs.length} tools. See why.
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 group-open:rotate-90"
            />
          </summary>
          <ul className="mt-2 max-h-32 space-y-1 overflow-auto [overflow-wrap:anywhere]">
            {pairs.map((pair) => (
              <li
                key={JSON.stringify([
                  pair.originalName,
                  pair.modelName,
                  pair.reasons,
                ])}
              >
                <RenameDescription pair={pair} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
