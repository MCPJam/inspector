import { useCallback, useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  listSubmissionEvents,
  recordSubmissionEvent,
  type SubmissionEvent,
} from "@/lib/apis/directory-submissions-api";
import { dayOf } from "./AnswerOrigin";
import { RecordStatusDialog } from "./RecordStatusDialog";
import { STATUS_LABELS } from "./SubmissionStatus";
import { useReadinessResource } from "./use-readiness-resource";

export function ReadinessCheckStatus({
  directory,
  projectId,
  submissionId,
  ensureSubmission,
}: {
  directory: string;
  projectId: string;
  submissionId: string | undefined;
  ensureSubmission: () => Promise<string>;
}) {
  const [open, setOpen] = useState(false);
  const [recorded, setRecorded] = useState<SubmissionEvent>();
  const [attempt, retry] = useState(0);
  const load = useCallback(
    (signal: AbortSignal) =>
      submissionId
        ? listSubmissionEvents({ projectId, submissionId }, "status", signal)
        : Promise.resolve([]),
    [projectId, submissionId, attempt],
  );
  const result = useReadinessResource(submissionId ? load : undefined);
  const state = submissionId ? result.state : "ready";
  const latest = result.state === "ready" ? result.value[0] : undefined;
  const event =
    recorded?.submissionId === submissionId &&
    recorded &&
    (!latest || recorded.createdAt > latest.createdAt)
      ? recorded
      : latest;
  const label = event?.state
    ? (STATUS_LABELS[event.state] ?? event.state)
    : "Not set";

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2">
      <div>
        <p className="text-sm font-medium">{directory}</p>
        <p className="text-xs text-muted-foreground" role="status">
          {state === "loading"
            ? "Loading status…"
            : state === "error"
              ? "Could not load status."
              : event
                ? `${label} · Recorded ${dayOf(event.createdAt)}`
                : label}
        </p>
      </div>
      {state === "error" ? (
        <Button size="sm" variant="outline" onClick={() => retry(attempt + 1)}>
          Retry
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={state === "loading"}
          onClick={() => setOpen(true)}
        >
          {event ? "Update status" : "Record status"}
          <span className="sr-only"> for {directory}</span>
        </Button>
      )}
      {open && (
        <RecordStatusDialog
          directory={directory}
          first={false}
          onClose={() => setOpen(false)}
          onRecord={async (bodies) => {
            const scope = { projectId, submissionId: await ensureSubmission() };
            for (const body of bodies) {
              const saved = await recordSubmissionEvent(scope, body);
              if (saved.kind === "status") setRecorded(saved);
            }
          }}
        />
      )}
    </div>
  );
}
