import { useCallback, useState } from "react";
import {
  listSubmissionEvents,
  recordSubmissionEvent,
  type SubmissionEvent,
} from "@/lib/apis/directory-submissions-api";
import { Button } from "@mcpjam/design-system/button";
import { dayOf } from "./AnswerOrigin";
import { RecordStatusDialog } from "./RecordStatusDialog";
import { STATUS_LABELS } from "./SubmissionStatus";
import { useReadinessResource } from "./use-readiness-resource";

export function ReadinessCheckStatus({
  directory,
  projectId,
  submissionId,
}: {
  directory: string;
  projectId: string;
  submissionId: string;
}) {
  const [recorded, setRecorded] = useState<SubmissionEvent>();
  const [attempt, retry] = useState(0);
  const load = useCallback(
    (signal: AbortSignal) =>
      submissionId
        ? listSubmissionEvents({ projectId, submissionId }, "status", signal)
        : Promise.resolve([]),
    [projectId, submissionId],
  );
  const result = useReadinessResource(submissionId ? load : undefined, attempt);
  const state = submissionId ? result.state : "ready";
  const latest = result.state === "ready" ? result.value[0] : undefined;
  const event =
    recorded?.submissionId === submissionId &&
    recorded &&
    (!latest || recorded.createdAt > latest.createdAt)
      ? recorded
      : latest;
  const label = event?.state ? (STATUS_LABELS[event.state] ?? event.state) : "Not set";

  return (
    <section className="space-y-4 rounded-xl border p-5">
      <h2 className="text-lg font-semibold tracking-tight">Submission status</h2>
      <p className="text-sm text-muted-foreground">
        After you submit in the {directory} portal, record status changes here.
      </p>
      {state === "loading" ? (
        <p role="status">Loading status…</p>
      ) : state === "error" ? (
        <Button variant="outline" onClick={() => retry(attempt + 1)}>
          Retry loading status
        </Button>
      ) : (
        <>
          <p role="status" className="text-sm font-medium">
            {event ? label + " · Recorded " + dayOf(event.createdAt) : "Not set"}
          </p>
          <RecordStatusDialog
            key={event?.id}
            inline
            directory={directory}
            first={false}
            onClose={() => retry(attempt + 1)}
            onRecord={async (bodies) => {
              for (const body of bodies) {
                const saved = await recordSubmissionEvent({ projectId, submissionId }, body);
                if (saved.kind === "status") setRecorded(saved);
              }
            }}
          />
        </>
      )}
    </section>
  );
}
