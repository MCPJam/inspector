/** Presentation joins for the canonical swarm findings contract. */
import { sessionReportUnavailableMessage } from "./findings-report-availability";
import {
  SWARM_FINDING_DISPOSITIONS,
  SWARM_FINDING_DISPOSITION_LABELS,
  SWARM_FINDING_SIGNAL_LABELS,
  SWARM_FINDING_TONE_OF_DISPOSITION,
  type SwarmFindingDisposition,
  type SwarmFindingTone,
  type SwarmJourneyFinding,
  type SwarmFindingSignal,
  type SwarmJourneyFindings,
} from "@mcpjam/sdk/contract";
import type { SwarmOverviewRun } from "@/lib/swarm-api";
import {
  JOURNEY_STAGES,
  JOURNEY_STAGE_BY_CHAIN,
  type JourneyStageId,
} from "./journey-stages";
import type {
  FindingsPersonaDoc,
  SwarmFindingsModel,
  GoalFindingsModel,
  GoalStageModel,
  StageState,
  PersonaFindingsModel,
} from "./findings-derivation-legacy";
import {
  goalNeededApprover,
  MISSING_APPROVER_NEXT_STEP,
  NEEDS_APPROVAL_LABEL,
} from "./findings-derivation-legacy";
export * from "./findings-derivation-legacy";

/**
 * Tone is a function of disposition. The client derives it rather than
 * trusting the row, so a producer bug can never paint a met goal red.
 */
export function toneOfDisposition(
  disposition: SwarmFindingDisposition,
): SwarmFindingTone {
  return SWARM_FINDING_TONE_OF_DISPOSITION[disposition];
}

/** How bad a tone reads. `muted` is not good news: it outranks `ok`. */
const TONE_SEVERITY: Record<SwarmFindingTone, number> = {
  fail: 3,
  warn: 2,
  muted: 1,
  ok: 0,
};

/** Worst wins. `none` (unmeasured) never overwrites a measured state. */
const STAGE_STATE_RANK: Record<StageState, number> = {
  fail: 3,
  warn: 2,
  ok: 1,
  none: 0,
};

function worseStage(a: StageState, b: StageState): StageState {
  return STAGE_STATE_RANK[b] > STAGE_STATE_RANK[a] ? b : a;
}

function dispositionIndex(disposition: SwarmFindingDisposition): number {
  return SWARM_FINDING_DISPOSITIONS.indexOf(disposition);
}

/**
 * The row that speaks for a goal, independent of wire order: the goal-scoped
 * row when there is one, else the worst row by tone, ties broken by the
 * contract's disposition order and finally by id.
 */
export function representativeGoalRow(
  rows: readonly SwarmJourneyFinding[],
): SwarmJourneyFinding | undefined {
  return [...rows].sort((a, b) => {
    const scope =
      Number(b.scopeLevel === "goal") - Number(a.scopeLevel === "goal");
    if (scope !== 0) return scope;
    const tone =
      TONE_SEVERITY[toneOfDisposition(b.disposition)] -
      TONE_SEVERITY[toneOfDisposition(a.disposition)];
    if (tone !== 0) return tone;
    const order =
      dispositionIndex(a.disposition) - dispositionIndex(b.disposition);
    if (order !== 0) return order;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  })[0];
}

/**
 * The one cause the card speaks for.
 *
 * The producer fans a single mechanism into one row per persona, goal and
 * target, so the rows sharing a `mechanismId` ARE one cause and are ranked
 * together by how many distinct sessions support them. Ranking individual rows
 * instead — which is what the fix slot used to do — lets a cause that touched
 * four sessions of one goal outrank a cause that touched six across three.
 *
 * Headline and fix both read this, so the fix on the card is always the fix
 * for the cause the card just named. Ties break on mechanism id, so the choice
 * does not depend on wire order.
 */
export type WireLeadMechanism = {
  mechanismId: string;
  rows: SwarmJourneyFinding[];
  sessionCount: number;
  goalRunIds: string[];
  mechanismPhrase: string | null;
  fixPhrase: string | null;
  chainStage: SwarmJourneyFinding["chainStage"];
  chainStageBasis: SwarmJourneyFinding["chainStageBasis"];
};

/** Confidence order, so a group can only claim the weakest basis any row had. */
const BASIS_STRENGTH: Record<SwarmJourneyFinding["chainStageBasis"], number> = {
  unmeasured: 0,
  reported: 1,
  derived: 2,
};

/**
 * The stage a grouped mechanism can honestly claim.
 *
 * The rows of one mechanism are the same cause seen per persona, goal and
 * target, and they need not agree on where it was noticed. Taking `rows[0]`
 * let payload order decide which stage the card named. When they disagree the
 * answer is no stage at all; when they agree, the basis is the weakest any row
 * had, because "recorded at" claims the chain worker measured it and one row
 * where it did not is enough to make that untrue.
 */
