import type { GoalJudgePolicy } from "@/shared/judge-defaults";
import type { GoalJudgeConfig } from "@/components/shared/session-quality/judge-config";
import type { JourneyCriterion } from "@/shared/journey-rubric";

// Structural view of the SwarmsTab `Journey` / `HostItem` shapes — kept local so
// this module stays decoupled from the surface component (no import cycle).
export type JourneyListJourney = {
  createdByUserId?: string;
  projectId?: string;
  _id: string;
  personaRefId: string;
  name?: string;
  goal: string;
  hostIds: string[];
  serverAttachmentId?: string | null;
  /** Env-based fan-out (Project Environments). Non-empty ⇒ env-based; the
   * legacy `hostIds` are kept as inactive compat data. */
  environmentIds?: string[] | null;
  config: { sessionsPerTarget: number; maxTurns: number };
  /** Per-journey judge config, as `listJourneysByPersona` returns it. */
  judgeConfig?: GoalJudgeConfig;
  judgePolicy?: GoalJudgePolicy;
  /** Deterministic criteria. `null` from the wire when the journey has none. */
  rubric?: JourneyCriterion[] | null;
};
