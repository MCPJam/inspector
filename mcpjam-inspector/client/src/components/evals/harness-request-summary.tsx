import type { HarnessModelRequestAtPrompt, HarnessModelRequestReceipt } from "@/shared/harness-model-request";

const fields: [keyof HarnessModelRequestReceipt, string][] = [
  ["inlineSchemas", "Inline schemas"],
  ["deferredDefinitions", "Deferred definitions"],
  ["references", "Tool references"],
  ["inputTokens", "Input tokens"],
  ["outputTokens", "Output tokens"],
  ["cacheReadTokens", "Cache read tokens"],
  ["cacheWriteTokens", "Cache write tokens"],
];

export function HarnessRequestSummary({ requests }: { requests: HarnessModelRequestAtPrompt[] }) {
  return (
    <details className="shrink-0 rounded-lg border border-border/50 bg-muted/15 px-3 py-2 text-xs">
      <summary className="cursor-pointer font-medium">First runtime-to-broker request</summary>
      <div className="mt-2 max-h-48 space-y-3 overflow-auto">
        {requests.map(({ promptIndex, receipt }) => (
          <div key={promptIndex}>
            <p className="font-medium">Prompt {promptIndex + 1}</p>
            {receipt ? (
              <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
                {fields.map(([key, label]) => (
                  <div key={key}>
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="tabular-nums">{receipt[key]?.toLocaleString() ?? "—"}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-muted-foreground">Request details are not reported on this route.</p>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}
