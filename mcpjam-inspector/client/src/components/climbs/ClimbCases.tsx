/**
 * The cases whose numbers changed in a round: each case's passed iterations,
 * out of those the pass rate counts, in the run the round was compared with
 * and in its own run. Round 0 changes nothing, so its cases are the noise, and
 * a later case that moved there too may have moved by chance.
 */
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import type { CaseMove, ClimbDoc, Round } from "./climb-api";
import { CHANGE_WORD } from "./climb-format";
import { RoundMeasurement } from "./RoundMeasurement";

// Worse first, so a case the change broke is not lost below the ones it fixed.
const ORDER: Record<CaseMove["change"], number> = {
  worse: 0,
  better: 1,
  same: 2,
  not_compared: 3,
};

const counted = (passed: number, total: number) =>
  total === 0 ? "None counted" : `${passed} of ${total} passed`;

type Props = { climb: ClimbDoc; round: Round; rounds: Round[] };

export function RoundCases(props: Props) {
  const { round, rounds } = props;
  if (!round.parentRunId || round.kind === "baseline") return <CaseTable {...props} moves={round.cases} />;
  const parent = rounds.find((r) => r.runId === round.parentRunId);
  return (
    <>
      {round.removals?.length ? (
        <div className="text-sm break-words">
          Removed: {round.removals.map((item) => item.name).join(", ")}
          {round.removals.length > 1 ? (
            <p className="text-muted-foreground">These results measure the group, not individual removals.</p>
          ) : null}
        </div>
      ) : null}
      {round.measurement?.version === 2 ? (
        <RoundMeasurement
          key={round.runId}
          measurement={round.measurement}
          parent={parent?.number}
          moves={[...(round.cases ?? []), ...(round.originalCases ?? [])]}
        />
      ) : round.status === "settled" || round.reasons.includes("comparison_unavailable") ? (
        <>
          <CaseTable {...props} moves={round.cases} label={parent ? `Parent (round ${parent.number})` : "Parent"} />
          <CaseTable {...props} label="Unchanged mock" moves={round.originalCases} />
        </>
      ) : null}
    </>
  );
}

function CaseTable({
  climb,
  round,
  rounds,
  label,
  moves: changes,
}: Props & { label?: string; moves?: CaseMove[] }) {
  if (!label && round.status !== "settled") return null;
  if (!changes) return label ? (
    <p className="text-sm text-muted-foreground">{label}: comparison unavailable.</p>
  ) : null;
  const heading = label ? `Cases that changed vs. ${label}` : "Cases that changed";
  const baseline = round.kind === "baseline";
  const roundZero = baseline
    ? undefined
    : rounds.find((r) => r.kind === "baseline" && r.status === "settled");
  const noisy = new Set((roundZero?.cases ?? []).map((c) => c.caseKey));
  const aimed = new Set(
    climb.targets.find((t) => t.key === round.aimKey)?.caseKeys ?? [],
  );
  const cases = [...changes].sort((a, b) => ORDER[a.change] - ORDER[b.change]);

  return (
    <section className="flex flex-col gap-2" aria-label={heading}>
      <h3 className="text-sm font-semibold">{heading}</h3>
      <p className="text-sm text-muted-foreground">
        {baseline
          ? "The unchanged mock passed these cases a different number of times than the real server. Nothing changed, so these differences are the noise."
          : "Each case's passed iterations, out of those counted, in the run this round was compared with and in its own run."}
      </p>
      {cases.length === 0 ? (
        <p className="text-sm">
          {baseline
            ? "The unchanged mock passed every case as often as the real server did."
            : "Every case passed as often as in the run this round was compared with."}
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Case</TableHead>
              <TableHead>{label ?? (baseline ? "Real server" : "Before")}</TableHead>
              <TableHead>{baseline ? "Unchanged mock" : "After"}</TableHead>
              <TableHead>Move</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {cases.map((c) => (
              <TableRow key={c.caseKey}>
                <TableCell className="whitespace-normal">
                  {c.title ?? c.caseKey}
                  {aimed.has(c.caseKey) ? (
                    <span className="text-muted-foreground"> (aim)</span>
                  ) : null}
                  {noisy.has(c.caseKey) ? (
                    <span className="block text-xs text-muted-foreground">
                      Also moved in the baseline round, where nothing changed
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>{counted(c.before, c.beforeTotal)}</TableCell>
                <TableCell>{counted(c.after, c.afterTotal)}</TableCell>
                <TableCell>{CHANGE_WORD[c.change]}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
