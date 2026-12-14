import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import type { HostComparisonSubject } from "@/lib/host-config-field-schema";
import { markerFields, markerResult, reviewedSeries } from "./marker-evidence";

export function MarkerEvidence({
  selected,
  series = reviewedSeries,
}: {
  selected: Pick<HostComparisonSubject, "hostId" | "hostName">[];
  series?: typeof reviewedSeries;
}) {
  const rows = selected.flatMap(({ hostId, hostName }) =>
    series
      .filter((run) => run.hostId === hostId)
      .map((run) => ({ hostName, run })),
  );
  if (!rows.length) return null;

  return (
    <section className="space-y-3" aria-label="Model visibility">
      <h2 className="text-lg font-medium">Model visibility</h2>
      <p className="text-sm text-muted-foreground">
        Each plain tool result carried three random markers. The follow-up call
        had to return at least one exactly. An omitted marker does not prove the
        client filtered it.
      </p>
      {rows.map(({ hostName, run }) => (
        <div key={run.receipts[0].trialId} className="space-y-2">
          <h3 className="text-sm font-medium">
            {hostName} {run.version} · {run.model} · {run.mode} mode
          </h3>
          {run.mode === "code" && (
            <p className="text-sm text-muted-foreground">
              Code can forward a marker without the model reading its value.
            </p>
          )}
          <dl className="divide-y divide-border text-sm">
            {markerFields.map((field) => (
              <div
                key={field}
                className="flex flex-wrap justify-between gap-1 py-2"
              >
                <dt>
                  <code>{field}</code>
                </dt>
                <dd>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={`${field} · ${markerResult(run, field)}`}
                        className="text-left underline decoration-dotted underline-offset-4 focus-visible:outline-ring"
                      >
                        {markerResult(run, field)}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent
                      variant="muted"
                      className="max-w-[min(380px,calc(100vw-24px))] text-left [text-wrap:normal]"
                    >
                      <p className="mb-1 font-medium">
                        Exact matches by trial (UTC)
                      </p>
                      <ol className="list-inside list-decimal">
                        {run.receipts.map(({ trialId, issuedAt, matched }) => (
                          <li key={trialId}>
                            {issuedAt.slice(0, 10)} · {trialId.slice(0, 8)} ·{" "}
                            {matched.join(", ")}
                          </li>
                        ))}
                      </ol>
                    </TooltipContent>
                  </Tooltip>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}
