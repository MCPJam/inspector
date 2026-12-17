/**
 * Pure derivation of the Findings tab model — personas → goals → 6-stage
 * tones + evidence — from data the swarm detail page ALREADY holds. No
 * queries, no LLM lanes: every sentence here is a deterministic template over
 * backend counts, and the copy rules of the Overview panel apply throughout
 * (graded/slice denominators only, absent is unknown, never 0%).
 *
 * "ok" is earned, never inferred: a stage is green only when positive
 * evidence landed on it (all sessions launched, every graded session
 * passed). Silence renders as "none" — the legend says "do not infer pass".
 */
import type { SwarmFindingSignal } from "@mcpjam/sdk/contract";
import type { ChatSessionStageFunnel } from "@/components/shared/user-value-chain/user-value-chain-types";

import type {
  SwarmOverviewRun,
  SwarmWaveDetectorId,
  SwarmWaveSignalCandidate,
  SwarmWaveSignals,
} from "@/lib/swarm-api";
import { signalSentence } from "@/components/swarms/findings/signal-sentence";
import {
  findingName,
  findingSeverity,
  findingSessionLabel,
} from "@/components/swarms/swarm-overview-panel";
import {
  JOURNEY_STAGES,
  JOURNEY_STAGE_BY_CHAIN,
  journeyStageIndex,
  journeyStageTitle,
  type JourneyStageId,
} from "./journey-stages";

// ── Model ───────────────────────────────────────────────────────────────────

export type StageTone = "fail" | "warn" | "ok";
/** A stage with no evidence is `none` — rendered as unknown, never as pass. */
export type StageState = StageTone | "none";

export type SentimentTone = "fail" | "warn" | "ok" | "muted";

export interface SentimentPillModel {
  label: string;
  tone: SentimentTone;
}

export interface StageEvidence {
  tone: StageTone;
  /** Deterministic sentence — detector phrasing reuses `signalSentence`. */
  observation: string;
  /** Denominator line ("2 of 3 sessions") or the launch-outcome caveat. */
  meta: string;
  /** Evidence fanned from a persona-scoped detector, not this goal's slice. */
  personaScoped?: boolean;
  /** Worst exemplar session, when the detector named one. */
  sessionId?: string;
  /** The detector that mined this evidence, when one did. */
  detector?: SwarmWaveDetectorId;
}

export interface GoalStageModel {
  state: StageState;
  evidence: StageEvidence[];
}

/** Wave-wide launch outcomes. REPORTING, never evidence — see {@link CONNECTION_CAVEAT}. */
export interface LaunchTotals {
  total: number;
  succeeded: number;
  failed: number;
  rateLimited: number;
}

export interface GoalFindingsModel {
  journeyRefId: string;
  runId: string;
  title: string;
  sessions: number;
  /**
   * Every session of this goal failed to launch, and the run is settled. The
   * goal was never tried, which is NOT the same as a goal that was tried and
   * showed nothing — so it never reaches a sentiment that implies experience.
   */
  notRun: boolean;
  sentiment: SentimentPillModel;
  stages: Record<JourneyStageId, GoalStageModel>;
  /** Earliest stage with failure evidence, else null. */
  diagnosisStage: JourneyStageId | null;
  diagnosis: { title: string; detail: string };
  /** Stage to select when the goal expands. */
  defaultStage: JourneyStageId;
}

export interface PersonaFindingsModel {
  name: string;
  role?: string;
  /** Avatar identity: persona `_id` when the doc matched, else the name. */
  avatarSeed: string;
  avatarShape?: number;
  avatarPalette?: number;
  sessionsAuthored: number;
  sentiment: SentimentPillModel;
  /** Experience-blaming one-liner — the persona is never the failure's subject. */
  issue: string;
  /**
   * The persona's own words for ONE representative session, when the producer
   * wrote them. Optional throughout: the legacy path never has one, and User
   * Testing builds this model with `satisfies`, so a required field here is a
   * compile error there.
   */
  account?: string;
  /** The session `account` describes, so a reader can open exactly that one. */
  accountSessionId?: string;
  /** That same session's cited engineering detail, shown behind a disclosure. */
  cited?: { actual: string; citations: string[] };
  /** The recorded fact behind this persona's lead, when the lead is one. */
  signal?: SwarmFindingSignal;
  goals: GoalFindingsModel[];
}

