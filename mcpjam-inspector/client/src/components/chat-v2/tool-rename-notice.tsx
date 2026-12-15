import { ChevronRight, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import type { EvalTraceSpan } from "@/shared/eval-trace";

type Rename = NonNullable<EvalTraceSpan["toolRenames"]>[number];

function explanation(reasons: string[] = []) {
  const rules = new Set(reasons);
  const why: string[] = [];
  if (rules.has("characters")) {
    why.push(
      "its provider compatibility rules allow only letters, numbers, underscores, and hyphens",
    );
  } else if (rules.has("dots") || rules.has("slashes")) {
    const symbols =
      rules.has("dots") && rules.has("slashes")
        ? "dots and slashes"
        : rules.has("dots")
          ? "dots"
          : "slashes";
    why.push(`its provider compatibility rules disallow ${symbols}`);
  }
  if (rules.has("length"))
    why.push("its provider compatibility rules limit names to 64 characters");
  if (rules.has("collision"))
    why.push("another tool already used the resulting name");
  if (rules.has("codex-prefix")) why.push("Codex adds its own MCP prefix");
  if (rules.has("copilot-cli-prefix"))
    why.push("MCPJam removes the mcp__ prefix for Copilot CLI");
  if (!why.length) return "for compatibility with this environment.";
  return `because ${new Intl.ListFormat("en").format(why)}.`;
}

function RenameDescription({ pair }: { pair: Rename }) {
  return (
    <>
      <code title={pair.registeredName ? `MCP tool: ${pair.originalName}` : undefined}>
        {pair.registeredName ?? pair.originalName}
      </code>{" "}
      to <code>{pair.modelName}</code>{" "}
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
      const key = JSON.stringify([originalName, modelName]);
      const reasons = Array.isArray(pair.reasons)
        ? pair.reasons.filter(
            (reason: unknown): reason is string => typeof reason === "string",
          )
        : [];
      const prior = pairs.get(key);
      if (prior && !reasons.length) continue;
      pairs.set(key, {
        originalName,
        modelName,
        registeredName: typeof pair.registeredName === "string" ? pair.registeredName : prior?.registeredName,
        reasons: [...new Set([...(prior?.reasons ?? []), ...reasons])],
      });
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
              <li key={JSON.stringify([pair.originalName, pair.modelName])}>
                <RenameDescription pair={pair} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