function agreedStage(rows: readonly SwarmJourneyFinding[]): {
  chainStage: SwarmJourneyFinding["chainStage"];
  chainStageBasis: SwarmJourneyFinding["chainStageBasis"];
} {
  const stages = new Set(rows.map((row) => row.chainStage));
  const stage = stages.size === 1 ? [...stages][0]! : null;
  if (!stage) return { chainStage: null, chainStageBasis: "unmeasured" };
  const basis = rows
    .map((row) => row.chainStageBasis)
    .reduce((weakest, next) =>
      BASIS_STRENGTH[next] < BASIS_STRENGTH[weakest] ? next : weakest,
    );
  return { chainStage: stage, chainStageBasis: basis };
}

export function selectLeadWireMechanism(
  wire: SwarmJourneyFindings,
): WireLeadMechanism | null {
  const groups = new Map<string, SwarmJourneyFinding[]>();
  for (const row of wire.findings) {
    if (row.basis !== "verifiedMechanism" || !row.mechanismId) continue;
    groups.set(row.mechanismId, [...(groups.get(row.mechanismId) ?? []), row]);
  }
  let lead: WireLeadMechanism | null = null;
  for (const [mechanismId, rows] of groups) {
    const sessionCount = new Set(rows.flatMap((row) => row.sessionIds)).size;
    if (
      lead &&
      (sessionCount < lead.sessionCount ||
        (sessionCount === lead.sessionCount && mechanismId >= lead.mechanismId))
    )
      continue;
    const withPhrase = rows.find((row) => row.mechanismPhrase?.trim());
    const withFix = rows.find((row) => row.fixPhrase?.trim());
    lead = {
      mechanismId,
      rows,
      sessionCount,
      goalRunIds: [...new Set(rows.map((row) => row.goal.runId))],
      mechanismPhrase: withPhrase?.mechanismPhrase?.trim() ?? null,
      // The SELECTED cause's fix or none. Borrowing another cause's
      // recommendation would tell a reader to fix something the headline
      // never mentioned.
      fixPhrase: withFix?.fixPhrase?.trim() ?? null,
      ...agreedStage(rows),
    };
  }
  return lead;
}

/** The suggested fix, always belonging to the cause the headline named. */
export function wireRecommendation(wire: SwarmJourneyFindings): string | null {
  return selectLeadWireMechanism(wire)?.fixPhrase ?? null;
}

/**
 * Rows reporting a recorded fact, aggregated by the fact. Used when no cause
 * was confirmed: a wave still has to be able to say what was observed.
 */
export function wireSignalTotals(
  wire: SwarmJourneyFindings,
): Array<{ signal: SwarmFindingSignal; count: number; total: number }> {
  const totals = new Map<
    SwarmFindingSignal,
    { count: number; total: number }
  >();
  for (const row of wire.findings) {
    if (!row.signal) continue;
    const previous = totals.get(row.signal) ?? { count: 0, total: 0 };
    totals.set(row.signal, {
      count: previous.count + row.population.count,
      total: previous.total + row.population.total,
    });
  }
  return [...totals.entries()]
    .map(([signal, counts]) => ({ signal, ...counts }))
    .sort((a, b) => b.count - a.count || a.signal.localeCompare(b.signal));
}

function stageStateOf(row: SwarmJourneyFinding): StageState {
  if (row.chainStageState === "failed") return "fail";
  if (row.chainStageState === "passed") return "ok";
  return "none";
}

/**
 * What this persona says happened, and which session said it.
 *
 * A verified mechanism intentionally carries `reportExcerpt: null` — it speaks
 * for a group, and no single session's words are the group's. So the lead is
 * kept as the diagnostic, and the prose comes from a SUPPORTING session: same
 * persona, same goal, same target, and a session id the mechanism actually
 * counted. Preferring a row that has an account, then the lowest session id,
 * keeps the choice stable no matter what order the wire arrived in.
 *
 * It describes that one representative session, never every member of the
 * group, which is why its source session travels with it.
 */
function personaAccount(
  rows: readonly SwarmJourneyFinding[],
  goals: readonly GoalFindingsModel[],
  disposition: SwarmFindingDisposition,
): Pick<
  PersonaFindingsModel,
  "issue" | "account" | "accountSessionId" | "cited" | "signal"
