import { useMemo, useState } from "react";
import { useMutation, usePaginatedQuery } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { formatCriterion } from "@/shared/predicate-kinds";
import { useAppNavigate } from "@/lib/app-navigation";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { benchmarkApi } from "../evaluate/authoring/benchmark-api";
import { previewRunPath } from "../evaluate/authoring/preview-result-navigation";
import { useSelectedRun } from "../evals/use-selected-run";
import { TraceViewer } from "../evals/trace-viewer";
import { adaptTraceToUiMessages } from "../evals/trace-viewer-adapter";
import { useTraces } from "./review-reader";
import {
  verifyFix,
  type FindingScope,
  type Resolution,
} from "./finding-follow-up-api";

export function FindingVerification({
  scope,
  resolution,
}: {
  scope: FindingScope;
  resolution: Resolution;
}) {
  const navigate = useAppNavigate();
  const { state, link, history } = resolution;
  const [selected, setSelected] = useState<string>();
  const { run, isUnavailable } = useSelectedRun(
    scope.suiteId,
    scope.sourceRunId,
  );
  const runs = usePaginatedQuery(
    benchmarkApi.runs,
    { suiteId: scope.suiteId },
    { initialNumItems: 20 },
  );
  const later = runs.results.filter(
    (item) =>
      run &&
      item.suiteId === scope.suiteId &&
      item.runNumber > run.runNumber &&
      !item.experimentOrigin &&
      item.status === "completed",
  );
  const candidate = later.find((item) => item._id === selected);
  const openRun = (id: string) => navigate(previewRunPath(scope.suiteId, id));
  return (
    <div className="min-w-0 space-y-4 overflow-y-auto p-5 text-sm">
      <div>
        <h3 className="font-semibold">
          {state === "verified"
            ? "Verified"
            : state === "reopened"
              ? "Reopened"
              : "Unresolved"}
        </h3>
        <p>
          {link
            ? `${formatCriterion({ predicate: link.check })} · Version ${link.version}`
            : "No linked assertion. Review traces for the specific behavior."}
        </p>
      </div>
      {history.length > 0 && (
        <details>
          <summary className="cursor-pointer">
            Verification history ({history.length})
          </summary>
          {history.map((event) => (
            <div
              key={event.runId + event.at}
              className="flex items-center gap-3 border-b py-2"
            >
              {event.state === "verified" ? "Verified" : "Reopened"} ·{" "}
              {new Date(event.at).toLocaleString()}
              <Button
                variant="link"
                size="sm"
                onClick={() => openRun(event.runId)}
              >
                Open run
              </Button>
            </div>
          ))}
        </details>
      )}
      {isUnavailable ? (
        <p role="alert">The original run is unavailable. Check your access.</p>
      ) : !run || runs.status === "LoadingFirstPage" ? (
        <p role="status">Loading runs…</p>
      ) : candidate ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSelected(undefined)}
            >
              Change run
            </Button>
            <Button
              variant="link"
              size="sm"
              onClick={() => openRun(candidate._id)}
            >
              Open run #{candidate.runNumber}
            </Button>
          </div>
          <RunEvidence scope={scope} runId={candidate._id} />
        </>
      ) : (
        <>
          <h3 className="font-medium">Choose a later regular run</h3>
          {!later.length && runs.status === "Exhausted" && (
            <p>
              No later completed runs. Run the Benchmark on the updated server
              first.
            </p>
          )}
          <div className="divide-y">
            {later.map((item) => (
              <div
                key={item._id}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <span>
                  Run #{item.runNumber} ·{" "}
                  {new Date(item.createdAt).toLocaleString()}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setSelected(item._id)}
                >
                  Inspect run #{item.runNumber}
                </Button>
              </div>
            ))}
          </div>
          {runs.status === "CanLoadMore" && (
            <Button variant="outline" onClick={() => runs.loadMore(20)}>
              Load more runs
            </Button>
          )}
          {runs.status === "LoadingMore" && (
            <p role="status">Loading more runs…</p>
          )}
        </>
      )}
    </div>
  );
}

