import { Link } from "react-router";
import { buildProjectPath } from "@/lib/project-route";
import type { Revision } from "./authoring/authoring-api";
import { useEvalsPreview } from "@/hooks/useEvalsPreview";
import { useSoftQuery } from "@/hooks/use-soft-query";

export function JourneyRunFacts({
  projectId,
  revisionId,
}: {
  projectId: string | undefined;
  revisionId: string;
}) {
  const enabled = useEvalsPreview(projectId);
  const { data, error } = useSoftQuery<Revision | null>(
    "testSuites:getEvalScenarioRevision",
    enabled === true && projectId ? { projectId, revisionId } : "skip",
  );
  if (!enabled || !projectId) return null;
  if (error || data?._id !== revisionId) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {!error && data === undefined
          ? "Loading saved Journey revision…"
          : "Couldn’t load the saved Journey revision. Reload the page or choose another run."}
      </p>
    );
  }
  return (
    <dl className="min-w-0 space-y-1 text-sm">
      <div>
        <dt className="text-muted-foreground">Journey revision</dt>
        <dd>
          <Link
            className="underline underline-offset-4"
            to={buildProjectPath(projectId, `/evaluate/preview?revision=${encodeURIComponent(revisionId)}`)}
          >
            Revision {data.revision}
          </Link>
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Goal</dt>
        <dd className="max-h-24 overflow-auto whitespace-pre-wrap break-words">{data.goal.goal}</dd>
      </div>
    </dl>
  );
}