> {
  const leadGoal = goals.find((goal) => goal.diagnosisStage);
  /**
   * The account as it will actually be RENDERED, which is the only version
   * worth ranking by. `account` is a nullable free-prose field: a whitespace-
   * only one is truthy, so ranking on the raw value could pick a row over one
   * with real words, and the trim below would then hand the card nothing.
   */
  const accountOf = (row: SwarmJourneyFinding | null | undefined) =>
    row?.reportExcerpt?.account?.trim() || undefined;
  const reportsFor = (lead: SwarmJourneyFinding | null) =>
    (lead
      ? rows.filter(
          (row) =>
            row.basis === "sessionReport" &&
            row.goal.runId === lead.goal.runId &&
            row.target.id === lead.target.id &&
            row.sessionIds.some((id) => lead.sessionIds.includes(id)),
        )
      : rows.filter((row) => row.basis === "sessionReport")
    ).sort((a, b) => {
      const account = Number(!!accountOf(b)) - Number(!!accountOf(a));
      if (account !== 0) return account;
      return (a.sessionIds[0] ?? "").localeCompare(b.sessionIds[0] ?? "");
    })[0] ?? null;
  /**
   * The lead and its quote are chosen TOGETHER.
   *
   * One diagnosed goal can carry several verified rows, one per target, and
   * only some of their sessions may have written an account. Ranking the lead
   * alone — by id, or by whatever the payload listed first — could land on a
   * target whose sessions said nothing, and the card would fall back to
   * diagnostic prose while a real quote sat one row away. So candidates are
   * ranked by whether they actually yield an account, and only then by id,
   * which keeps the choice stable without letting it be empty for no reason.
   */
  const rankLead = (candidates: readonly SwarmJourneyFinding[]) =>
    [...candidates]
      .filter((row) => !leadGoal || row.goal.runId === leadGoal.runId)
      .map((row) => ({ row, report: reportsFor(row) }))
      .sort((a, b) => {
        const account =
          Number(!!accountOf(b.report)) - Number(!!accountOf(a.report));
        if (account !== 0) return account;
        return a.row.id.localeCompare(b.row.id);
      })[0] ?? null;
  const chosen =
    rankLead(rows.filter((row) => row.basis === "verifiedMechanism")) ??
    rankLead(rows.filter((row) => row.signal)) ??
    null;
  const lead = chosen?.row ?? null;
  const supporting = chosen ? chosen.report : reportsFor(null);
  const account = accountOf(supporting);
  return {
    // Never empty on this path. The old expression bottomed out at `""`
    // whenever no goal had a located failure, which rendered as an empty
    // paragraph with a border above it.
    // Nothing the server did explains a call no one could approve, so the
    // missing approver and its next step lead over the session's own account.
    issue:
      goals.find((goal) => goal.sentiment.label === NEEDS_APPROVAL_LABEL)
        ?.diagnosis.detail ??
      account ??
      (lead?.outcomePhrase?.trim() || undefined) ??
      leadGoal?.diagnosis.detail ??
      goals.find(
        (goal) =>
          representativeGoalRow(
            rows.filter((row) => row.goal.runId === goal.runId),
          )?.disposition === disposition,
      )?.diagnosis.detail ??
      "No session evidence available.",
    ...(account ? { account } : {}),
    ...(account && supporting?.sessionIds[0]
      ? { accountSessionId: supporting.sessionIds[0] }
      : {}),
    ...(supporting?.reportExcerpt
      ? {
          cited: {
            actual: supporting.reportExcerpt.actual,
            citations: [...supporting.reportExcerpt.citations],
          },
        }
      : {}),
    ...(lead?.signal ? { signal: lead.signal } : {}),
  };
}

