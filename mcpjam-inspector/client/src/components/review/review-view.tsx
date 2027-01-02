import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { FileText, Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { cn } from "@/lib/utils";
import { Progress } from "@mcpjam/design-system/progress";
import { ErrorBoundary } from "../ui/error-boundary";
import { ErrorCard } from "../ui/error-card";
import { EmptyState } from "../ui/empty-state";
import {
  FIX_OPTIONS,
  addNote,
  decideFinding,
  decisionStatus,
  getCurrentUser,
  getQueue,
  listRunFindings,
  listRunNotes,
  proposeFindings,
  undoFinding,
  type FixIn,
  type NoteAnchor,
  type SessionNote,
} from "./review-api";
import { buildCards, type SortCard } from "./review-cards";
import { NotesPane } from "./review-notes";
import { Kbd, KeyBar, reviewError } from "./review-parts";
import { ReviewQueue, orderItems, type Mark } from "./review-queue";
import { useProjectMembers } from "@/hooks/useProjects";
import {
  ReviewOverview,
  SessionReader,
  turnCountOf,
  useTraces,
} from "./review-reader";
import { ResultStep } from "./review-result";
import { SortStep } from "./review-sort";

type Step = "queue" | "sort" | "result";

type ReviewProps = {
  decision?: { suiteId: string; findingId: string; decidedAt: string | null };
  blind?: boolean;
  preview?: boolean;
  runId: string;
  projectId?: string;
  /** The names of the servers the run used, so Climb offers only those. */
  serverNames?: string[];
  suiteId?: string;
  findingAction?: (findingId: string) => ReactNode;
  journeyClimbAction?: ReactNode;
};

export function ReviewView(props: ReviewProps) {
  return (
    <ErrorBoundary
      name="review"
      fallback={({ error, reset }) => (
        <div className="p-6">
          <ErrorCard
            error={reviewError(
              "Couldn't load the review",
              "Retry, or reload the page. Your notes are saved.",
              error,
            )}
            onRetry={reset}
            density="card"
          />
        </div>
      )}
    >
      <ReviewBody
        key={props.blind ? JSON.stringify([props.projectId, props.runId, props.decision]) : "ordinary"}
        {...props}
      />
    </ErrorBoundary>
  );
}

function ReviewBody({
  decision,
  blind = false,
  preview = false,
  runId,
  projectId,
  serverNames,
  suiteId,
  findingAction,
  journeyClimbAction,
}: ReviewProps) {
  const run = useMemo(() => ({ runKind: "eval" as const, runId }), [runId]);
  const queue = useQuery(getQueue, { runId });
  const notes = useQuery(listRunNotes, run);
  const me = useQuery(getCurrentUser, {})?._id;
  const { members } = useProjectMembers({
    isAuthenticated: true,
    projectId: projectId ?? null,
  });
  const found = useQuery(listRunFindings, run);
  const add = useMutation(addNote);
  const decide = useMutation(decideFinding);
  const undo = useMutation(undoFinding);
  const propose = useMutation(proposeFindings);

  const [step, setStepState] = useState<Step>("queue");
  const [confirmSort, setConfirmSort] = useState(false);
  const [currentId, setCurrentId] = useState<string | null>(null);
  // The session whose note composer is open, so a save that ends after the
  // member moved on closes only its own session's composer.
  const [composing, setComposing] = useState<string | null>(null);
  const { traces, load } = useTraces();
  const [fixes, setFixes] = useState<Record<string, FixIn>>({});
  const [focusId, setFocusId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{
    what: string;
    next: string;
    cause: unknown;
  } | null>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  // The button that changes the step unmounts with it, and focus would fall to the
  // page, where the keys do nothing. Keep focus on the view.
  const setStep = (next: Step) => {
    setStepState(next);
    viewRef.current?.focus();
  };

  const attempt = useCallback(
    async (
      what: string,
      next: string,
      fn: () => Promise<unknown>,
    ): Promise<boolean> => {
      try {
        setFailure(null);
        await fn();
        return true;
      } catch (cause) {
        setFailure({ what, next, cause });
        return false;
      }
    },
    [],
  );

  const requestSort = () => blind ? setConfirmSort(true) : setStep("sort");
  const items = useMemo(() => {
    const sample = queue?.items ?? [];
    return blind
      ? [...sample].sort((a, b) => a.sessionId.localeCompare(b.sessionId))
      : orderItems(sample);
  }, [blind, queue]);
  const linked = preview && blind && step !== "queue" ? decision : undefined;
  const readStatus = useMutation(decisionStatus);
  const [verified, setVerified] = useState(false);
  const reveal = async () => {
    if (preview && decision && projectId && decision.suiteId && decision.findingId) {
      const { suiteId, findingId, decidedAt } = decision;
      if (decidedAt === null ||
          (/^[1-9]\d*$/.test(decidedAt) && Number.isSafeInteger(Number(decidedAt)))) {
        const ok = await attempt(
          "Couldn't check this decision. Try again.",
          "If that fails, open Review from the Benchmark.",
          async () => {
            const status = await readStatus({
              projectId, suiteId, runId, findingId,
              ...(decidedAt === null ? {} : { decidedAt: Number(decidedAt) }),
            });
            setVerified(status.status !== "stale" && status.findingId === findingId);
          },
        );
        if (!ok) return;
      }
    }
    setStep("sort");
  };
  const currentDecision = linked && found?.findings.find((f) => f._id === linked.findingId);
  const matches = verified && currentDecision && currentDecision.status !== "merged" &&
    (linked?.decidedAt === null ||
      (currentDecision.status === "accepted" && currentDecision.decidedAt === Number(linked?.decidedAt)));
  const allCards = useMemo(
    () => buildCards(found?.suggestions ?? [], found?.findings ?? []),
    [found],
  );
  const cards = linked
    ? allCards.filter((card) =>
        matches &&
        (card.findingId ?? card.decidedId) === linked.findingId)
    : allCards;
  const allNotes = notes ?? [];
  // Members review a run together, but each reads it for themselves: another
  // member's notes don't mark a session read for you.
  const isMine = (n: SessionNote) =>
    me !== undefined && n.authorUserId === me && n.kind !== "suggested";
  const authorOf = (n: SessionNote) =>
    n.authorUserId === me
      ? "You"
      : (members?.find((m) => m.userId === n.authorUserId)?.user?.name ?? null);
  const markOf = (sessionId: string): Mark => {
    const mine = allNotes.filter((n) => n.sessionId === sessionId && isMine(n));
    return mine.some((n) => n.kind === "note")
      ? "noted"
      : mine.length > 0
        ? "clear"
        : "unread";
  };
  const index = items.findIndex((i) => i.sessionId === currentId);
  const current = index >= 0 ? items[index] : null;
  const read = items.filter((i) => markOf(i.sessionId) !== "unread").length;
  const withNotes = items.filter((i) => markOf(i.sessionId) === "noted").length;

  const select = (id: string | null, force = false) => {
    setComposing(null);
    setCurrentId(id);
    const iterationId = items.find((i) => i.sessionId === id)?.iterationId;
    if (iterationId && (force || !traces[iterationId])) load(iterationId);
  };
  const go = (delta: number) => {
    const next = Math.min(
      items.length - 1,
      Math.max(0, (index < 0 ? -1 : index) + delta),
    );
    select(items[next]?.sessionId ?? null);
  };
  const noteOn = async (
    kind: "note" | "nothing_to_note",
    anchor: NoteAnchor,
    body: string,
    advance = false,
  ) => {
    if (!current) return;
    const { sessionId } = current;
    const saving = attempt(
      "Couldn't save the note",
      "Try again. Nothing was lost on this page.",
      () => add({ sessionId, kind, anchor, body }),
    );
    if (advance) go(1);
    // The draft stays open until the note is saved, so a failed save keeps it.
    if (await saving) {
      setComposing((open) => (open === sessionId ? null : open));
    }
  };
  const decideCard = (card: SortCard, decision: "accept" | "dismiss") =>
    attempt(
      decision === "accept"
        ? "Couldn't accept the finding"
        : "Couldn't dismiss the finding",
      "Try again. If it keeps failing, reload the page.",
      () =>
        decide({
          ...(card.findingId
            ? { findingId: card.findingId }
            : { suggestion: { ...run, id: card.suggestionId ?? "" } }),
          decision,
          ...(decision === "accept"
            ? { fixIn: fixes[card.id] ?? "unknown" }
            : {}),
        }),
    );
  const undoCard = (card: SortCard) =>
    card.decidedId
      ? attempt("Couldn't undo the decision", "Try undoing it again.", () =>
          undo({ findingId: card.decidedId ?? "" }),
        )
      : undefined;
  const createFinding = (
    title: string,
    noteIds: string[],
    fixIn: FixIn,
    sessionIds: string[] = [],
  ) =>
    attempt(
      "Couldn't add the finding. Try adding it again.",
      "Your notes are saved.",
      async () => {
        const [findingId] = await propose({
          ...run,
          findings: [
            { title, noteIds, ...(sessionIds.length ? { sessionIds } : {}) },
          ],
        });
        await decide({ findingId, decision: "accept", fixIn });
      },
    );

  const onKey = (e: KeyboardEvent) => {
    if (confirmSort) return;
    const t = e.target as HTMLElement;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)
      return;
    if (t.closest?.('[role="listbox"], [role="menu"]')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (step === "queue") {
      if (k === "j") return go(1);
      if (k === "k") return go(-1);
      if (k === "s") return requestSort();
      if (!current) return;
      if (k === "n")
        return (e.preventDefault(), setComposing(current.sessionId));
      if (k === "x")
        return void noteOn("nothing_to_note", { kind: "session" }, "", true);
    } else if (step === "sort") {
      // The first card shows as focused before any key moves it, so keys act on it too.
      const at = cards.findIndex((c) => c.id === (focusId ?? cards[0]?.id));
      const card = cards[at];
      if (k === "j")
        return setFocusId(
          cards[Math.min(cards.length - 1, at + 1)]?.id ?? null,
        );
      if (k === "k") return setFocusId(cards[Math.max(0, at - 1)]?.id ?? null);
      if (!card) return;
      if (k === "a" && card.status === "open")
        return void decideCard(card, "accept");
      if (k === "d" && card.status === "open")
        return void decideCard(card, "dismiss");
      if (k === "u") return void undoCard(card);
      if (k === "w" && card.status === "open") {
        const order = FIX_OPTIONS.map((o) => o.id);
        const next =
          order[
            (order.indexOf(fixes[card.id] ?? "unknown") + 1) % order.length
          ];
        setFixes((f) => ({ ...f, [card.id]: next }));
      }
    }
  };
  if (!queue || !notes || !found) {
    return (
      <div
        className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"
        data-testid="review-loading"
      >
        <Loader2 className="size-4 animate-spin" aria-hidden /> Loading the
        review...
      </div>
    );
  }
  if (queue.items.length === 0) {
    return (
      <EmptyState
        icon={FileText}
        title="This run has no sessions to review"
        description="Open the Results tab to see what the run did. Sessions appear here once the run has a recorded session."
        className="flex-1 py-16"
      />
    );
  }

  if (linked && !cards.length) {
    return <p role="status">This decision is no longer available. Open Review from the Benchmark.</p>;
  }

  const noteCountOf = (id: string) =>
    allNotes.filter((n) => n.sessionId === id);
  const guess =
    current &&
    found.suggestions.find((s) =>
      s.affected.some((a) => a.sessionId === current.sessionId),
    );
  const body =
    step === "sort" ? (
      <SortStep
        discovery={
          preview && blind && projectId && me
            ? { projectId, runId, userId: me }
            : undefined
        }
        cards={cards}
        notes={allNotes.filter((n) => n.kind !== "suggested")}
        fixes={fixes}
        focusId={focusId ?? cards[0]?.id ?? null}
        onFocus={setFocusId}
        onFix={(id, v) => setFixes((f) => ({ ...f, [id]: v }))}
        onAccept={(c) => void decideCard(c, "accept")}
        onDismiss={(c) => void decideCard(c, "dismiss")}
        onUndo={undoCard}
        onCreate={createFinding}
        onBack={() => setStep("queue")}
        onFinish={() => setStep("result")}
      />
    ) : step === "result" ? (
      <ResultStep
        cards={cards}
        noteCount={allNotes.filter((n) => n.kind === "note").length}
        onBackToSort={() => setStep("sort")}
        projectId={projectId}
        runId={runId}
        serverNames={serverNames}
        suiteId={suiteId}
        findingAction={findingAction}
        journeyClimbAction={journeyClimbAction}
      />
    ) : (
      <>
        <aside className="flex min-h-0 w-[300px] shrink-0 flex-col border-r border-border @max-[960px]/blind:max-h-[30%] @max-[960px]/blind:w-full @max-[960px]/blind:border-r-0 @max-[960px]/blind:border-b">
          <div className="border-b border-border px-3 py-3 @max-[960px]/blind:flex @max-[960px]/blind:items-center @max-[960px]/blind:justify-between @max-[960px]/blind:gap-2 @max-[960px]/blind:py-2">
            <p className="text-sm font-medium" data-testid="progress">
              {read} of {items.length} read, {withNotes} with notes
            </p>
            <Progress
              value={(read / items.length) * 100}
              className="mt-2 h-1.5 @max-[960px]/blind:hidden"
            />
            <Button
              size="sm"
              variant="outline"
              className="mt-2 @max-[960px]/blind:mt-0"
              onClick={requestSort}
            >
              Sort your notes <Kbd>S</Kbd>
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <ReviewQueue
              blind={blind}
              items={items}
              currentId={currentId}
              markOf={markOf}
              onPick={(id) => select(id)}
            />
          </div>
        </aside>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {current ? (
            <SessionReader
              blind={blind}
              item={current}
              position={index + 1}
              total={items.length}
              loaded={traces[current.iterationId]}
              onRetry={() => select(current.sessionId, true)}
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              <ReviewOverview
                blind={blind}
                items={items}
                suggestions={blind ? [] : found.suggestions}
                onStart={() => {
                  if (blind) viewRef.current?.focus();
                  go(1);
                }}
              />
            </div>
          )}
        </main>
        {current ? (
          <aside className="min-h-0 w-[340px] shrink-0 overflow-auto border-l border-border @max-[960px]/blind:max-h-[30%] @max-[960px]/blind:w-full @max-[960px]/blind:border-l-0 @max-[960px]/blind:border-t">
            <NotesPane
              blind={blind}
              key={current.sessionId}
              item={current}
              notes={noteCountOf(current.sessionId)}
              isMine={isMine}
              authorOf={authorOf}
              guess={blind ? null : guess ?? null}
              turns={turnCountOf(traces[current.iterationId]?.trace)}
              composing={composing === current.sessionId}
              onCompose={(open) =>
                setComposing(open ? current.sessionId : null)
              }
              onAdd={(kind, anchor, text) =>
                noteOn(kind, anchor, text, kind === "nothing_to_note")
              }
            />
          </aside>
        ) : null}
      </>
    );

  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col outline-none", blind && "@container/blind")}
      ref={viewRef}
      data-testid="review-view"
      data-step={step}
      tabIndex={-1}
      autoFocus
      onKeyDown={(e) => onKey(e.nativeEvent)}
    >
      {failure ? (
        <div className="border-b border-border p-3">
          <ErrorCard
            error={reviewError(failure.what, failure.next, failure.cause)}
            onDismiss={() => setFailure(null)}
            density="card"
          />
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 @max-[960px]/blind:flex-col">{body}</div>
      {blind && (
        <AlertDialog open={confirmSort} onOpenChange={setConfirmSort}>
          <AlertDialogContent
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              viewRef.current?.focus();
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Reveal suggestions and sort notes?</AlertDialogTitle>
              <AlertDialogDescription>
                Suggestions can give away outcomes for sessions you haven’t read.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep reading</AlertDialogCancel>
              <AlertDialogAction onClick={reveal}>
                Reveal suggestions
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      <KeyBar step={step} />
    </div>
  );
}
