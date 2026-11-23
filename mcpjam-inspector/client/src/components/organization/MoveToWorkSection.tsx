import { useCallback, useMemo, useRef, useState } from "react";
import { useConvexAuth } from "convex/react";
import { CircleAlert, CircleCheck, Loader2 } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { personalLabel, workLabel } from "@/components/signup/CompanyStep";
import {
  useOrganizationQueries,
  type Organization,
} from "@/hooks/useOrganizations";
import {
  countsFor,
  moveTargetOf,
  moveViewOf,
  useMovePreviewFor,
  useProjectMoves,
  type ProjectMove,
  type ProjectMovePreview,
} from "@/hooks/useProjectMoves";
import { useAppNavigate, useCurrentLocationParts } from "@/lib/app-navigation";
import { reportCaught } from "@/lib/error-reporting";
import { toast } from "@/lib/toast";
import { MoveToWorkDialog } from "./MoveToWorkDialog";
import { moveDescription, statusCopy } from "./move-to-work-copy";

/** The section's body from data and calls, so tests and stories render it without Convex. */
export function MoveToWorkPanel({
  preview,
  latest,
  now = Date.now(),
  start,
  moveBack,
  previewFor,
  onTickedChange,
  openOnMount = false,
  onOpened,
}: {
  preview: ProjectMovePreview;
  latest: ProjectMove | null;
  now?: number;
  start: (projectIds: string[]) => Promise<string>;
  moveBack: (moveId: string) => Promise<void>;
  /** Counts for the ticked ids; defaults to `preview`. */
  previewFor?: (projectIds: string[]) => ProjectMovePreview | null | undefined;
  onTickedChange?: (projectIds: string[]) => void;
  /** From ?move=review: the dialog starts open when it can. */
  openOnMount?: boolean;
  /** Drops the param, once the dialog it opened closes. */
  onOpened?: () => void;
}) {
  const allIds = useMemo(
    () => preview.projects.map((project) => project.projectId),
    [preview.projects],
  );
  const [session, setSession] = useState(0);
  const [ticked, setTicked] = useState(allIds);
  const [backClicked, setBackClicked] = useState<string | null>(null);
  const [backBusy, setBackBusy] = useState(false);
  const moveButton = useRef<HTMLButtonElement>(null);
  const view = moveViewOf(latest, now, backClicked);
  const idle = view === "default" || view === "failed";
  const canOpen = idle && !preview.running && allIds.length > 0;
  // The panel renders once its data is in, so the deep link decides at mount.
  const [open, setOpen] = useState(() => openOnMount && canOpen);
  const personal = personalLabel(preview.from.name);
  const work = workLabel(preview.to.name);
  const status = latest && statusCopy(view, latest, personal, work);

  const tick = (projectIds: string[]) => {
    setTicked(projectIds);
    onTickedChange?.(projectIds);
  };
  const openDialog = useCallback(() => {
    setTicked(allIds);
    onTickedChange?.(allIds);
    setSession((count) => count + 1);
    setOpen(true);
  }, [allIds, onTickedChange]);

  const counts = useMemo(
    () => countsFor(preview, ticked, previewFor),
    [preview, ticked, previewFor],
  );

  const onMoveBack = async (moveId: string) => {
    setBackClicked(moveId);
    setBackBusy(true);
    try {
      await moveBack(moveId);
    } catch (error) {
      reportCaught(error, { source: "move_to_work_move_back" });
      setBackClicked(null);
      toast.error(
        "Couldn't move the projects back. Nothing changed. Try again.",
      );
    } finally {
      setBackBusy(false);
    }
  };

  const description = (
    <p className="mt-1 text-sm text-muted-foreground">
      {moveDescription(personal, work, preview.to.domain)}
    </p>
  );

  return (
    <section className="max-w-2xl space-y-4 border-t border-border pt-7">
      <div>
        <h2 className="text-lg font-semibold text-accent-foreground">
          Move Personal Org to Work Org
        </h2>
        {view === "default" && description}
      </div>
      {view === "failed" && (
        <>
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>Couldn't move the projects</AlertTitle>
            <AlertDescription>
              {latest?.failureMessage ?? "Nothing changed. Try again."}
            </AlertDescription>
          </Alert>
          {description}
        </>
      )}
      {idle && (
        <div>
          <Button
            ref={moveButton}
            variant="outline"
            disabled={!canOpen}
            onClick={openDialog}
          >
            Move {personal} to {work}…
          </Button>
        </div>
      )}
      {status && latest && (
        <div className="grid gap-3">
          <Alert role="status">
            {view === "moving" || view === "moving_back" ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <CircleCheck aria-hidden="true" />
            )}
            <AlertTitle>{status[0]}</AlertTitle>
            <AlertDescription>{status[1]}</AlertDescription>
          </Alert>
          {view === "done" && (
            <div>
              <Button
                variant="outline"
                size="sm"
                disabled={backBusy}
                onClick={() => void onMoveBack(latest.moveId)}
              >
                {backBusy && (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                )}
                Move back
              </Button>
            </div>
          )}
        </div>
      )}
      <MoveToWorkDialog
        key={session}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next && openOnMount) onOpened?.();
        }}
        preview={preview}
        counts={counts}
        onTickedChange={tick}
        start={start}
        returnFocus={moveButton}
      />
    </section>
  );
}

/** General settings of the Work owner's Personal organization; nothing for anyone else (D41). */
export function MoveToWorkSection({
  organization,
  isOwner,
}: {
  organization: Organization;
  isOwner: boolean;
}) {
  const { isAuthenticated } = useConvexAuth();
  const { sortedOrganizations } = useOrganizationQueries({ isAuthenticated });
  const target = isOwner
    ? moveTargetOf(sortedOrganizations, organization)
    : null;
  const { preview, latest, start, moveBack } = useProjectMoves({
    fromOrganizationId: organization._id,
    toOrganizationId: target?._id ?? null,
  });
  // The dialog's ticks; the counts query runs only for a partial selection.
  const [ticked, setTicked] = useState<string[]>([]);
  const counts = useMovePreviewFor({
    fromOrganizationId: organization._id,
    toOrganizationId: target?._id ?? "",
    projectIds: ticked,
    enabled:
      target !== null &&
      ticked.length > 0 &&
      ticked.length < (preview?.projects.length ?? 0),
  });
  const previewFor = useCallback(() => counts, [counts]);
  const { pathname, search, hash } = useCurrentLocationParts();
  const navigate = useAppNavigate();
  const dropParam = useCallback(() => {
    const params = new URLSearchParams(search);
    params.delete("move");
    const rest = params.toString();
    navigate(`${pathname}${rest ? `?${rest}` : ""}${hash}`, { replace: true });
  }, [navigate, pathname, search, hash]);

  if (!target || !preview || latest === undefined) return null;
  return (
    <MoveToWorkPanel
      preview={preview}
      latest={latest}
      start={start}
      moveBack={moveBack}
      previewFor={previewFor}
      onTickedChange={setTicked}
      openOnMount={new URLSearchParams(search).get("move") === "review"}
      onOpened={dropParam}
    />
  );
}
