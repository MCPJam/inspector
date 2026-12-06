import { useState } from "react";
import { useMutation } from "convex/react";
import { Loader2 } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { useAppNavigate } from "@/lib/app-navigation";
import { toast } from "@/lib/toast";
import { setRoundDecision, type ClimbDoc, type Round } from "./climb-api";
import {
  CHANGE_WORD,
  VERDICT_WORD,
  decisionSentence,
  formatMove,
  reasonSentence,
  runPath,
} from "./climb-format";

export function RoundVerdict({ round }: { round: Round }) {
  if (round.status === "running") {
    return (
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> Running
      </span>
    );
  }
  if (round.status === "failed") return <Badge variant="destructive">Failed</Badge>;
  const verdict = round.verdict ?? "not_decided";
  return (
    <Badge variant={verdict === "kept" ? "default" : "outline"}>
      {VERDICT_WORD[verdict]}
    </Badge>
  );
}

/** The selected round: each target's move, the rule's reasons, Keep and Revert. */
export function RoundDetail({ climb, round }: { climb: ClimbDoc; round: Round }) {
  const navigate = useAppNavigate();
  const decide = useMutation(setRoundDecision);
  const [pending, setPending] = useState<"kept" | "reverted" | null>(null);
  const [saving, setSaving] = useState(false);
  const decidable = round.status === "settled" && round.kind === "change";
  const run = runPath(climb.suiteId, round.runId);

  const confirm = async () => {
    if (!pending) return;
    setSaving(true);
    try {
      await decide({ climbId: climb._id, number: round.number, verdict: pending });
      setPending(null);
    } catch {
      toast.error("Could not save the decision. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-label={`Round ${round.number}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">Round {round.number}</p>
          <h2 className="text-lg font-semibold leading-snug">{round.summary}</h2>
        </div>
        <div className="flex items-center gap-2">
          <a
            href={run}
            className="text-sm underline underline-offset-2"
            onClick={(e) => {
              e.preventDefault();
              navigate(run);
            }}
          >
            Open the run
          </a>
          {decidable ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setPending("kept")}>
                Keep
              </Button>
              <Button size="sm" variant="outline" onClick={() => setPending("reverted")}>
                Revert
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {decisionSentence(round) ? (
        <p className="text-sm font-medium">{decisionSentence(round)}</p>
      ) : null}

      {round.reasons.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {round.reasons.map((code) => (
            <li key={code}>{reasonSentence(code)}</li>
          ))}
        </ul>
      ) : null}

      {round.moves.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Target</TableHead>
              <TableHead>Before</TableHead>
              <TableHead>After</TableHead>
              <TableHead>Move</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {round.moves.map((move) => {
              const target = climb.targets.find((t) => t.key === move.key);
              if (!target) return null;
              return (
                <TableRow key={move.key}>
                  {/* A finding's title can be a sentence; let it wrap so the counts stay in view. */}
                  <TableCell className="whitespace-normal">
                    {target.title}
                    {move.key === round.aimKey ? (
                      <span className="text-muted-foreground"> (aim)</span>
                    ) : null}
                  </TableCell>
                  <TableCell>{formatMove(target, move, "before")}</TableCell>
                  <TableCell>{formatMove(target, move, "after")}</TableCell>
                  <TableCell>{CHANGE_WORD[move.change]}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}

      <Dialog open={pending !== null} onOpenChange={(o) => !o && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {pending === "kept" ? "Keep this round?" : "Revert this round?"}
            </DialogTitle>
            <DialogDescription>
              {pending === "kept"
                ? "The change becomes the best so far. Later rounds are compared with it."
                : "The change no longer counts as the best so far."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button disabled={saving} onClick={confirm}>
              {pending === "kept" ? "Keep" : "Revert"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
