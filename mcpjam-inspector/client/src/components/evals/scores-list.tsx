import { AlertTriangle, CircleSlash, MinusCircle } from "lucide-react";
import { ResultBadge } from "@mcpjam/design-system/result-badge";
import type {
  EvaluationConfigSnapshot,
  ResolvedScoreDefinition,
  ScoreResult,
} from "@mcpjam/sdk/contract";
import {
  definitionHash,
  evaluationConfigSnapshotSchema,
  scoreResultSchema,
} from "@mcpjam/sdk/contract";
import { isRequiredRole } from "@mcpjam/sdk/predicates";
import {
  HOSTED_RUBRIC_CHECKS_MODEL,
  HOSTED_RUBRIC_CHECKS_SCORER_PREFIX,
} from "@/shared/hosted-criterion-id";
import { CodeEvaluatorLogs } from "./code-grading/code-evaluator-logs";
import { ROLE_LEGEND } from "./suite-scorer-table-model";
import {
  isCodeScorerId,
  type CodeEvaluatorLog,
} from "./code-grading/code-evaluator-score-logs";
import type { EvalIteration } from "./types";

/**
 * Read the persisted score rows off `iteration.metadata.scores`, defensively.
 *
 * Validated ROW BY ROW rather than as a whole array — deliberately different
 * from the public v1 DTO, which is all-or-nothing. That boundary is a trust
 * boundary and must never emit partially-trusted data; this is a dashboard,
 * where showing four verdicts and dropping a fifth malformed one is strictly
 * more useful to an operator than showing nothing at all.
 *
 * Returns `null` when there is nothing to render, so the caller hides the
 * section.
 */
export function parseIterationScores(
  metadata: EvalIteration["metadata"],
): ScoreResult[] | null {
  if (!metadata) return null;
  const raw = (metadata as Record<string, unknown>).scores;
  if (!Array.isArray(raw)) return null;
  const rows: ScoreResult[] = [];
  for (const item of raw) {
    const parsed = scoreResultSchema.safeParse(item);
    if (parsed.success) rows.push(parsed.data as ScoreResult);
  }
  return rows.length > 0 ? rows : null;
}

/**
 * Read the definition snapshot off `iteration.metadata.evaluationConfig`.
 *
 * Without it the rows are UN-JOINABLE: `role`, `onError` and `onSkipped` live
 * only on definitions, so a score cannot be told apart as gating or advisory.
 * The renderer degrades honestly in that case rather than guessing.
 */
export function parseEvaluationConfig(
  metadata: EvalIteration["metadata"],
): EvaluationConfigSnapshot | null {
  if (!metadata) return null;
  const parsed = evaluationConfigSnapshotSchema.safeParse(
    (metadata as Record<string, unknown>).evaluationConfig,
  );
  return parsed.success ? (parsed.data as EvaluationConfigSnapshot) : null;
}

/**
 * Whether the backend downgraded this iteration's verdict because its gating
 * score evidence was malformed. Surfaced prominently: this path is otherwise
 * silent by construction — the verdict simply flips — and an operator staring
 * at an unexplained failure deserves the reason.
 */
export function parseScoreIntegrity(
  metadata: EvalIteration["metadata"],
): "score_integrity_invalid" | null {
  if (!metadata) return null;
  const raw = (metadata as Record<string, unknown>).scoreIntegrity;
  return raw === "score_integrity_invalid" ? raw : null;
}

export type JoinedScore = {
  score: ScoreResult;
  definition: ResolvedScoreDefinition | null;
};

/**
 * Join results to definitions on `definitionHash` — never on `scorerId`.
 *
 * The hash is RECOMPUTED from each definition rather than trusted from the
 * payload, which is what makes the join meaningful: a row whose stamped hash
 * does not match any definition as actually stored was produced under a
 * different configuration, and rendering it against the current one would be
 * the exact substitution the integrity model exists to catch. It renders as
 * unresolved instead. The digest is pure and sync (that is why the contract
 * uses @noble/hashes rather than async Web Crypto), and a snapshot holds a
 * handful of definitions, so this is cheap.
 */