function RunEvidence({ scope, runId }: { scope: FindingScope; runId: string }) {
  const { data, error } = useSoftQuery<Resolution | null>(
    "reviewFindings:getResolution",
    { ...scope, runId },
  );
  if (error || data === null)
    return (
      <p role="alert">
        Couldn’t load evidence. Check your access or choose another run.
      </p>
    );
  if (!data) return <p role="status">Checking evidence…</p>;
  if (
    data.state === "verified" &&
    data.history.some(
      (event) => event.state === "verified" && event.runId === runId,
    )
  )
    return <p role="status">Fix verified on this run.</p>;
  const { evidence, link, revisionNumber } = data;
  if (
    !evidence?.iterationIds.length ||
    evidence.iterationIds.length !== evidence.sessionIds.length
  )
    return (
      <p>{evidence?.reason || "No matching evidence. Choose another run."}</p>
    );
  return (
    <Repetitions
      key={JSON.stringify([runId, revisionNumber, link, evidence, data.state])}
      scope={scope}
      runId={runId}
      evidence={evidence}
      revision={revisionNumber}
      verified={data.state === "verified"}
    />
  );
}

function Repetitions({
  scope,
  runId,
  evidence,
  revision,
  verified,
}: {
  scope: FindingScope;
  runId: string;
  evidence: NonNullable<Resolution["evidence"]>;
  revision: number;
  verified: boolean;
}) {
  const { traces, load } = useTraces();
  const [index, setIndex] = useState<number>();
  const [status, setStatus] = useState<"saving" | "saved" | "failed">();
  const verify = useMutation(verifyFix);
  const { iterationIds, sessionIds, eligible, method, reason } = evidence;
  const active = index !== undefined ? iterationIds[index] : undefined;
  const current = active ? traces[active] : undefined;
  const adapted = useMemo(
    () =>
      current?.trace
        ? adaptTraceToUiMessages({
            trace: current.trace,
            toolResultDisplay: "tool-card",
          })
        : undefined,
    [current?.trace],
  );
  const readable = adapted?.messages.some(
    (message) =>
      message.role === "assistant" &&
      message.parts.some((part) =>
        part.type === "text"
          ? part.text.trim().length > 0
          : part.type === "dynamic-tool" || part.type.startsWith("tool-"),
      ),
  );
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const ready = iterationIds.every((id) =>
    id === active ? readable : seen.has(id),
  );
  async function confirm() {
    setStatus("saving");
    try {
      await verify({
        ...scope,
        runId,
        sessionIds,
        expectedRevisionNumber: revision,
      });
      setStatus("saved");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <>
      <p>
        {reason ||
          (eligible && method === "check"
            ? "The linked assertion passed. Confirm the behavior in each trace."
            : "Check whether every repetition exercised the behavior on the updated server.")}
      </p>
      <div className="flex flex-wrap gap-2">
        {iterationIds.map((id, i) => (
          <Button
            key={id}
            size="sm"
            variant={i === index ? "secondary" : "outline"}
            aria-pressed={i === index}
            onClick={() => {
              if (active && readable)
                setSeen((previous) => new Set(previous).add(active));
              setIndex(i);
              if (!(active === id && readable) && !seen.has(id)) load(id);
            }}
          >
            Iteration {i + 1}
          </Button>
        ))}
      </div>
      {active &&
        (current?.error ? (
          <p role="alert">
            Couldn’t load the trace. Select the iteration to try again.
          </p>
        ) : current && "trace" in current && !readable ? (
          <p role="alert">
            This trace has no readable evidence. Select the iteration to retry
            or choose another run.
          </p>
        ) : current?.trace ? (
          <div className="h-72 overflow-hidden rounded-lg border">
            <TraceViewer
              key={active}
              trace={current.trace}
              adaptedTrace={adapted}
              forcedViewMode="chat"
              fillContent
              frame="none"
              interactive={false}
            />
          </div>
        ) : (
          <p role="status">Loading trace…</p>
        ))}
      {status === "failed" && (
        <p role="alert">
          Couldn’t verify the fix. Check your access and review the latest
          evidence.
        </p>
      )}
      {verified || status === "saved" ? (
        <p role="status">Fix verified</p>
      ) : (
        eligible && (
          <>
            <p className="text-muted-foreground">
              Confirm only if you reviewed every iteration and the updated
              server fixed this specific behavior.
            </p>
            <Button disabled={!ready || status === "saving"} onClick={confirm}>
              {status === "saving" ? "Verifying…" : "Confirm fix"}
            </Button>
          </>
        )
      )}
    </>
  );
}
