/**
 * Goal lineage on the public goal API (KES-1219 "L0").
 *
 * Three optional goal fields the backend stores on `journeys` and freezes onto
 * `journeyRuns.snapshot` at launch:
 *
 *   judgeNote   — text only the judge reads; never shown to the simulated user.
 *   sources     — where the goal came from: up to ten `{ url, title? }`.
 *   possibleGap — the docs describe this and no tool obviously covers it.
 *
 * The limits match `convex/lib/goalLineage.ts` in mcpjam-backend, which refuses
 * the same values, so a body the route accepts is never cut downstream.
 * Canonical surface only: the deprecated `/journeys` aliases keep their shape.
 */
import { z } from "zod";

export const GOAL_LINEAGE_LIMITS = {
  judgeNoteMaxChars: 2_000,
  sourcesMax: 10,
  sourceUrlMaxChars: 2_048,
  sourceTitleMaxChars: 200,
} as const;

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

const judgeNoteField = z
  .string()
  .trim()
  .min(1, "judgeNote is empty. Send text, or null to clear the note.")
  .max(
    GOAL_LINEAGE_LIMITS.judgeNoteMaxChars,
    `judgeNote must be at most ${GOAL_LINEAGE_LIMITS.judgeNoteMaxChars} characters.`,
  );

const goalSourceSchema = z.strictObject({
  url: z
    .string()
    .trim()
    .max(
      GOAL_LINEAGE_LIMITS.sourceUrlMaxChars,
      `A source url must be at most ${GOAL_LINEAGE_LIMITS.sourceUrlMaxChars} characters.`,
    )
    .refine(isHttpUrl, "A source url must be an http or https link."),
  title: z
    .string()
    .trim()
    .min(1)
    .max(
      GOAL_LINEAGE_LIMITS.sourceTitleMaxChars,
      `A source title must be at most ${GOAL_LINEAGE_LIMITS.sourceTitleMaxChars} characters.`,
    )
    .optional(),
});

const sourcesField = z
  .array(goalSourceSchema)
  .max(
    GOAL_LINEAGE_LIMITS.sourcesMax,
    `sources can hold at most ${GOAL_LINEAGE_LIMITS.sourcesMax} entries.`,
  );

/** Spread into the canonical create body: absent means not set. */
export const goalLineageCreateShape = {
  judgeNote: judgeNoteField.optional(),
  sources: sourcesField.optional(),
  possibleGap: z.boolean().optional(),
};

/** Spread into the canonical PATCH body: `null` clears, absent leaves. */
export const goalLineageUpdateShape = {
  judgeNote: judgeNoteField.nullable().optional(),
  sources: sourcesField.nullable().optional(),
  possibleGap: z.boolean().nullable().optional(),
};

export type GoalSource = { url: string; title?: string };

export type GoalLineage = {
  judgeNote?: string;
  sources?: GoalSource[];
  possibleGap?: boolean;
};

/** Both create and PATCH values; other keys are dropped. */
const lineageArgsSchema = z.object(goalLineageUpdateShape);

type LineageInput = {
  judgeNote?: string | null;
  sources?: GoalSource[] | null;
  possibleGap?: boolean | null;
};

/**
 * The Convex arguments for the lineage fields the caller SENT, `null`
 * included. A field the caller left out is not forwarded: the create
 * mutation fingerprints its arguments, so a defaulted key would turn a
 * retried create into a refused key reuse.
 */
export function goalLineageArgs(body: object): LineageInput {
  // The route schemas add these fields on one surface only, so their parsed
  // type does not name them. The body is already validated: this only picks
  // the fields out, typed.
  const lineage = lineageArgsSchema.parse(body);
  return {
    ...(lineage.judgeNote !== undefined
      ? { judgeNote: lineage.judgeNote }
      : {}),
    ...(lineage.sources !== undefined ? { sources: lineage.sources } : {}),
    ...(lineage.possibleGap !== undefined
      ? { possibleGap: lineage.possibleGap }
      : {}),
  };
}

/**
 * The lineage fields a goal row (or a run snapshot) has set, and no others.
 * A cleared field is absent; `null` is read as cleared too, so a read never
 * returns one.
 */
export function goalLineageFields(row: LineageInput): GoalLineage {
  return {
    ...(row.judgeNote != null ? { judgeNote: row.judgeNote } : {}),
    ...(row.sources != null ? { sources: row.sources } : {}),
    ...(row.possibleGap != null ? { possibleGap: row.possibleGap } : {}),
  };
}

/** One rubric criterion as the run froze it: its id and the check it runs. */
export type FrozenGoalCriterion = {
  id: string;
  label?: string;
  predicate: { type: string } & Record<string, unknown>;
};

export type FrozenGoal = GoalLineage & {
  goal: string;
  rubric?: FrozenGoalCriterion[];
};

/**
 * The goal as the run launched it. Runs older than the lineage fields carry
 * the text alone and return `{ goal }`. A run with no goal text returns
 * nothing rather than an empty goal. The rubric appears when the goal had
 * one, which only the app can set (KES-1222).
 */
export function frozenGoalDto(
  snapshot:
    | (LineageInput & { goal?: string; rubric?: FrozenGoalCriterion[] })
    | undefined,
): FrozenGoal | undefined {
  if (!snapshot?.goal) return undefined;
  return {
    goal: snapshot.goal,
    ...goalLineageFields(snapshot),
    ...(snapshot.rubric?.length ? { rubric: snapshot.rubric } : {}),
  };
}
