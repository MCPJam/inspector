import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { useProjectMembers } from "@/hooks/useProjects";
import { useAppNavigate } from "@/lib/app-navigation";
import type { ClimbDoc, Round } from "./climb-api";
import {
  CHANGE_WORD,
  type KnownModels,
  decisionSentence,
  formatMove,
  handOverSentence,
  reasonSentence,
  ruleHadSentence,
  runPath,
  verdictWord,
} from "./climb-format";
import { ClimbDecisionDialog, type Decision } from "./ClimbDecisionDialog";
import { RoundSkills } from "./RoundSkills";
import { RoundCases } from "./ClimbCases";
import { RoundChanges } from "./ClimbChanges";

/** "Baseline round" for round 0, which changes nothing, else its number. */
export function roundName(round: Round): string {
  return round.kind === "baseline" ? "Baseline round" : `Round ${round.number}`;
}

export function RoundVerdict({ round }: { round: Round }) {
  if (round.status === "running") {
    return (
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> Running
      </span>
    );
  }
  if (round.status === "failed") return <Badge variant="destructive">Failed</Badge>;
  // A settled baseline round is the starting point, with no verdict of its own.
  if (round.kind === "baseline") return <Badge variant="outline">Recorded</Badge>;
  return (
    <Badge variant={round.verdict === "kept" ? "default" : "outline"}>
      {verdictWord(round)}
    </Badge>
  );
}

/**
 * The selected round: who decided and why, what a keep leaves to do, each
 * target's move, the cases that changed, the rule's reasons, what the round
 * changed on the mock, and Keep or Revert where either would change the
 * verdict.
 */
export function RoundDetail({
  climb,
  round,
  rounds,
  knownModels,
  preview,
}: {
  preview?: boolean;
  climb: ClimbDoc;
  round: Round;
  /** Every round of the climb, to find the one this round was compared with. */
  rounds: Round[];
  /** Models the page can name, so a model shows by name, not its id. */
  knownModels?: KnownModels;
}) {
  const navigate = useAppNavigate();
  // A new key each time it opens, so the dialog starts with no reason.
  const [dialog, setDialog] = useState<{ decision: Decision; open: boolean; key: number }>({
    decision: "kept",
    open: false,
    key: 0,
  });
  const openDialog = (decision: Decision) =>
    setDialog((d) => ({ decision, open: true, key: d.key + 1 }));
  const decidable = round.status === "settled" && round.kind === "change";
  const run = runPath(climb, round.runId, preview);
  // Reading the climb needs a signed-in member, so the members query can run.
  const { members } = useProjectMembers({
    isAuthenticated: true,
    projectId: climb.projectId,
  });
  const decider = round.decidedByUserId
    ? members.find((m) => m.userId === round.decidedByUserId)?.user?.name
    : undefined;
  const decision = decisionSentence(round, decider);
  const memberReason =
    round.decidedBy === "member" ? round.decisionReason?.trim() : undefined;
  const handOver = handOverSentence(round, climb.runContext, knownModels);
  const ruleHad = ruleHadSentence(round);

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-label={`Round ${round.number}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">{roundName(round)}</p>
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
          {decidable && round.verdict !== "kept" ? (
            <Button size="sm" variant="outline" onClick={() => openDialog("kept")}>
              Keep
            </Button>
          ) : null}
          {decidable && round.verdict !== "reverted" ? (
            <Button size="sm" variant="outline" onClick={() => openDialog("reverted")}>
              Revert
            </Button>
          ) : null}
        </div>
      </div>

      {decision ? (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">{decision}</p>
          {memberReason ? (
            <blockquote
              aria-label="Their reason"
              className="border-l-2 pl-3 text-sm whitespace-pre-line"
            >
              {memberReason}
            </blockquote>
          ) : null}
        </div>
      ) : null}

      {round.reasons.length > 0 ? (
        <div className="flex flex-col gap-1 text-sm">
          {ruleHad ? <p>{ruleHad}</p> : null}
          <ul className="flex flex-col gap-1">
            {round.reasons.map((code) => (
              <li key={code}>{reasonSentence(code)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {handOver ? (
        <p className="rounded-md border px-3 py-2 text-sm">{handOver}</p>
      ) : null}

      {round.moves.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Target</TableHead>
              {/* A baseline round compares the unchanged mock with the real server's run. */}
              <TableHead>{round.kind === "baseline" ? "Real server" : "Before"}</TableHead>
              <TableHead>{round.kind === "baseline" ? "Unchanged mock" : "After"}</TableHead>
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

      <RoundCases climb={climb} round={round} rounds={rounds} />

      {round.liveSkillsEnabled && round.status !== "running" ? (
        <RoundSkills key={round.runId} climbId={climb._id} round={round} />
      ) : null}

      <RoundChanges round={round} rounds={rounds} />

      <ClimbDecisionDialog
        key={dialog.key}
        climbId={climb._id}
        round={round.number}
        decision={dialog.decision}
        open={dialog.open}
        onClose={() => setDialog((d) => ({ ...d, open: false }))}
      />
    </section>
  );
}
