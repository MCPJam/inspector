import { useCallback, useMemo, useState } from "react";
import { useConvexAuth, useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useAuth } from "@workos-inc/authkit-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { ProductLink } from "@/components/reports/report-parts";
import { useReportLinkResolver } from "@/components/reports/report-links";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { useEvalsPreview } from "@/hooks/useEvalsPreview";
import { useRegisterUiTools } from "@/lib/webmcp/use-register-ui-tools";
import { buildSourceSessionTools } from "./source-session-tools";

const getIterationOrigin = makeFunctionReference<
  "query",
  { iterationId: string },
  {
    sourceSessionId: string;
    journeyRunId: string;
    personaName: string;
    goal: string;
  } | null
>("testSuites:getTestIterationImportOrigin");

export function SourceSessionAction({
  iterationId,
  projectId,
  reviewActive,
}: {
  iterationId: string;
  projectId: string | null | undefined;
  reviewActive: boolean;
}) {
  const dbUserReady = useDbUserReady();
  if (
    import.meta.env.VITE_MCPJAM_EVAL_SOURCE_SESSION !== "true" ||
    !projectId ||
    reviewActive ||
    !dbUserReady
  ) {
    return null;
  }
  return (
    <PreviewSourceSessionAction
      key={`${projectId}:${iterationId}`}
      iterationId={iterationId}
      projectId={projectId}
    />
  );
}

type ProjectSourceProps = { iterationId: string; projectId: string };

function PreviewSourceSessionAction(props: ProjectSourceProps) {
  const enabled = useEvalsPreview(props.projectId);
  return enabled === true ? <AuthorizedSourceSessionAction {...props} /> : null;
}

function AuthorizedSourceSessionAction({
  iterationId,
  projectId,
}: ProjectSourceProps) {
  const { user, isLoading } = useAuth();
  const convexAuth = useConvexAuth();
  const [open, setOpen] = useState(false);
  const showSource = useCallback(() => setOpen(true), []);
  const resolveLink = useReportLinkResolver(projectId);
  const canRead =
    !!user &&
    !isLoading &&
    convexAuth.isAuthenticated &&
    !convexAuth.isLoading;
  const queries = useMemo(
    (): Parameters<typeof useQueries>[0] =>
      canRead && open
        ? { origin: { query: getIterationOrigin, args: { iterationId } } }
        : {},
    [canRead, open, iterationId],
  );
  // Like the goal judge read, an older backend must not break the report.
  const origin = useQueries(queries).origin;
  const available = !!origin && !(origin instanceof Error);
  const target = useMemo(
    () =>
      available
        ? resolveLink({ kind: "session", id: origin.sourceSessionId })
        : null,
    [available, origin, resolveLink],
  );
  const tools = useMemo(
    () =>
      buildSourceSessionTools({
        showSource,
        openSource: open ? target?.open : undefined,
      }),
    [showSource, open, target],
  );
  useRegisterUiTools({
    scope: "surface",
    enabled: canRead && !(origin instanceof Error) && origin !== null,
    tools,
  });
  if (!canRead) return null;

  return (
    <div className="flex shrink-0 justify-end px-3">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm">
            View source session
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label="Source session"
          className="max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-2rem)] space-y-3 overflow-y-auto"
        >
          {!available ? (
            <p role="status" className="text-sm text-muted-foreground">
              {origin === undefined
                ? "Loading source session…"
                : "Couldn't open the source session for this result. Go back to the run results."}
            </p>
          ) : (
            <>
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="font-medium">Original persona</dt>
                  <dd className="break-words">{origin.personaName}</dd>
                </div>
                <div>
                  <dt className="font-medium">Original goal</dt>
                  <dd className="whitespace-pre-wrap break-words">
                    {origin.goal}
                  </dd>
                </div>
              </dl>
              <ProductLink
                projectId={projectId}
                link={{ kind: "session", id: origin.sourceSessionId }}
              >
                Open session
              </ProductLink>
            </>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