export function joinIterationScores(
  scores: ScoreResult[],
  config: EvaluationConfigSnapshot | null,
): JoinedScore[] {
  const byHash = new Map<string, ResolvedScoreDefinition>();
  for (const definition of config?.definitions ?? []) {
    byHash.set(definitionHash(definition), definition);
  }
  return scores.map((score) => ({
    score,
    definition: byHash.get(score.definitionHash) ?? null,
  }));
}

function isGating(joined: JoinedScore): boolean {
  return isRequiredRole(joined.definition?.role);
}

function isCodeRow(joined: JoinedScore): boolean {
  return joined.definition !== null && isCodeScorerId(joined.score.scorerId);
}

/**
 * A Required code evaluator that errored, or was skipped, under a fail
 * policy. The iteration is then an evaluator error: left out of the pass
 * rate, never failed, as the run's verdict counts it.
 */
function isUnresolvedCodeRow(joined: JoinedScore): boolean {
  if (!isCodeRow(joined) || !isGating(joined)) return false;
  const { status } = joined.score;
  const policy =
    status === "error"
      ? joined.definition?.onError
      : status === "skipped"
        ? joined.definition?.onSkipped
        : undefined;
  return policy === "fail";
}

/**
 * Does this row belong in a "N / M required evaluators passed" count?
 *
 * Deliberately NOT `isGating`, and the difference is the whole point of two
 * predicates:
 *
 *   - an UNJOINABLE row counts, even though it renders in its own section — it
 *     fails closed everywhere else, and leaving it out would read
 *     "2 / 2 assertions passed" beside a failed iteration;
 *   - a joined gating row that came back `not_applicable` does NOT count, even
 *     though it renders under "Gating" — exclusion from every denominator is
 *     exactly what distinguishes it from `skipped`.
 *
 * Every count in this file goes through here, so the header and the compact
 * chip cannot disagree about the same iteration.
 */
function countsTowardGate(joined: JoinedScore): boolean {
  if (joined.definition === null) return true;
  if (!isRequiredRole(joined.definition.role)) return false;
  return joined.score.status !== "not_applicable";
}

/** Does this row count against the gate? Mirrors the SDK's `scoresPassed`. */
function failsGate(joined: JoinedScore): boolean {
  if (!joined.definition) return true; // unjoinable ⇒ fails closed
  if (!isRequiredRole(joined.definition.role)) return false;
  switch (joined.score.status) {
    case "scored":
      return joined.score.passed !== true;
    case "error":
      return joined.definition.onError === "fail";
    case "skipped":
      return joined.definition.onSkipped === "fail";
    case "not_applicable":
      return false;
    default:
      return true;
  }
}

/** Single-row helpers for callers (e.g. the row chip) that hold one score. */
function joinOne(
  score: ScoreResult,
  config: EvaluationConfigSnapshot | null,
): JoinedScore {
  return joinIterationScores([score], config)[0];
}

/** Whether this score decides the verdict — see {@link countsTowardGate}. */
export function isGatingScore(
  score: ScoreResult,
  config: EvaluationConfigSnapshot | null,
): boolean {
  return countsTowardGate(joinOne(score, config));
}

export function scoreFailsGate(
  score: ScoreResult,
  config: EvaluationConfigSnapshot | null,
): boolean {
  return failsGate(joinOne(score, config));
}

function statusBadge(joined: JoinedScore) {
  const { status, passed } = joined.score;
  // An unjoinable row is treated as failing everywhere else; rendering the
  // `passed` it happens to carry would put a green PASS chip on the one row
  // whose verdict nobody can verify.
  if (joined.definition === null) {
    return {
      label: "UNRESOLVED",
      icon: AlertTriangle,
      className: "bg-warning/15 text-warning border border-warning/30",
    };
  }
  if (status === "scored") {
    return {
      label: passed ? "Passed" : "Failed",
      tone: passed ? "passed" : "failed",
    } as const;
  }
  if (status === "error") {
    return {
      label: "ERROR",
      icon: AlertTriangle,
      className: "bg-warning/15 text-warning border border-warning/30",
    };
  }
  if (status === "skipped") {
    return {
      label: "SKIPPED",
      icon: CircleSlash,
      className: "bg-warning/10 text-warning border border-warning/20",
    };
  }
  return {
    label: "N/A",
    icon: MinusCircle,
    className: "bg-muted text-muted-foreground border border-border/40",
  };
}

