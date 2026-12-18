import { useId, useRef, useState, type ComponentProps } from "react";
import { useConvex, useMutation } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@mcpjam/design-system/dialog";
import { Label } from "@mcpjam/design-system/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import type { EvalSuiteOverviewEntry } from "@/components/evals/types";
import { ErrorCard } from "@/components/ui/error-card";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { convexErrMessage } from "@/lib/convex-error";
import { isCiOwnedSuite } from "@/lib/evals/is-ci-owned-suite";
import { JourneyRunReview } from "../journey-run-review";
import type { Revision } from "./authoring-api";
import {
  isSdkManagedCase,
  readPinSelection,
  addJourney,
  type JourneyPin,
  type BenchmarkCase,
} from "./journey-pin-api";

type ReviewedCase = Awaited<ReturnType<typeof readPinSelection>>;

export function JourneyPinDialog(
  props: ComponentProps<typeof ProjectJourneyPinDialog>,
) {
  return (
    <ProjectJourneyPinDialog
      key={JSON.stringify([props.projectId, props.revision._id])}
      {...props}
    />
  );
}

function ProjectJourneyPinDialog({
  projectId,
  revision,
  disabled,
  intent = "pin",
  benchmarkRun,
  initialSuiteId = "",
  initialCaseId = "",
  onResult,
  onCaseSelected,
}: {
  projectId: string;
  revision: Revision;
  disabled: boolean;
  intent?: "pin" | "run";
  benchmarkRun?: boolean;
  initialSuiteId?: string;
  initialCaseId?: string;
  onResult?: (suiteId: string, runId: string) => void;
  onCaseSelected?: (suiteId: string, caseId?: string) => void;
}) {
  const client = useConvex();
  const save = useMutation(addJourney);
  const benchmarkLabel = useId();
  const caseLabel = useId();
  const pending = useRef(false);
  const [open, setOpen] = useState(false);
  const [suiteId, setSuiteId] = useState(initialSuiteId);
  const [legacyId, setLegacyId] = useState("");
  const [legacy, setLegacy] = useState(false);
  const [review, setReview] = useState<ReviewedCase | null>(null);
  const [busy, setBusy] = useState<"review" | "pin" | null>(null);
  const [error, setError] = useState("");
  const [pinned, setPinned] = useState(false);

  const [reviewingRun, setReviewingRun] = useState(
    intent === "run" && !!initialSuiteId && !!initialCaseId,
  );
  const [startingRun, setStartingRun] = useState(false);
  const running = intent === "run";
  const overview = useSoftQuery<EvalSuiteOverviewEntry[]>(
    "testSuites:getTestSuitesOverview",
    open ? { projectId } : "skip",
  );
  const benchmarks = overview.data
    ?.map(({ suite }) => suite)
    .filter((suite) => suite.projectId === projectId && !isCiOwnedSuite(suite));
  const selectedBenchmark = benchmarks?.find((suite) => suite._id === suiteId);
  const cases = useSoftQuery<BenchmarkCase[]>(
    "testSuites:listTestCases",
    open && selectedBenchmark ? { suiteId: selectedBenchmark._id } : "skip",
  );
  const linkedCaseId = suiteId === initialSuiteId ? initialCaseId : "";
  const explicitRun = running && !!suiteId && !!linkedCaseId;
  const pin = useSoftQuery<JourneyPin | null>(
    "testSuites:getJourneyPin",
    open && selectedBenchmark && !explicitRun
      ? { projectId, suiteId, revisionId: revision._id }
      : "skip",
  );
  const match = pin.data;
  const legacyCases = cases.data?.filter(
    (row) =>
      row.testSuiteId === suiteId &&
      !row.evalScenarioRevisionId &&
      !isSdkManagedCase(row),
  );
  const legacyCase = legacyCases?.find((row) => row._id === legacyId);
  const caseId = explicitRun ? linkedCaseId : (match?.testCaseId ?? "");
  const expectedRevision = explicitRun ? revision._id : match?.previous;
  const selectedCase = cases.data?.find(
    (row) =>
      row.testSuiteId === suiteId &&
      row._id === caseId &&
      !isSdkManagedCase(row) &&
      row.evalScenarioRevisionId === expectedRevision,
  );
  const readError = overview.error || cases.error || pin.error;
  const ready =
    !!selectedBenchmark &&
    !readError &&
    !!cases.data &&
    (explicitRun || match === null || !!selectedCase);
  const current = selectedCase?.evalScenarioRevisionId === revision._id;
  const staleLink = !!linkedCaseId && selectedCase?._id !== linkedCaseId;
  const selectionReady = ready && current && !disabled && !staleLink;
  const adopting = legacy && match === null;
  const canWrite =
    ready &&
    !running &&
    !staleLink &&
    !disabled &&
    !pinned &&
    !current &&
    (!match || match.revision < revision.revision);
  const resetReview = () => {
    setLegacyId("");
    setLegacy(false);
    setReview(null);
    setError("");
    setPinned(false);
  };
  const confirm = async () => {
    if (!canWrite || pending.current || (adopting && !legacyCase)) return;
    pending.current = true;
    setError("");
    try {
      if (adopting && !review) {
        setBusy("review");
        const result = await readPinSelection(
          client,
          projectId,
          suiteId,
          legacyId,
          revision,
        );
        if (!result.adoption || result.adoption.adoptJourney.previous !== null)
          throw new Error("This test changed. Choose a standalone test again.");
        setReview(result);
        return;
      }
      setBusy("pin");
      const target = match
        ? {
            testCaseId: caseId,
            previous: match.previous,
            expectedCaseRevisionNumber: match.revisionNumber,
          }
        : adopting && review?.adoption
          ? {
              testCaseId: legacyId,
              previous: null,
              expectedCaseRevisionNumber:
                review.adoption.adoptJourney.expectedCaseRevisionNumber,
            }
          : undefined;
      const id = await save({
        projectId,
        suiteId,
        revisionId: revision._id,
        target,
      });
      if (!id || (target && id !== target.testCaseId))
        throw new Error("Reopen the Benchmark to check the saved revision.");
      setPinned(true);
      onCaseSelected?.(suiteId, id);
    } catch (cause) {
      setError(
        convexErrMessage(
          cause,
          "Couldn’t confirm the revision. Reopen the Benchmark to check it.",
        ),
      );
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (pending.current || startingRun) return;
        setSuiteId(initialSuiteId);
        resetReview();
        setReviewingRun(
          intent === "run" && !!initialSuiteId && !!initialCaseId,
        );
        setOpen(nextOpen);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" disabled={disabled}>
          {running ? "Run journey" : "Choose Benchmark"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        {reviewingRun && selectedBenchmark && selectionReady ? (
          <>
            <DialogHeader>
              <DialogTitle>Review Journey run</DialogTitle>
              <DialogDescription>
                {selectedBenchmark.name} ·{" "}
                {revision.content.caseDefinition.title}
              </DialogDescription>
            </DialogHeader>
            <JourneyRunReview
              key={JSON.stringify([
                projectId,
                selectedBenchmark._id,
                caseId,
                revision._id,
              ])}
              projectId={projectId}
              suite={selectedBenchmark}
              caseId={caseId}
              revisionId={revision._id}
              persona={revision.persona}
              revision={revision.revision}
              pinned={selectionReady}
              benchmarkRun={benchmarkRun}
              steps={revision.content.caseDefinition.steps}
              caseChecks={selectedCase}
              onStartingChange={setStartingRun}
              onBack={() => setReviewingRun(false)}
              onResult={onResult}
            />
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {running ? "Run Journey" : "Choose Benchmark"}
              </DialogTitle>
              <DialogDescription className="break-words">
                {revision.content.caseDefinition.title} · Revision{" "}
                {revision.revision}
              </DialogDescription>
            </DialogHeader>
            <div className="grid min-w-0 gap-4">
              <div className="grid min-w-0 gap-2">
                <Label htmlFor={benchmarkLabel}>Benchmark</Label>
                <Select
                  value={suiteId}
                  onValueChange={(id) => {
                    setSuiteId(id);

                    resetReview();
                    onCaseSelected?.(id);
                  }}
                  disabled={busy !== null || !benchmarks?.length}
                >
                  <SelectTrigger id={benchmarkLabel} className="w-full min-w-0">
                    <SelectValue placeholder="Choose a Benchmark" />
                  </SelectTrigger>
                  <SelectContent>
                    {benchmarks?.map((suite) => (
                      <SelectItem key={suite._id} value={suite._id}>
                        {suite.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!benchmarks && !overview.error && (
                  <p role="status" className="text-sm text-muted-foreground">
                    Loading Benchmarks…
                  </p>
                )}
                {benchmarks?.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    Create an editable Benchmark in this project first.
                  </p>
                )}
              </div>
              {selectedBenchmark && !ready && !readError && (
                <p role="status">Checking Journey…</p>
              )}
              {(readError || error) && (
                <ErrorCard
                  error={
                    readError
                      ? convexErrMessage(
                          readError,
                          "Couldn’t load this Benchmark. Reopen it to try again.",
                        )
                      : error
                  }
                  density="card"
                  action={{
                    label: "Choose another Benchmark",
                    onClick: () => {
                      setSuiteId("");
                      resetReview();
                      setReviewingRun(false);
                    },
                  }}
                />
              )}
              {ready && (
                <div className="space-y-2 text-sm">
                  <p className="whitespace-pre-wrap break-words">
                    {revision.goal.goal}
                  </p>
                  <p role="status" className="text-muted-foreground">
                    {staleLink
                      ? "This link no longer matches the Benchmark. Reopen the Journey from the Benchmark."
                      : current || match
                        ? `This Benchmark uses revision ${match?.revision ?? revision.revision}.`
                        : running
                          ? "Add this Journey to the Benchmark first."
                          : "Adding this Journey won’t start a run."}
                  </p>
                  {canWrite && match && (
                    <p>
                      Update to revision {revision.revision} for future runs.
                      Past results and other Benchmarks stay unchanged.
                    </p>
                  )}
                </div>
              )}
              {canWrite && !match && !!legacyCases?.length && (
                <div className="grid gap-2">
                  <Button
                    variant="link"
                    className="justify-self-start px-0"
                    disabled={!!busy}
                    onClick={() => {
                      resetReview();
                      setLegacy(!legacy);
                    }}
                  >
                    {legacy
                      ? "Add as new instead"
                      : "Use a standalone test instead"}
                  </Button>
                  {legacy && (
                    <>
                      <Label htmlFor={caseLabel}>Standalone test</Label>
                      <Select
                        value={legacyId}
                        disabled={!!busy}
                        onValueChange={(id) => {
                          setLegacyId(id);
                          setReview(null);
                          setError("");
                        }}
                      >
                        <SelectTrigger id={caseLabel}>
                          <SelectValue placeholder="Choose a test" />
                        </SelectTrigger>
                        <SelectContent>
                          {legacyCases.map((row) => (
                            <SelectItem key={row._id} value={row._id}>
                              {row.title}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {review && (
                        <p className="text-sm text-muted-foreground">
                          This replaces the title, query, expected output,
                          steps, input answers, tool approvals, intent,
                          scenario, and negative test setting. Past runs stay
                          unchanged.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline" disabled={!!busy}>
                  {pinned ? "Done" : "Close"}
                </Button>
              </DialogClose>
              {selectionReady && (
                <Button onClick={() => setReviewingRun(true)}>
                  Review run
                </Button>
              )}
              {canWrite && (
                <Button
                  key={match?.previous ?? (adopting ? "legacy" : "add")}
                  disabled={!!busy || (adopting && !legacyCase)}
                  onClick={confirm}
                >
                  {busy
                    ? "Working…"
                    : match
                      ? "Update revision"
                      : adopting
                        ? review
                          ? "Replace test"
                          : "Review test"
                        : "Add Journey"}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