export function deriveSwarmFindingsModelFromWire({
  journeyFindings: wire,
  personas,
  runs,
}: {
  journeyFindings: SwarmJourneyFindings;
  personas: ReadonlyArray<FindingsPersonaDoc>;
  runs: readonly SwarmOverviewRun[];
}): SwarmFindingsModel {
  const models = wire.personas.map((persona) => {
    const doc =
      personas.find((p) => p._id === persona.persona.personaRefId) ??
      personas.find((p) => p.name === persona.persona.name);
    const personaRows = wire.findings.filter(
      (row) =>
        row.persona.name === persona.persona.name &&
        row.persona.personaRefId === persona.persona.personaRefId,
    );
    const goals: GoalFindingsModel[] = persona.goalRunIds.map((runId) => {
      const rows = personaRows.filter((row) => row.goal.runId === runId);
      const run = runs.find((candidate) => candidate.runId === runId);
      const lead = representativeGoalRow(rows);
      const reports = rows.filter((row) => row.basis === "sessionReport");
      const report =
        representativeGoalRow(
          reports.filter((row) => row.reportExcerpt?.actual?.trim()),
        ) ?? representativeGoalRow(reports);
      const emptyStage = (): GoalStageModel => ({
        state: "none",
        evidence: [],
      });
      const stages: Record<JourneyStageId, GoalStageModel> = {
        connection: emptyStage(),
        discovery: emptyStage(),
        selection: emptyStage(),
        call: emptyStage(),
        response: emptyStage(),
        value: emptyStage(),
      };
      for (const row of rows) {
        if (!row.chainStage) continue;
        const stage = stages[JOURNEY_STAGE_BY_CHAIN[row.chainStage]];
        // A call nobody could approve was blocked, whatever the goal's verdict.
        const unanswered = row.signal === "approvalUnanswered";
        stage.state = worseStage(
          stage.state,
          unanswered ? "fail" : stageStateOf(row),
        );
        const tone = unanswered ? "fail" : toneOfDisposition(row.disposition);
        if (tone !== "muted")
          stage.evidence.push({
            tone,
            observation:
              row.mechanismPhrase ??
              // A recorded fact has no mechanism and no excerpt; without this
              // it would render as a feeling word ("Frustrated") rather than
              // as the thing that was actually observed.
              (row.signal ? SWARM_FINDING_SIGNAL_LABELS[row.signal] : null) ??
              row.reportExcerpt?.actual ??
              SWARM_FINDING_DISPOSITION_LABELS[row.disposition],
            meta: `${row.population.count} of ${row.population.total} sessions`,
            sessionId: row.sessionIds[0],
            ...(unanswered ? { detector: "approval_unanswered" as const } : {}),
          });
      }
      const diagnosisStage =
        JOURNEY_STAGES.find((stage) => stages[stage.id].state === "fail")?.id ??
        null;
      const needsApprover = goalNeededApprover({ diagnosisStage, stages });
      const disposition = lead?.disposition ?? "notMeasured";
      const reportUnavailable = sessionReportUnavailableMessage(
        rows.flatMap((row) => row.coverageNotes),
      );
      const reportStatus = reportUnavailable ?? "No session report is available.";
      return {
        runId,
        journeyRefId: lead?.goal.journeyRefId ?? run?.journeyRefId ?? "",
        title: lead?.goal.title ?? run?.journeyName ?? "Untitled goal",
        sessions: new Set(rows.flatMap((row) => row.sessionIds)).size,
        notRun: disposition === "notRun",
        sentiment: needsApprover
          ? { label: NEEDS_APPROVAL_LABEL, tone: "fail" }
          : {
              label: SWARM_FINDING_DISPOSITION_LABELS[disposition],
              tone: toneOfDisposition(disposition),
            },
        stages,
        diagnosisStage,
        diagnosis: needsApprover
          ? {
              title: NEEDS_APPROVAL_LABEL,
              detail: `A tool call needed human approval, but no approver was present. ${MISSING_APPROVER_NEXT_STEP}`,
            }
          : {
              title: SWARM_FINDING_DISPOSITION_LABELS[disposition],
              // A goal that never ran has no evidence to be missing: "No session
              // evidence available" read as an analysis gap on a goal whose
              // sessions were refused before they started (#5188). Same sentence
              // the legacy derivation uses.
              detail:
                (lead?.mechanismPhrase?.trim() || undefined) ??
                (lead?.reportExcerpt?.actual?.trim() || undefined) ??
                (report?.reportExcerpt?.actual?.trim() || undefined) ??
                (disposition === "notRun"
                  ? "No session launched for this goal, so nothing about the server was tested."
                  : !report && lead?.verdictSeen === "passed"
                    ? `The grader recorded this goal as met. ${reportStatus}`
                    : !report && lead?.verdictSeen === "failed"
                      ? `The grader recorded this goal as missed. ${reportStatus}`
                      : reportUnavailable
                        ? reportStatus
                        : "No session evidence available."),
            },
        defaultStage: diagnosisStage ?? "value",
      };
    });
    return {
      name: persona.persona.name,
      role: doc?.role,
      avatarSeed: persona.persona.personaRefId ?? persona.persona.name,
      avatarShape: doc?.avatarShape,
      avatarPalette: doc?.avatarPalette,
      sessionsAuthored: new Set(personaRows.flatMap((row) => row.sessionIds))
        .size,
      sentiment: {
        label: SWARM_FINDING_DISPOSITION_LABELS[persona.disposition],
        tone: toneOfDisposition(persona.disposition),
      },
      ...personaAccount(personaRows, goals, persona.disposition),
      goals,
    };
  });
  const { configured, started, limited } = wire.population;
  return {
    personas: models,
    launch: {
      total: configured,
      succeeded: started,
      failed: Math.max(0, configured - started - limited),
      rateLimited: limited,
    },
    neverLaunched: wire.summaryKind === "notLaunched",
    sessionCount: started,
    defaultPersonaIndex: Math.max(
      0,
      models.findIndex((p) => p.sentiment.tone === "fail"),
    ),
  };
}