function formatValue(score: ScoreResult): string | null {
  if (score.status !== "scored" || score.value === undefined) return null;
  // Two decimals, trailing zeros trimmed: a 0/1 predicate reads "1", a judge
  // reads "0.82".
  const value = Number(score.value.toFixed(2));
  const threshold = Number(score.passThreshold.toFixed(2));
  return `${value} / ${threshold}`;
}

/** Unverified or absent scores keep their own status treatment. */
const SUMMARY_TONE = {
  none: {
    icon: MinusCircle,
    className: "bg-muted text-muted-foreground border border-border/40",
  },
  unresolved: {
    icon: AlertTriangle,
    className: "bg-warning/15 text-foreground border border-warning/30",
  },
} as const;

function ScoreSummaryStatus({
  tone,
  label,
}: {
  tone: keyof typeof SUMMARY_TONE | "passed" | "failed";
  label: string;
}) {
  if (tone === "passed" || tone === "failed") {
    return (
      <ResultBadge tone={tone} className="min-w-0 shrink whitespace-normal">
        {label}
      </ResultBadge>
    );
  }

  const { icon: Icon, className } = SUMMARY_TONE[tone];
  return (
    <div className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${className}`}>
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      {label}
    </div>
  );
}

/**
 * Render the per-iteration score gate.
 *
 * Advisory rows are visually separated from gating ones rather than merely
 * annotated: the single most misleading thing this view could do is let a red
 * advisory judge read as the reason a run failed.
 */
/**
 * A judge row is the Scores-list channel the blind protocol must close.
 *
 * Either mark is enough: a non-deterministic definition is a judge (or a
 * judge-shaped scorer), and platform-minted judge ids start with `judge:`.
 * The two overlap on today's goal-completion row; either alone still hides
 * a row that would print the answer a reviewer must not see first.
 */
function isJudgeRow(row: JoinedScore): boolean {
  return (
    row.definition?.deterministic === false ||
    row.score.scorerId.startsWith("judge:")
  );
}

export function ScoresList({
  scores,
  evaluationConfig,
  integrity,
  hideJudgeRows = false,
  codeEvaluatorLogs,
}: {
  scores: ScoreResult[];
  evaluationConfig: EvaluationConfigSnapshot | null;
  integrity?: "score_integrity_invalid" | null;
  /** Each code evaluator's output, by scorer id, for its row's Logs. */
  codeEvaluatorLogs?: Readonly<Record<string, CodeEvaluatorLog>>;
  /**
   * Hide judge values until the reviewer has labelled (or revealed) this
   * trial. Presentation only: the stored rows, `isGatingScore`, and
   * `scoreFailsGate` stay untouched.
   */
  hideJudgeRows?: boolean;
}) {
  // An integrity-invalid iteration whose rows were ALL quarantined still
  // renders: the warning below is the only explanation an operator will get
  // for the failed verdict.
  if (scores.length === 0 && integrity !== "score_integrity_invalid") {
    return null;
  }
  const joined = joinIterationScores(scores, evaluationConfig);
  const code = joined.filter(isCodeRow);
  const gating = joined.filter((row) => isGating(row) && !isCodeRow(row));
  const advisory = joined.filter(
    (row) => row.definition !== null && !isGating(row) && !isCodeRow(row),
  );
  const unjoinable = joined.filter((row) => row.definition === null);

  // The SECTIONS above group rows for a reader; the count below is the verdict,
  // and the two memberships are not the same set. Counting the "Gating" section
  // instead would put an out-of-scope `not_applicable` row in the denominator
  // here while the compact chip left it out — the same iteration summarized two
  // ways, in two places on the same screen.
  const hidingJudges = hideJudgeRows && joined.some(isJudgeRow);
  const counted = joined
    .filter((row) => !(hidingJudges && isJudgeRow(row)))
    .filter(countsTowardGate);
  const countedFailures = counted.filter(failsGate).length;
  // A Required code evaluator that errored left no verdict, so it names the
  // iteration only when nothing else was measured to fail. A scored row below
  // its threshold (or an unjoinable one) is a real failure and comes first.
  const measuredFailure = counted.some(
    (row) => failsGate(row) && !isUnresolvedCodeRow(row),
  );
  // An integrity downgrade means the backend could not verify this iteration's
  // gating evidence and flipped its verdict. The surviving rows may all read
  // green — they are the ones that DID validate — so summarizing them as a
  // pass would contradict the run's own result.
  const integrityInvalid = integrity === "score_integrity_invalid";
  // THREE states, not two. An iteration with nothing to gate on has neither
  // met a gate nor missed one, and a binary badge has to lie in one direction
  // or the other: a green check claims a threshold was cleared, a red cross
  // reports a regression that did not happen. It renders neutral instead.
  const summary: {
    tone: keyof typeof SUMMARY_TONE | "passed" | "failed";
    label: string;
  } =
    integrityInvalid
      ? { tone: "failed", label: "evaluator evidence did not verify" }
      : counted.some(isUnresolvedCodeRow) && !measuredFailure
      ? { tone: "unresolved", label: "unresolved, left out of the pass rate" }
      : counted.length === 0
      ? { tone: "none", label: "No Must pass results to count" }
      : {
          tone: countedFailures === 0 ? "passed" : "failed",
          label: `${counted.length - countedFailures} / ${
            counted.length
          } passed · ${ROLE_LEGEND.required.label}`,
        };
  return (
    <div
      role="region"
      aria-label="Evaluator results"
      className="space-y-2 rounded-md border border-border/40 bg-muted/10 p-3"
    >
      <div className="flex items-center justify-between">
        <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          Evaluator results{hidingJudges ? " · judge hidden" : ""}
        </div>
        <ScoreSummaryStatus {...summary} />
      </div>

      {integrity === "score_integrity_invalid" ? (
        <div className="flex items-start gap-2 rounded border border-warning/40 bg-warning/10 p-2 text-[11px] text-warning-foreground">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            This iteration&rsquo;s verdict was downgraded at ingest: its gating
            score evidence did not verify. The reported result is not
            trustworthy on its own.
          </span>
        </div>
      ) : null}

      {evaluationConfig === null ? (
        <div className="rounded border border-border/40 bg-background/40 p-2 text-[11px] text-muted-foreground">
          No evaluator definitions were saved. This iteration does not show which
          scores count toward the verdict.
        </div>
      ) : null}

      <ScoreGroup
        title={ROLE_LEGEND.required.label}
        rows={gating}
        keyPrefix="gating"
        hideJudgeRows={hidingJudges}
      />
      <ScoreGroup
        title={ROLE_LEGEND.advisory.label}
        rows={advisory}
        keyPrefix="advisory"
        hideJudgeRows={hidingJudges}
      />
      {code.length > 0 ? (
        <section aria-label="Code evaluators" className="space-y-1.5">
          <div className="text-[11px] font-semibold text-foreground">
            Code evaluators
          </div>
          <ScoreGroup
            title={ROLE_LEGEND.required.label}
            rows={code.filter(isGating)}
            keyPrefix="code-required"
            hideJudgeRows={false}
            logs={codeEvaluatorLogs}
          />
          <ScoreGroup
            title={ROLE_LEGEND.advisory.label}
            rows={code.filter((row) => !isGating(row))}
            keyPrefix="code-advisory"
            hideJudgeRows={false}
            logs={codeEvaluatorLogs}
          />
        </section>
      ) : null}
      <ScoreGroup
        title="Unresolved (no matching definition)"
        rows={unjoinable}
        keyPrefix="unjoinable"
        hideJudgeRows={hidingJudges}
        logs={codeEvaluatorLogs}
      />
    </div>
  );
}

function ScoreGroup({
  title,
  rows,
  keyPrefix,
  hideJudgeRows,
  logs,
}: {
  title: string;
  rows: JoinedScore[];
  keyPrefix: string;
  hideJudgeRows: boolean;
  logs?: Readonly<Record<string, CodeEvaluatorLog>>;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <div className="text-[10px] font-medium text-muted-foreground">
        {title}
      </div>
      <ul className="space-y-1.5">
        {rows.map((row, index) =>
          hideJudgeRows && isJudgeRow(row) ? (
            <li
              key={`${keyPrefix}-${index}`}
              data-testid="score-row-hidden"
              className="rounded border border-border/40 bg-background/40 p-2 text-[11px] text-muted-foreground"
            >
              Judge score hidden until you label this iteration
            </li>
          ) : (
            <ScoreRow
              key={`${keyPrefix}-${index}`}
              row={row}
              logs={logs?.[row.score.scorerId]}
            />
          ),
        )}
      </ul>
    </div>
  );
}

/**
 * Who answered a rubric check. Its definition always names Jev, so the row's
 * own model is the one that says which model answered this trial. A check
 * that wasn't scored carries the definition's model, not one that answered.
 */
function rubricCheckAnsweredBy(score: ScoreResult): string | null {
  if (!score.scorerId.startsWith(HOSTED_RUBRIC_CHECKS_SCORER_PREFIX)) {
    return null;
  }
  if (score.status !== "scored" || !score.model) return null;
  return `Answered by ${score.model === HOSTED_RUBRIC_CHECKS_MODEL ? "Jev" : score.model}`;
}

function ScoreRow({
  row,
  logs,
}: {
  row: JoinedScore;
  logs?: CodeEvaluatorLog;
}) {
  const badge = statusBadge(row);
  const { icon: Icon, tone } = badge;
  const code = isCodeRow(row);
  // Unresolved leaves the iteration out of the pass rate; it fails nothing.
  const failing = failsGate(row) && !isUnresolvedCodeRow(row);
  const value = formatValue(row.score);
  const label = row.definition?.label ?? row.score.scorerId;
  const answeredBy = rubricCheckAnsweredBy(row.score);

  return (
    <li
      className={`rounded border ${
        failing
          ? "border-destructive/40 bg-destructive/5"
          : "border-border/40 bg-background/40"
      }`}
    >
      <details className="group" open={failing || code}>
        <summary className="flex cursor-pointer list-none items-start gap-2 p-2 [&::-webkit-details-marker]:hidden">
          {tone ? (
            <ResultBadge tone={tone} className="mt-0.5">
              {badge.label}
            </ResultBadge>
          ) : (
            <span
              className={`mt-0.5 flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}
            >
              <Icon className="h-3 w-3" aria-hidden />
              {badge.label}
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-xs font-medium">{label}</span>
              <span className="truncate text-[11px] text-muted-foreground">
                {row.score.scorerId}
              </span>
              {value ? (
                <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {value}
                </span>
              ) : null}
              {row.definition?.deterministic === false ? (
                <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                  non-deterministic
                </span>
              ) : null}
              {answeredBy ? (
                <span className="text-[11px] text-muted-foreground">
                  {answeredBy}
                </span>
              ) : null}
            </span>
          </span>
        </summary>
        <div className="space-y-1 px-2 pb-2 text-[11px] text-muted-foreground">
          {row.score.error ? (
            <div className="text-warning">{row.score.error}</div>
          ) : null}
          {code && row.score.status === "error" ? (
            <div>Not counted as a failure.</div>
          ) : null}
          {row.score.rationale ? <div>{row.score.rationale}</div> : null}
          {/* A code row's evidence is the last line of the logs below. */}
          {row.score.evidence?.length && !logs ? (
            <ul className="list-disc space-y-0.5 pl-4">
              {row.score.evidence.map((entry, index) => (
                <li key={index}>{entry}</li>
              ))}
            </ul>
          ) : null}
          {row.definition === null ? (
            <div>
              No definition in this run&rsquo;s snapshot matches{" "}
              <code className="font-mono">{row.score.scorerId}</code>, so this
              row is treated as failing the gate.
            </div>
          ) : null}
          {row.score.model && !answeredBy ? (
            <div>model: {row.score.model}</div>
          ) : null}
          {logs ? (
            <CodeEvaluatorLogs output={logs.output} fileName={logs.fileName} />
          ) : null}
        </div>
      </details>
    </li>
  );
}
