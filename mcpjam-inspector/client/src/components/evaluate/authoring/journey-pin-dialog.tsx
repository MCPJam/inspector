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
import { useSoftQuery } from "@/hooks/use-soft-query";
import { convexErrMessage } from "@/lib/convex-error";
import { isCiOwnedSuite } from "@/lib/evals/is-ci-owned-suite";
import { JourneyRunReview } from "../journey-run-review";
import type { Revision } from "./authoring-api";
import { benchmarkApi } from "./benchmark-api";
import { createAndPinJourneyCase, newJourneyCaseInput } from "./new-journey-case";
import {
  isSdkManagedCase,
  readPinSelection,
  updateTestCase,
  type BenchmarkCase,
} from "./journey-pin-api";

type ReviewedCase = Awaited<ReturnType<typeof readPinSelection>>;

export function JourneyPinDialog(props: ComponentProps<typeof ProjectJourneyPinDialog>) {
  return <ProjectJourneyPinDialog key={props.projectId} {...props} />;
}

function ProjectJourneyPinDialog({
  projectId,
  revision,
  disabled,
  intent = "pin",
  initialSuiteId = "",
  initialCaseId = "",
  onResult,
  onCaseSelected,
}: {
  projectId: string;
  revision: Revision;
  disabled: boolean;
  intent?: "pin" | "run";
  initialSuiteId?: string;
  initialCaseId?: string;
  onResult?: (suiteId: string, runId: string) => void;
  onCaseSelected?: (suiteId: string, caseId?: string) => void;
}) {
  const client = useConvex();
  const update = useMutation(updateTestCase);
  const createCase = useMutation(benchmarkApi.createCase);
  const createKeys = useRef(new Map<string, string>());
  const benchmarkLabel = useId();
  const caseLabel = useId();
  const pending = useRef(false);
  const [open, setOpen] = useState(false);
  const [suiteId, setSuiteId] = useState(initialSuiteId);
  const [caseId, setCaseId] = useState(initialCaseId);
  const [review, setReview] = useState<ReviewedCase | null>(null);
  const [busy, setBusy] = useState<"review" | "pin" | null>(null);
  const [error, setError] = useState("");
  const [pinned, setPinned] = useState(false);
  const [newCaseReviewed, setNewCaseReviewed] = useState(false);
  const [reviewingRun, setReviewingRun] = useState(intent === "run" && !!initialSuiteId && !!initialCaseId);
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
  const eligibleCases = selectedBenchmark ? cases.data?.filter(
    (row) => row.testSuiteId === suiteId && !isSdkManagedCase(row) &&
      (!running || row.evalScenarioRevisionId === revision._id),
  ) : undefined;
  const selectedCase = eligibleCases?.find((row) => row._id === caseId);
  const selectionReady = Boolean(!disabled && selectedCase && !cases.error && !overview.error);
  const readError = overview.error || cases.error;
  const adoption = review?.adoption;
  const resetReview = () => {
    setReview(null);
    setError("");
    setPinned(false);
    setNewCaseReviewed(false);
  };
  const readCase = async () => {
    if (disabled || !selectedBenchmark || (!selectedCase && caseId !== "new") || pending.current) return;
    pending.current = true;
    resetReview();
    setBusy("review");
    try {
      if (caseId === "new") {
        newJourneyCaseInput(revision);
        setNewCaseReviewed(true);
        return;
      }
      setReview(
        await readPinSelection(client, projectId, suiteId, caseId, revision),
      );
    } catch (cause) {
      setError(convexErrMessage(cause, "Couldn’t read this case. Try again."));
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };
  const createAndPin = async () => {
    if (disabled || !selectedBenchmark || caseId !== "new" || !newCaseReviewed || pending.current) return;
    pending.current = true;
    setBusy("pin");
    setError("");
    let created = false;
    try {
      const idempotencyKey = createKeys.current.get(suiteId) ?? crypto.randomUUID();
      createKeys.current.set(suiteId, idempotencyKey);
      await createAndPinJourneyCase({ client, create: createCase, update, projectId, suiteId, revision, idempotencyKey, onCreated: (id) => {
        created = true;
        createKeys.current.delete(suiteId);
        setCaseId(id);
        setNewCaseReviewed(false);
        onCaseSelected?.(suiteId, id);
      } });
      setPinned(true);
    } catch (cause) {
      const reason = convexErrMessage(cause, "Try again to recover this case.");
      setError(created ? `The case was created, but its pin wasn't confirmed. Review this same case to recover. ${reason}` : reason);
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };
  const pin = async () => {
    if (disabled || !adoption || !selectedBenchmark || !selectedCase || pending.current)
      return;
    pending.current = true;
    setBusy("pin");
    setError("");
    try {
      const row = await update(adoption);
      if (row._id !== caseId || row.evalScenarioRevisionId !== revision._id)
        throw new Error("Couldn’t confirm the pin. Refresh the case to check it.");
      setPinned(true);
    } catch (cause) {
      setError(convexErrMessage(cause, "Couldn’t pin this revision. Try again."));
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
        setCaseId(initialCaseId);
        resetReview();
        setReviewingRun(intent === "run" && !!initialSuiteId && !!initialCaseId);
        setOpen(nextOpen);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" disabled={disabled}>
          {running ? "Run journey" : "Pin to Benchmark"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        {reviewingRun && selectedBenchmark ? (
          <>
            <DialogHeader>
              <DialogTitle>Review Journey run</DialogTitle>
              <DialogDescription>
                {selectedBenchmark.name} · {revision.content.caseDefinition.title}
              </DialogDescription>
            </DialogHeader>
            <JourneyRunReview
              key={JSON.stringify([projectId, selectedBenchmark._id, caseId, revision._id])}
              projectId={projectId}
              suite={selectedBenchmark}
              caseId={caseId}
              revisionId={revision._id}
              revision={revision.revision}
              pinned={selectionReady && selectedCase?.evalScenarioRevisionId === revision._id}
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
              <DialogTitle>{running ? "Choose a pinned case" : "Pin Journey revision"}</DialogTitle>
              <DialogDescription className="break-words">
                {running
                  ? `Choose a case pinned to revision ${revision.revision}.`
                  : `Choose a Benchmark case for ${revision.content.caseDefinition.title}, revision ${revision.revision}. Pinning updates the case without starting a run.`}
              </DialogDescription>
            </DialogHeader>
            <div className="grid min-w-0 gap-4">
              <div className="grid min-w-0 gap-2">
                <Label htmlFor={benchmarkLabel}>Benchmark</Label>
                <Select
                  value={suiteId}
                  onValueChange={(id) => {
                    setSuiteId(id);
                    setCaseId("");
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
              <div className="grid min-w-0 gap-2">
                <Label htmlFor={caseLabel}>Case</Label>
                <Select
                  value={caseId}
                  onValueChange={(id) => {
                    setCaseId(id);
                    resetReview();
                    onCaseSelected?.(suiteId, id === "new" ? undefined : id);
                  }}
                  disabled={busy !== null || !suiteId || !cases.data || !!cases.error}
                >
                  <SelectTrigger id={caseLabel} className="w-full min-w-0">
                    <SelectValue placeholder="Choose a case" />
                  </SelectTrigger>
                  <SelectContent>
                    {!running && <SelectItem value="new">Create a new case</SelectItem>}
                    {eligibleCases?.map((row) => (
                      <SelectItem key={row._id} value={row._id}>
                        {row.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selectedBenchmark && !eligibleCases && !cases.error && (
                  <p role="status" className="text-sm text-muted-foreground">
                    Loading cases…
                  </p>
                )}
                {suiteId && eligibleCases?.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    {running
                      ? "Pin this Journey revision to a case in this Benchmark first."
                      : "Choose Create a new case to add this Journey to the Benchmark."}
                  </p>
                )}
              </div>
              {readError && (
                <p role="alert" className="text-sm text-destructive">
                  Couldn’t load Benchmark cases. Close this dialog and try again.
                </p>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              {newCaseReviewed && (
                <div role="status" className="space-y-2 text-sm text-muted-foreground">
                  <p>Create “{revision.content.caseDefinition.title}” in {selectedBenchmark?.name} and pin revision {revision.revision}.</p>
                  <p>{createKeys.current.has(suiteId) ? "The previous creation wasn't confirmed. Confirm again to recover that same case, not create another." : "Nothing is created until you confirm."}</p>
                  <p className="whitespace-pre-wrap">{revision.goal.goal}</p>
                  <p>If pinning fails, the case keeps the Journey's prompts and goal. Review that same case to finish pinning.</p>
                </div>
              )}
              {pinned || (review && !adoption) ? (
                <p role="status" className="text-sm">
                  Revision {revision.revision} is pinned to this case.
                </p>
              ) : review ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {review.previousRevision === undefined
                    ? "This case has no Journey pin."
                    : `This case uses revision ${review.previousRevision}.`}{" "}
                  Pinning replaces the case title, query, expected output, steps,
                  input answers, tool approvals, intent, scenario, and negative test setting.
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline" disabled={busy !== null}>
                  {pinned ? "Done" : "Close"}
                </Button>
              </DialogClose>
              {(running || pinned || (review && !adoption)) && (
                <Button
                  disabled={!selectedBenchmark || !selectionReady}
                  onClick={() => setReviewingRun(true)}
                >
                  Review run
                </Button>
              )}
              {!running && !pinned && !newCaseReviewed && (adoption || !review) && (
                <Button
                  variant={adoption ? "outline" : "default"}
                  disabled={disabled || !selectedBenchmark || (!selectedCase && caseId !== "new") || busy !== null || !!readError}
                  onClick={readCase}
                >
                  {busy === "review" ? "Reading case…" : adoption ? "Refresh case" : caseId === "new" ? "Review new case" : "Review case"}
                </Button>
              )}
              {!running && newCaseReviewed && (
                <Button disabled={disabled || busy !== null || !!readError} onClick={createAndPin}>
                  {busy === "pin" ? "Creating and pinning…" : "Create and pin"}
                </Button>
              )}
              {!running && !pinned && adoption && (
                <Button
                  disabled={disabled || !selectedBenchmark || !selectedCase || busy !== null || !!readError}
                  onClick={pin}
                >
                  {busy === "pin" ? "Pinning…" : "Pin revision"}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
