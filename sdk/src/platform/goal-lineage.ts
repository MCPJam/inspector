import { z } from "zod";

/**
 * Goal lineage: three optional goal fields, frozen onto each run at launch.
 *
 * The limits match the API's. A value over a limit is refused, never cut.
 */

/** Where a goal came from. Generated sources carry a url and no title. */
export interface PlatformGoalSource {
  /** An http or https link, at most 2,048 characters. */
  url: string;
  /** At most 200 characters. */
  title?: string;
}

/** The lineage fields a goal read returns when they are set. */
export interface PlatformGoalLineage {
  /**
   * Text only the judge reads: an expected answer, or what counts as a good
   * outcome when the server cannot do the task. The simulated user never
   * sees it. 1 to 2,000 characters.
   */
  judgeNote?: string;
  /** Where the goal came from, up to 10. */
  sources?: PlatformGoalSource[];
  /**
   * The product's docs describe this and no tool obviously covers it. A
   * possibility to test, never a claim that the server cannot do it.
   */
  possibleGap?: boolean;
}

/** On an update, `null` clears a field and omitting it leaves it alone. */
export interface PlatformGoalLineageUpdate {
  judgeNote?: string | null;
  sources?: PlatformGoalSource[] | null;
  possibleGap?: boolean | null;
}

/**
 * The goal as a run launched it. Runs launched before the lineage fields
 * existed return `{ goal }` alone.
 */
export interface PlatformFrozenGoal extends PlatformGoalLineage {
  goal: string;
  /** The goal's rubric, when it had one. Only the app can set a rubric. */
  rubric?: PlatformFrozenGoalCriterion[];
}

/** One rubric criterion as the run froze it. */
export interface PlatformFrozenGoalCriterion {
  id: string;
  label?: string;
  /** The check it runs, such as `{type: "toolNeverCalled", toolName}`. */
  predicate: { type: string } & Record<string, unknown>;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

const judgeNoteInput = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .describe(
    "Text only the judge reads (an expected answer, or what counts as a good outcome when the server cannot do it). The simulated user never sees it. At most 2,000 characters."
  );

const sourcesInput = z
  .array(
    z
      .object({
        url: z
          .string()
          .trim()
          .max(2048)
          .refine(isHttpUrl, "A source url must be an http or https link."),
        title: z.string().trim().min(1).max(200).optional(),
      })
      .strict()
  )
  .max(10)
  .describe("Where the goal came from: up to 10 of {url, title?}.");

const possibleGapInput = z
  .boolean()
  .describe(
    "The docs describe this and no tool obviously covers it. States a possibility, never that the server cannot do it."
  );

/** Spread into an operation's create input. */
export const goalLineageCreateInputShape = {
  judgeNote: judgeNoteInput.optional(),
  sources: sourcesInput.optional(),
  possibleGap: possibleGapInput.optional(),
};

/** Spread into an operation's update input: `null` clears. */
export const goalLineageUpdateInputShape = {
  judgeNote: judgeNoteInput
    .nullable()
    .optional()
    .describe("The judge-only note. null clears it."),
  sources: sourcesInput.nullable().optional().describe("null clears them."),
  possibleGap: possibleGapInput
    .nullable()
    .optional()
    .describe("null clears it."),
};

/**
 * The lineage fields an input names, `null` included, and no others: an
 * omitted field must stay off the request, because the API fingerprints a
 * create's body for idempotent replay.
 */
export function pickGoalLineage<T extends PlatformGoalLineageUpdate>(
  input: T
): Pick<T, keyof PlatformGoalLineageUpdate> {
  return {
    ...(input.judgeNote !== undefined ? { judgeNote: input.judgeNote } : {}),
    ...(input.sources !== undefined ? { sources: input.sources } : {}),
    ...(input.possibleGap !== undefined
      ? { possibleGap: input.possibleGap }
      : {}),
  };
}