export interface SwarmFindingsModel {
  personas: PersonaFindingsModel[];
  /** Wave-wide launch outcomes, for the summary and the honesty chips. */
  launch: LaunchTotals;
  neverLaunched?: boolean;
  /** Headline denominator — `waveSignals.sessionCount`, else wave totals. */
  sessionCount: number;
  /** First persona with a failing goal, else 0 — the default selected tab. */
  defaultPersonaIndex: number;
}

// ── Detector → stage attribution ────────────────────────────────────────────

/**
 * Exhaustive over `SwarmWaveDetectorId` ON PURPOSE: a new detector fails the
 * typecheck here until someone decides which stage its evidence lands on.
 * Detectors never map to "ok" — a mined anomaly is trouble by construction.
 */
export const DETECTOR_STAGE_MAP: Record<
  SwarmWaveDetectorId,
  { stage: JourneyStageId; tone: Exclude<StageTone, "ok"> }
> = {
  hallucinated_tool: { stage: "discovery", tone: "fail" },
  no_tools_used: { stage: "selection", tone: "warn" },
  approval_unanswered: { stage: "call", tone: "fail" },
  tool_errors: { stage: "response", tone: "fail" },
  server_outage: { stage: "response", tone: "fail" },
  target_failures: { stage: "response", tone: "fail" },
  error_recovered_pass: { stage: "response", tone: "warn" },
  latency_outlier: { stage: "response", tone: "warn" },
  criterion_fail: { stage: "value", tone: "fail" },
  marginal_pass: { stage: "value", tone: "warn" },
  turn_cap_grind: { stage: "value", tone: "warn" },
  token_outlier: { stage: "value", tone: "warn" },
  persona_struggles: { stage: "value", tone: "warn" },
};

/**
 * The stages whose evidence GRADES the experience — every stage but
 * connection.
 *
 * Launch outcomes are reporting, not a finding about the server
 * ({@link CONNECTION_CAVEAT}), and the backend miner agrees: it refuses to mine
 * them as candidates and ships them beside the findings as `targetHealth`. So
 * nothing that aggregates evidence into a FEELING or a DIAGNOSIS may read the
 * connection stage. The stage row still renders it — that is where launch
 * reporting belongs.
 */
const GRADED_STAGES = JOURNEY_STAGES.filter(
  (stage) => stage.id !== "connection",
);

const TONE_RANK: Record<StageTone, number> = { fail: 2, warn: 1, ok: 0 };
const DEMO_SENTIMENTS: SentimentPillModel[] = [
  { label: "Stalled", tone: "fail" },
  { label: "Landed", tone: "ok" },
  { label: "On Track", tone: "ok" },
  { label: "Relieved", tone: "ok" },
  { label: "Frustrated", tone: "fail" },
  { label: "Lost", tone: "fail" },
];

function worstTone(evidence: readonly StageEvidence[]): StageState {
  if (evidence.length === 0) return "none";
  return evidence.reduce<StageTone>(
    (worst, e) => (TONE_RANK[e.tone] > TONE_RANK[worst] ? e.tone : worst),
    "ok",
  );
}

function emptyStages(): Record<JourneyStageId, StageEvidence[]> {
  return {
    connection: [],
    discovery: [],
    selection: [],
    call: [],
    response: [],
    value: [],
  };
}

const TERMINAL_EXCLUDED = new Set(["running", "pending"]);

/**
 * A run is settled unless it is still in flight. Exported because the Findings
 * summary needs a wave-level answer when no signals carry one.
 */
