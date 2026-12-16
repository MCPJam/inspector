import { Link } from "react-router";
import { buildProjectPath } from "@/lib/project-route";
import type { Revision } from "./authoring/authoring-api";
import { useEvalsPreview } from "@/hooks/useEvalsPreview";
import { useSoftQuery } from "@/hooks/use-soft-query";

export const JOURNEY_CLIMB_UNAVAILABLE =
  "Climb cannot use the standalone mock from this Journey run.";

export function JourneyRunFacts({
  projectId,
  revisionId,
}: {
  projectId: string | undefined;
  revisionId: string;
}) {
  const enabled = useEvalsPreview(projectId);
  const { data, error } = useSoftQuery<Revision>(
    "testSuites:getEvalScenarioRevision",
    enabled === true && projectId ? { projectId, revisionId } : "skip",
  );
  if (enabled !== true) return null;
  if (error || (data && data._id !== revisionId)) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        The saved Journey revision is unavailable.
      </p>
    );
  }
  if (!data) {
    return <p role="status" className="text-sm text-muted-foreground">Loading saved Journey revision…</p>;
  }
  return (
    <dl className="min-w-0 space-y-1 text-sm">
      <div>
        <dt className="text-muted-foreground">Journey revision</dt>
        <dd>
          {projectId ? (
            <Link
              className="underline underline-offset-4"
              to={buildProjectPath(projectId, `/evaluate/preview?revision=${encodeURIComponent(revisionId)}`)}
            >
              Revision {data.revision}
            </Link>
          ) : (
            <>Revision {data.revision}</>
          )}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Goal</dt>
        <dd className="max-h-24 overflow-auto whitespace-pre-wrap break-words">{data.goal.goal}</dd>
      </div>
    </dl>
  );
}
