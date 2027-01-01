import { useState } from "react";
import { useQuery } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogContent,
} from "@mcpjam/design-system/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "@mcpjam/design-system/alert-dialog";
import { useEvalsPreview } from "@/hooks/useEvalsPreview";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { ErrorBoundary } from "../ui/error-boundary";
import { useEvaluatorLibraryEnabled } from "../evals/evaluator-library/evaluator-library-flag";
import type { EvalSuite } from "../evals/types";
import { listRunFindings } from "./review-api";
import { FindingEvaluatorDraft } from "./finding-evaluator-draft";
import { FindingVerification } from "./finding-verification";
import type { FindingScope, Resolution } from "./finding-follow-up-api";

type Props = {
  findingId: string;
  projectId: string;
  suiteId: string;
  runId: string;
};

export function FindingFollowUpActions(props: Props) {
  if (import.meta.env.VITE_MCPJAM_PRIVATE_EVAL_AUTHORING !== "true")
    return null;
  return <PreviewActions key={JSON.stringify(props)} {...props} />;
}

function PreviewActions({ projectId, suiteId, findingId, runId }: Props) {
  const enabled = useEvalsPreview(projectId);
  const library = useEvaluatorLibraryEnabled();
  const [mode, setMode] = useState<"create" | "verify">();
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [saved, setSaved] = useState(false);
  if (enabled !== true) return null;
  const close = () => {
    setDirty(false);
    setMode(undefined);
    setDiscard(false);
  };
  const scope = { projectId, suiteId, findingId, sourceRunId: runId };
  return (
    <>
      {library && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setSaved(false);
            setMode("create");
          }}
        >
          Create evaluator
        </Button>
      )}
      <Button size="sm" variant="outline" onClick={() => setMode("verify")}>
        Verify fix
      </Button>
      {saved && (
        <span role="status" className="text-xs text-muted-foreground">
          Evaluator saved
        </span>
      )}
      {mode && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              if (dirty) setDiscard(true);
              else close();
            }
          }}
        >
          <DialogContent className="grid h-[42rem] max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-[52rem]">
            <ErrorBoundary
              fallback={
                <p role="alert" className="p-5">
                  Couldn’t load this finding. Check your access and reopen it.
                </p>
              }
            >
              <FollowUp
                scope={scope}
                create={mode === "create"}
                library={library}
                onDirtyChange={setDirty}
                onSaved={() => {
                  close();
                  setSaved(true);
                }}
              />
            </ErrorBoundary>
          </DialogContent>
          <AlertDialog open={discard} onOpenChange={setDiscard}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Discard evaluator draft?</AlertDialogTitle>
                <AlertDialogDescription>
                  Your changes haven’t been saved to the Benchmark.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep editing</AlertDialogCancel>
                <AlertDialogAction onClick={close}>
                  Discard draft
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </Dialog>
      )}
    </>
  );
}

function FollowUp({
  scope,
  create,
  library,
  onDirtyChange,
  onSaved,
}: {
  scope: FindingScope;
  create: boolean;
  library: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
}) {
  const resolution = useSoftQuery<Resolution | null>(
    "reviewFindings:getResolution",
    create && library ? { ...scope, includeDraftTools: true } : scope,
  );
  const found = useQuery(listRunFindings, {
    runId: scope.sourceRunId,
    runKind: "eval",
  });
  const finding = found?.findings.find(
    (item) => item._id === scope.findingId && item.status === "accepted",
  );
  const suite = useSoftQuery<EvalSuite | null>(
    "testSuites:getTestSuite",
    resolution.data && finding ? { suiteId: scope.suiteId } : "skip",
  );
  const denied =
    resolution.error ||
    resolution.data === null ||
    (found && !finding) ||
    suite.error ||
    suite.data === null ||
    (suite.data &&
      (suite.data._id !== scope.suiteId ||
        suite.data.projectId !== scope.projectId));
  const ready = !denied && suite.data && resolution.data && finding;
  return (
    <>
      <DialogHeader className="border-b px-5 py-4 pr-12 text-left">
        <DialogTitle>{create ? "Create evaluator" : "Verify fix"}</DialogTitle>
        <DialogDescription className="max-h-24 overflow-auto break-words">
          {ready
            ? `${finding?.title} · ${suite.data?.name} · Revision ${resolution.data?.revisionNumber}`
            : "Accepted finding"}
        </DialogDescription>
      </DialogHeader>
      {denied ? (
        <p className="p-5" role="alert">
          This finding is unavailable. Check your access and reopen Review.
        </p>
      ) : !ready || !suite.data || !resolution.data ? (
        <p className="p-5" role="status">
          Loading finding…
        </p>
      ) : !create ? (
        <FindingVerification scope={scope} resolution={resolution.data} />
      ) : !library || resolution.data.link ? (
        <p className="p-5">
          {resolution.data.link
            ? "This finding already has a linked assertion. Choose Verify fix to review it."
            : "The evaluator library is unavailable. Check your access before creating another draft."}
        </p>
      ) : (
        <FindingEvaluatorDraft
          scope={scope}
          suite={suite.data}
          acceptedAt={resolution.data.acceptedAt}
          draftTools={resolution.data.draftTools}
          revision={resolution.data.revisionNumber}
          onDirtyChange={onDirtyChange}
          onSaved={onSaved}
        />
      )}
    </>
  );
}