export function runIsTerminal(run: SwarmOverviewRun): boolean {
  return !TERMINAL_EXCLUDED.has(run.status);
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** Sum the wave's launch outcomes. One pass, all four counters. */
export function waveLaunchTotals(
  runs: readonly SwarmOverviewRun[],
): LaunchTotals {
  const out: LaunchTotals = {
    total: 0,
    succeeded: 0,
    failed: 0,
    rateLimited: 0,
  };
  for (const run of runs) {
    out.total += run.summary.total;
    out.succeeded += run.summary.succeeded;
    out.failed += run.summary.failed;
    out.rateLimited += run.summary.rateLimited;
  }
  return out;
}

/** A settled run whose every session failed to launch — the goal never ran. */
function runNeverLaunched(run: SwarmOverviewRun): boolean {
  return runIsTerminal(run) && run.report?.execution.neverLaunched === true;
}

/** The launch-outcome caveat every connection row carries, verbatim. */
export const CONNECTION_CAVEAT =
  "Launch outcomes, not server findings";

// ── Per-goal evidence ───────────────────────────────────────────────────────

function connectionEvidence(run: SwarmOverviewRun): StageEvidence | null {
  const { total, succeeded, failed, rateLimited } = run.summary;
  if (failed > 0 || rateLimited > 0) {
    const parts: string[] = [];
    if (failed > 0) {
      parts.push(`${failed} of ${plural(total, "session")} failed to launch`);
    }
    if (rateLimited > 0) {
      parts.push(`${rateLimited} rate limited`);
    }
    return {
      tone: "warn",
      observation: parts.join(", "),
      meta: CONNECTION_CAVEAT,
    };
  }
  if (runIsTerminal(run) && total > 0 && succeeded === total) {
    return {
      tone: "ok",
      observation: `All ${plural(total, "session")} launched`,
      meta: CONNECTION_CAVEAT,
    };
  }
  return null;
}

function rubricEvidence(run: SwarmOverviewRun): StageEvidence[] {
  return run.findings.map((finding) => ({
    tone: findingSeverity(finding) === "blocking" ? "fail" : ("warn" as const),
    observation: `Evaluator "${findingName(finding)}" failed`,
    meta: findingSessionLabel(finding),
  }));
}

function judgeEvidence(run: SwarmOverviewRun): StageEvidence | null {
  const g = run.report?.goalGrading;
  const rollup = g
    ? { gradedCount: g.passed + g.failed, passedCount: g.passed }
    : run.goalScoreSummary;
  // A zero graded count contributes NOTHING — absent is unknown, never ok.
  if (!rollup || rollup.gradedCount <= 0) return null;
  const { gradedCount, passedCount } = rollup;
  if (passedCount >= gradedCount) {
    return {
      tone: "ok",
      observation: "Goal completion passed for every graded session",
      meta: `${passedCount} of ${plural(gradedCount, "graded session")}`,
    };
  }
  const missed = gradedCount - passedCount;
  return {
    tone: passedCount / gradedCount < 0.5 ? "fail" : "warn",
    observation: `Goal completion missed in ${plural(
      missed,
      "graded session",
    )}`,
    meta: `${missed} of ${plural(gradedCount, "graded session")}`,
  };
}

function detectorEvidence(
  candidate: SwarmWaveSignalCandidate,
  opts: { personaScoped: boolean },
): { stage: JourneyStageId; evidence: StageEvidence } | null {
  // Guard beyond the type: a newer server may mine detectors this build has
  // no id for, and an unmapped one has no stage to land on.
  const mapping = DETECTOR_STAGE_MAP[candidate.detector];
  if (!mapping) return null;
  return {
    stage: mapping.stage,
    evidence: {
      tone: mapping.tone,
      observation: signalSentence(candidate),
      meta: `${candidate.affectedSessions} of ${plural(
        candidate.sliceTotal,
        "session",
      )}${opts.personaScoped ? " · persona-scoped" : ""}`,
      ...(opts.personaScoped ? { personaScoped: true } : {}),
      detector: candidate.detector,
      ...(candidate.exemplarSessionIds[0]
        ? { sessionId: candidate.exemplarSessionIds[0] }
        : {}),
    },
  };
}

// ── Sentiment + diagnosis ───────────────────────────────────────────────────

/** A goal's sentiment when it stopped for want of an approver. */
export const NEEDS_APPROVAL_LABEL = "Needs approval";

/** What a reader can do about a goal that needed an approver nobody gave. */
export const MISSING_APPROVER_NEXT_STEP =
  "Turn off Require tool approval for this client, or run it in the Playground.";

/**
 * Whether this goal stopped because a tool needed human approval and no one
 * was present to give it. That is the run's setup, not the server failing.
 */
export function goalNeededApprover(goal: {
  diagnosisStage: JourneyStageId | null;
  stages: Record<JourneyStageId, GoalStageModel>;
}): boolean {
  if (goal.diagnosisStage === null) return false;
  return goal.stages[goal.diagnosisStage].evidence.some(
    (item) => item.tone === "fail" && item.detector === "approval_unanswered",
  );
}

function goalSentiment(
  stages: Record<JourneyStageId, GoalStageModel>,
  notRun: boolean,
  demoVariant = false,
  variantIndex = 0,
): SentimentPillModel {
  // GRADED stages only. A wave that never connected has warn evidence on every
  // connection row, and reading it here is what made nine untried goals report
  // as nine goals that "showed friction".
  const states = GRADED_STAGES.map((s) => stages[s.id].state);
  if (states.includes("fail")) {
    return demoVariant
      ? DEMO_SENTIMENTS[variantIndex % DEMO_SENTIMENTS.length]!
      : { label: "Stalled", tone: "fail" };
  }
  if (states.includes("warn")) return { label: "Uneasy", tone: "warn" };
  if (stages.value.state === "ok") return { label: "Landed", tone: "ok" };
  // Checked after the evidence branches so real evidence always wins. A goal
  // with no session cannot have any, but the ordering is the honest one.
  if (notRun) return { label: "Not run", tone: "muted" };
  return { label: "Unscored", tone: "muted" };
}

/**
 * Feeling word for the EARLIEST failing stage across a persona's goals.
 *
 * `connection` is unreachable — the scan below reads {@link GRADED_STAGES}, and
 * connection evidence never carries a `fail` tone anyway. The key stays only
 * because the record is exhaustive over the stage ids.
 */
const FAIL_STAGE_SENTIMENT: Record<JourneyStageId, string> = {
  connection: "Stuck",
  discovery: "Lost",
  selection: "Lost",
  call: "Annoyed",
  response: "Frustrated",
  value: "Stalled",
};

function personaSentiment(
  goals: readonly GoalFindingsModel[],
  demoVariant = false,
  variantIndex = 0,
): SentimentPillModel {
  let earliestFail: JourneyStageId | null = null;
  let sawWarn = false;
  let sawLanded = false;
  for (const goal of goals) {
    for (const stage of GRADED_STAGES) {
      const state = goal.stages[stage.id].state;
      if (state === "fail") {
        if (
          earliestFail === null ||
          journeyStageIndex(stage.id) < journeyStageIndex(earliestFail)
        ) {
          earliestFail = stage.id;
        }
      } else if (state === "warn") {
        sawWarn = true;
      }
    }
    if (goal.sentiment.label === "Landed") sawLanded = true;
  }
  if (earliestFail) {
    return demoVariant
      ? DEMO_SENTIMENTS[variantIndex % DEMO_SENTIMENTS.length]!
      : { label: FAIL_STAGE_SENTIMENT[earliestFail], tone: "fail" };
  }
  if (sawWarn) return { label: "Uneasy", tone: "warn" };
  if (sawLanded) return { label: "Relieved", tone: "ok" };
  // Nothing they tried ever started. "Unscored" would imply sessions ran and
  // went ungraded.
  if (goals.length > 0 && goals.every((goal) => goal.notRun)) {
    return { label: "Not run", tone: "muted" };
  }
  return { label: "Unscored", tone: "muted" };
}

function goalDiagnosis(
  stages: Record<JourneyStageId, GoalStageModel>,
  notRun: boolean,
): {
  diagnosisStage: JourneyStageId | null;
  diagnosis: { title: string; detail: string };
} {
  for (const stage of GRADED_STAGES) {
    if (stages[stage.id].state === "fail") {
      return {
        diagnosisStage: stage.id,
        diagnosis: {
          title: stage.title,
          detail: `${stage.title} is the earliest stage with failure evidence for this goal.`,
        },
      };
    }
  }
  // Launch outcomes are not a finding about the server (CONNECTION_CAVEAT),
  // so a successful launch alone never earns "Landed" — it is not grading.
  const gradedStages = GRADED_STAGES.filter(
    (stage) => stages[stage.id].state !== "none",
  );
  if (gradedStages.length > 0) {
    const sawWarn = gradedStages.some(
      (stage) => stages[stage.id].state === "warn",
    );
    return {
      diagnosisStage: null,
      diagnosis: sawWarn
        ? {
            title: "Friction",
            detail:
              "No stage broke outright, but at least one measured stage showed friction.",
          }
        : {
            title: "Landed",
            detail: "Every measured stage held for this goal.",
          },
    };
  }
  if (notRun) {
    return {
      diagnosisStage: null,
      diagnosis: {
        title: "Not run",
        detail:
          "No session launched for this goal, so nothing about the server was tested.",
      },
    };
  }
  return {
    diagnosisStage: null,
    diagnosis: {
      title: "Nothing graded yet",
      detail: "No finding landed on any stage of this goal.",
    },
  };
}

/**
 * The persona aside's one-liner, templated from the worst goal. The
 * experience is always the failure's subject — never the persona.
 */
function personaIssue(goals: readonly GoalFindingsModel[]): string {
  // Before anything about the experience: if none of it ran, there is no
  // experience to describe.
  if (goals.length > 0 && goals.every((goal) => goal.notRun)) {
    return "No session launched, so nothing about the server was tested.";
  }
  const failing = goals
    .filter((g) => g.diagnosisStage !== null)
    .sort(
      (a, b) =>
        journeyStageIndex(a.diagnosisStage!) -
        journeyStageIndex(b.diagnosisStage!),
    );
  const worst = failing[0];
  if (worst && goalNeededApprover(worst)) {
    return `"${worst.title}" needed human approval, but no approver was present. ${MISSING_APPROVER_NEXT_STEP}`;
  }
  if (worst) {
    const stageWord = journeyStageTitle(worst.diagnosisStage!).toLowerCase();
    return `"${worst.title}" broke at ${stageWord} before it could deliver.`;
  }
  const uneasy = goals.find((g) => g.sentiment.label === "Uneasy");
  if (uneasy) {
    return `No goal broke outright, but "${uneasy.title}" showed friction.`;
  }
  if (goals.some((g) => g.sentiment.label === "Landed")) {
    return "Every measured stage held across their goals.";
  }
  return "Nothing has been graded for their sessions yet.";
}

// ── The derivation ──────────────────────────────────────────────────────────

export interface FindingsPersonaDoc {
  _id: string;
  name: string;
  role?: string;
  avatarShape?: number;
  avatarPalette?: number;
}

export function deriveSwarmFindingsModel(args: {
  runs: readonly SwarmOverviewRun[];
  signals: SwarmWaveSignals | null | undefined;
  personas: ReadonlyArray<FindingsPersonaDoc>;
  /** Presentation-only variety for demos; never changes severity or evidence. */
  demoVariant?: boolean;
  funnels?: Readonly<Record<string, ChatSessionStageFunnel | null>>;
}): SwarmFindingsModel {
  const { runs, signals, personas, demoVariant = false } = args;

  // One run = one goal; evidence accumulates per goal keyed by run id (a
  // journeyRefId can appear twice in pathological waves, runId cannot).
  const goalEvidence = new Map<
    string,
    Record<JourneyStageId, StageEvidence[]>
  >();
  const forRun = (runId: string) => {
    let existing = goalEvidence.get(runId);
    if (!existing) {
      existing = emptyStages();
      goalEvidence.set(runId, existing);
    }
    return existing;
  };

  for (const run of runs) {
    const stages = forRun(run.runId);
    const connection = connectionEvidence(run);
    if (connection) stages.connection.push(connection);
    const funnel = args.funnels?.[run.runId];
    if (funnel && funnel.counted > 0) {
      for (const row of funnel.stages) {
        if (row.stage === "connection" || row.eligible === 0) continue;
        stages[JOURNEY_STAGE_BY_CHAIN[row.stage]].push({
          tone: row.failed > 0 ? "fail" : "ok",
          observation: `${row.failed} failed, ${row.passed} passed among ${row.eligible} measured sessions`,
          meta: `Chain coverage: ${funnel.counted}/${funnel.total} sessions · ${funnel.exclusions.absent} absent · ${funnel.exclusions.deriving} deriving · ${funnel.exclusions.stale} stale · ${funnel.exclusions.failed} unavailable`,
        });
      }
    } else {
      stages.value.push(
        ...rubricEvidence(run).map((e) => ({
          ...e,
          meta: `${e.meta} · Legacy evidence; chain unmeasured`,
        })),
      );
      const judge = judgeEvidence(run);
      if (judge)
        stages.value.push({
          ...judge,
          meta: `${judge.meta} · Chain unmeasured`,
        });
    }
  }

  // Detector candidates: journey subjects land on their goal, persona
  // subjects fan to that persona's goals (labeled). Global subjects
  // (tool/criterion/environment/host) are wave-wide and skipped in v1 —
  // pinning them to one goal would invent attribution the miner never made.
  const personaByName = new Map(personas.map((p) => [p.name, p]));
  for (const candidate of signals?.candidates ?? []) {
    if (candidate.subjectKind === "journey") {
      const attributed = detectorEvidence(candidate, { personaScoped: false });
      if (!attributed) continue;
      for (const run of runs) {
        if (run.journeyRefId !== candidate.subjectId) continue;
        forRun(run.runId)[attributed.stage].push(attributed.evidence);
      }
    } else if (candidate.subjectKind === "persona") {
      const attributed = detectorEvidence(candidate, { personaScoped: true });
      if (!attributed) continue;
      // The candidate subject is a personaRefId; runs carry names. Match
      // through the persona doc, falling back to the display label.
      const doc = personas.find((p) => p._id === candidate.subjectId);
      const personaName = doc?.name ?? candidate.subjectLabel;
      for (const run of runs) {
        if (run.personaName !== personaName) continue;
        forRun(run.runId)[attributed.stage].push(attributed.evidence);
      }
    }
  }

  // Group goals under personas, alphabetical.
  const byPersona = new Map<string, SwarmOverviewRun[]>();
  for (const run of runs) {
    const list = byPersona.get(run.personaName);
    if (list) list.push(run);
    else byPersona.set(run.personaName, [run]);
  }

  const personaModels: PersonaFindingsModel[] = [...byPersona.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, personaRuns], personaIndex) => {
      const doc = personaByName.get(name);
      const goals: GoalFindingsModel[] = personaRuns.map((run, goalIndex) => {
        const evidence = forRun(run.runId);
        const notRun = runNeverLaunched(run);
        const stages = Object.fromEntries(
          JOURNEY_STAGES.map((stage) => [
            stage.id,
            {
              state: worstTone(evidence[stage.id]),
              evidence: evidence[stage.id],
            },
          ]),
        ) as Record<JourneyStageId, GoalStageModel>;
        const { diagnosisStage, diagnosis } = goalDiagnosis(stages, notRun);
        const firstMeasured = JOURNEY_STAGES.find(
          (stage) => stages[stage.id].state !== "none",
        );
        return {
          journeyRefId: run.journeyRefId,
          runId: run.runId,
          title: run.journeyName,
          sessions: run.summary.total,
          notRun,
          sentiment: goalNeededApprover({ diagnosisStage, stages })
            ? { label: NEEDS_APPROVAL_LABEL, tone: "fail" }
            : goalSentiment(
                stages,
                notRun,
                demoVariant,
                personaIndex + goalIndex,
              ),
          stages,
          diagnosisStage,
          diagnosis,
          defaultStage: diagnosisStage ?? firstMeasured?.id ?? "value",
        };
      });
      return {
        name,
        ...(doc?.role !== undefined ? { role: doc.role } : {}),
        avatarSeed: doc?._id ?? name,
        ...(doc?.avatarShape !== undefined
          ? { avatarShape: doc.avatarShape }
          : {}),
        ...(doc?.avatarPalette !== undefined
          ? { avatarPalette: doc.avatarPalette }
          : {}),
        sessionsAuthored: personaRuns.reduce(
          (sum, run) => sum + run.summary.total,
          0,
        ),
        sentiment: personaSentiment(goals, demoVariant, personaIndex),
        issue: personaIssue(goals),
        goals,
      };
    });

  const defaultPersonaIndex = Math.max(
    0,
    personaModels.findIndex((p) => p.sentiment.tone === "fail"),
  );

  const launch = waveLaunchTotals(runs);

  return {
    personas: personaModels,
    neverLaunched:
      runs.length > 0 &&
      runs.every((r) => r.report?.execution.neverLaunched === true),
    launch,
    sessionCount: signals?.sessionCount ?? launch.total,
    defaultPersonaIndex,
  };
}
