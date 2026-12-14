import { ChevronRight, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import type { EvalTraceSpan } from "@/shared/eval-trace";

type Rename = NonNullable<EvalTraceSpan["toolRenames"]>[number];

// Saved evals may predate this field. Only read mappings recorded at send time.
function uniqueRenames(spans: unknown): Rename[] {
  const pairs = new Map<string, Rename>();
  if (!Array.isArray(spans)) return [];
  for (const span of spans) {
    if (span?.category !== "llm" || !Array.isArray(span.toolRenames)) continue;
    for (const pair of span.toolRenames) {
      if (
        typeof pair?.originalName !== "string" ||
        typeof pair.modelName !== "string" ||
        pair.originalName === pair.modelName
      )
        continue;
      const { originalName, modelName } = pair;
      pairs.set(JSON.stringify([originalName, modelName]), {
        originalName,
        modelName,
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
          MCPJam renamed <code>{first.originalName}</code> to{" "}
          <code>{first.modelName}</code> for compatibility with this
          environment.
        </p>
      ) : (
        <details className="group min-w-0 flex-1">
          <summary className="flex cursor-pointer items-start justify-between gap-2">
            MCPJam renamed {pairs.length} tools for compatibility with this
            environment.
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 group-open:rotate-90"
            />
          </summary>
          <ul className="mt-2 max-h-32 space-y-1 overflow-auto [overflow-wrap:anywhere]">
            {pairs.map(({ originalName, modelName }) => (
              <li key={JSON.stringify([originalName, modelName])}>
                <code>{originalName}</code> to <code>{modelName}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
