import type { Command } from "commander";
import { usageError } from "../lib/output.js";

/**
 * Flags for a goal's lineage fields on `goals create` and `goals update`:
 * the judge-only note, where the goal came from, and the possible-gap mark.
 * The API checks the limits; these flags only shape what is sent.
 */

export type GoalLineageFlags = {
  judgeNote?: string;
  source?: string[];
  possibleGap?: boolean;
  clearJudgeNote?: boolean;
  clearSources?: boolean;
  clearPossibleGap?: boolean;
};

const collect = (value: string, previous: string[] = []) => [
  ...previous,
  value,
];

export function addGoalLineageOptions(
  command: Command,
  mode: "create" | "update"
): Command {
  command
    .option(
      "--judge-note <text>",
      "Text only the judge reads: an expected answer, or what counts as a good outcome when the server cannot do the task. The simulated user never sees it."
    )
    .option(
      "--source <url>",
      "A page the goal came from. Repeatable, up to 10.",
      collect
    );
  if (mode === "create") {
    return command.option(
      "--possible-gap",
      "Mark that the docs describe this and no tool obviously covers it."
    );
  }
  return command
    .option(
      "--possible-gap <bool>",
      "Set or unset the possible-gap mark (true or false)."
    )
    .option("--clear-judge-note", "Remove the judge note.")
    .option("--clear-sources", "Remove the goal's sources.")
    .option("--clear-possible-gap", "Remove the possible-gap mark.");
}

function parseBool(value: unknown, flag: string): boolean {
  if (value === true || value === "true") return true;
  if (value === "false") return false;
  throw usageError(`${flag} takes true or false.`);
}

function conflict(set: boolean, clear: boolean, flags: string): void {
  if (set && clear) {
    throw usageError(`${flags} cannot be used together.`);
  }
}

/** Operation input for `create_goal`: only the flags given. */
export function goalLineageCreateInput(options: GoalLineageFlags) {
  return {
    ...(options.judgeNote !== undefined
      ? { judgeNote: options.judgeNote }
      : {}),
    ...(options.source?.length
      ? { sources: options.source.map((url) => ({ url })) }
      : {}),
    ...(options.possibleGap ? { possibleGap: true } : {}),
  };
}

/** Operation input for `update_goal`: a clear flag sends `null`. */
export function goalLineageUpdateInput(options: GoalLineageFlags) {
  conflict(
    options.judgeNote !== undefined,
    Boolean(options.clearJudgeNote),
    "--judge-note and --clear-judge-note"
  );
  conflict(
    Boolean(options.source?.length),
    Boolean(options.clearSources),
    "--source and --clear-sources"
  );
  conflict(
    options.possibleGap !== undefined,
    Boolean(options.clearPossibleGap),
    "--possible-gap and --clear-possible-gap"
  );
  return {
    ...(options.clearJudgeNote
      ? { judgeNote: null }
      : options.judgeNote !== undefined
        ? { judgeNote: options.judgeNote }
        : {}),
    ...(options.clearSources
      ? { sources: null }
      : options.source?.length
        ? { sources: options.source.map((url) => ({ url })) }
        : {}),
    ...(options.clearPossibleGap
      ? { possibleGap: null }
      : options.possibleGap !== undefined
        ? { possibleGap: parseBool(options.possibleGap, "--possible-gap") }
        : {}),
  };
}
