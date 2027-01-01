/**
 * A suite's setup and cleanup scripts and its grading box settings (EFTW-90),
 * as the settings sheet drafts, checks and describes them.
 *
 * The platform validates and normalizes every save, so the limits here only
 * shape the hints under a field: nothing in this module refuses a save. Blank
 * scripts, an empty file list and `network: "none"` normalize away, so
 * "nothing set" has one spelling in the draft, `undefined`.
 */
import {
  MAX_CODE_SCRIPT_BYTES,
  MAX_CODE_SCRIPTS_TOTAL_BYTES,
  MAX_GRADING_FILES,
  gradingFilePathProblem,
  type CodeEvaluatorInput,
  type SuiteGradingInput,
  type SuiteScriptsInput,
} from "@mcpjam/sdk/contract";
import { EVAL_SETUP_CLEANUP_SCRIPTS_LABEL } from "@/shared/eval-suite-settings-manifest";

export type SuiteScripts = SuiteScriptsInput;
export type SuiteGrading = SuiteGradingInput;
export type ScriptSlot = keyof SuiteScripts;

/** Code evaluators as the platform keeps them: an empty list is none. */
export function normalizeCodeEvaluators(
  evaluators: readonly CodeEvaluatorInput[] | null | undefined,
): CodeEvaluatorInput[] | undefined {
  return evaluators?.length ? [...evaluators] : undefined;
}

/** The review dialog's row: names, with the ones this draft edited marked. */
export function describeCodeEvaluatorsChange(
  before: readonly CodeEvaluatorInput[] | undefined,
  after: readonly CodeEvaluatorInput[] | undefined,
): { label: string; before: string; after: string } {
  const describe = (
    list: readonly CodeEvaluatorInput[] | undefined,
    previous?: readonly CodeEvaluatorInput[],
  ) => {
    if (!list?.length) return "None";
    return list
      .map((evaluator) => {
        const name = evaluator.name ?? evaluator.id;
        const old = previous?.find((item) => item.id === evaluator.id);
        return old && JSON.stringify(old) !== JSON.stringify(evaluator)
          ? `${name} (edited)`
          : name;
      })
      .join(", ");
  };
  return {
    label: "Code evaluators",
    before: describe(before),
    after: describe(after, before),
  };
}

/** The fields a suite, or a run that froze them, carries. */
export type CodeGradingConfig = {
  scripts?: SuiteScripts | null;
  grading?: SuiteGrading | null;
  codeEvaluators?: ReadonlyArray<{ role?: string; script?: string }> | null;
};

/**
 * Each example works as written and shows the pairing cleanup depends on: no
 * script sees another's files, so both derive the same name from an ID.
 */
function exampleScript(
  variable: "MCPJAM_RUN_ID" | "MCPJAM_ITERATION_ID",
  phase: "setup" | "cleanup",
): string {
  const setup = phase === "setup";
  return [
    "set -e",
    setup
      ? "# The ID in the name lets the cleanup script find this account."
      : "# Use the same name as the setup script.",
    `account="test-$${variable}"`,
    `echo "${setup ? "Creating" : "Deleting"} $account"`,
    "# Replace echo with your own command. For example:",
    setup
      ? '# curl -fsS -X POST https://api.example.com/accounts -d "name=$account"'
      : '# curl -fsS -X DELETE "https://api.example.com/accounts/$account"',
  ].join("\n");
}

/** The four slots, in the order they run, with the words the row shows. */
export const SCRIPT_SLOTS = {
  runSetup: {
    key: "runSetup",
    title: "Before the run",
    action: "Set up",
    onFailure: "If it fails, the run stops.",
    about:
      "Runs in a separate sandbox, so the agent can't see files this script creates. Times out after 5 minutes. You can use $MCPJAM_RUN_ID.",
    example: exampleScript("MCPJAM_RUN_ID", "setup"),
  },
  iterationSetup: {
    key: "iterationSetup",
    title: "Before each iteration",
    action: "Set up",
    onFailure: "If it fails, the iteration is left out of the pass rate.",
    about:
      "If the agent has a sandbox, this script runs there and the agent can use files it creates. Times out after 5 minutes. You can use $MCPJAM_RUN_ID and $MCPJAM_ITERATION_ID.",
    example: exampleScript("MCPJAM_ITERATION_ID", "setup"),
  },
  iterationCleanup: {
    key: "iterationCleanup",
    title: "After each iteration",
    action: "Clean up",
    onFailure: "If it fails, the iteration shows a warning.",
    about:
      "Runs after any code evaluators, in a separate sandbox without the agent's files. Times out after 2 minutes. You can use $MCPJAM_RUN_ID and $MCPJAM_ITERATION_ID.",
    example: exampleScript("MCPJAM_ITERATION_ID", "cleanup"),
  },
  runCleanup: {
    key: "runCleanup",
    title: "After the run",
    action: "Clean up",
    onFailure: "If it fails, the run shows a warning.",
    about:
      "Runs in a separate sandbox without files from earlier scripts. Times out after 2 minutes. You can use $MCPJAM_RUN_ID.",
    example: exampleScript("MCPJAM_RUN_ID", "cleanup"),
  },
} satisfies {
  [Slot in ScriptSlot]: {
    key: Slot;
    title: string;
    action: string;
    onFailure: string;
    about: string;
    example: string;
  };
};

export const SCRIPT_SLOTS_IN_RUN_ORDER = Object.values(SCRIPT_SLOTS);

export function scriptSlotTitle(slot: ScriptSlot): string {
  return SCRIPT_SLOTS[slot]?.title ?? slot;
}

/** Rebuilt in run order, so two equal values always compare equal. */
function inRunOrder(
  read: (slot: ScriptSlot) => string | undefined,
): SuiteScripts | undefined {
  const out: SuiteScripts = {};
  for (const { key } of SCRIPT_SLOTS_IN_RUN_ORDER) {
    const text = read(key);
    if (text) out[key] = text;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Scripts as the platform keeps them: blank ones dropped. */
export function normalizeScripts(
  scripts: SuiteScripts | null | undefined,
): SuiteScripts | undefined {
  return inRunOrder((slot) => {
    const text = scripts?.[slot];
    return text?.trim() ? text : undefined;
  });
}

/** `scripts` with one slot set to `text`, or removed when `text` is empty. */
export function withScript(
  scripts: SuiteScripts | undefined,
  slot: ScriptSlot,
  text: string | undefined,
): SuiteScripts | undefined {
  return inRunOrder((key) => (key === slot ? text : scripts?.[key]));
}

export function hasScripts(scripts: SuiteScripts | null | undefined): boolean {
  return normalizeScripts(scripts) !== undefined;
}

function grading(
  files: string[] | undefined,
  web: boolean,
): SuiteGrading | undefined {
  if (!files?.length && !web) return undefined;
  return {
    ...(files?.length ? { files } : {}),
    ...(web ? { network: "web" as const } : {}),
  };
}

/** Grading settings as the platform keeps them: trimmed paths, no blanks. */
export function normalizeGrading(
  value: SuiteGrading | null | undefined,
): SuiteGrading | undefined {
  const files = (value?.files ?? []).map((path) => path.trim()).filter(Boolean);
  return grading(files, value?.network === "web");
}

/** One path per line, kept as typed until the save trims it. */
export function withGradingFiles(
  value: SuiteGrading | undefined,
  text: string,
): SuiteGrading | undefined {
  return grading(text ? text.split("\n") : undefined, value?.network === "web");
}

export function withGradingNetwork(
  value: SuiteGrading | undefined,
  web: boolean,
): SuiteGrading | undefined {
  return grading(value?.files, web);
}

export function hasGrading(value: SuiteGrading | null | undefined): boolean {
  return normalizeGrading(value) !== undefined;
}

/** The draft's two values, read off a suite or normalized for a save. */
export function readCodeGradingValues(source: CodeGradingConfig): {
  scripts: SuiteScripts | undefined;
  grading: SuiteGrading | undefined;
} {
  return {
    scripts: normalizeScripts(source.scripts),
    grading: normalizeGrading(source.grading),
  };
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Rounded up, so a script one byte over the cap never reads as the cap. */
function kilobytes(bytes: number): string {
  return `${Math.ceil(bytes / 1024)} KB`;
}

/** The hint under a script the platform would refuse for its size. */
export function scriptSizeHint(text: string | undefined): string | undefined {
  const bytes = text ? utf8Bytes(text) : 0;
  return bytes > MAX_CODE_SCRIPT_BYTES
    ? `This script is ${kilobytes(bytes)}. A script can be at most ${kilobytes(MAX_CODE_SCRIPT_BYTES)}.`
    : undefined;
}

/** Scripts and code evaluators share one cap on the suite. */
export function totalSizeHint(
  scripts: SuiteScripts | undefined,
  codeEvaluators: CodeGradingConfig["codeEvaluators"],
): string | undefined {
  const bodies = [
    ...SCRIPT_SLOTS_IN_RUN_ORDER.map(({ key }) => scripts?.[key] ?? ""),
    ...(codeEvaluators ?? []).map((evaluator) => evaluator.script ?? ""),
  ];
  const total = bodies.reduce((sum, body) => sum + utf8Bytes(body), 0);
  return total > MAX_CODE_SCRIPTS_TOTAL_BYTES
    ? `Scripts and code evaluators can total at most ${kilobytes(MAX_CODE_SCRIPTS_TOTAL_BYTES)}. These total ${kilobytes(total)}.`
    : undefined;
}

/** Why each declared path would be refused, in the order they are listed. */
export function gradingFileHints(
  files: readonly string[] | undefined,
): string[] {
  const paths = (files ?? []).map((path) => path.trim()).filter(Boolean);
  const hints = paths.flatMap((path) => {
    const problem = gradingFilePathProblem(path);
    const shown = path.length > 60 ? `${path.slice(0, 60)}…` : path;
    return problem ? [`${shown} ${problem}.`] : [];
  });
  return paths.length > MAX_GRADING_FILES
    ? [
        `Copy at most ${MAX_GRADING_FILES} paths. This list has ${paths.length}.`,
        ...hints,
      ]
    : hints;
}

function describeScripts(
  value: SuiteScripts | undefined,
  previous?: SuiteScripts,
): string {
  const slots = SCRIPT_SLOTS_IN_RUN_ORDER.filter(({ key }) => value?.[key]).map(
    ({ key, title }) =>
      previous?.[key] && previous[key] !== value?.[key]
        ? `${title} (edited)`
        : title,
  );
  return slots.length ? slots.join(", ") : "None";
}

function describeGrading(
  value: SuiteGrading | undefined,
  previous?: SuiteGrading,
): string {
  const files = value?.files ?? [];
  const edited =
    previous !== undefined &&
    files.length > 0 &&
    files.length === (previous.files?.length ?? 0) &&
    files.join("\n") !== previous.files?.join("\n");
  const parts = [
    ...(files.length
      ? [
          `${files.length} file${files.length === 1 ? "" : "s"}${edited ? " (edited)" : ""}`,
        ]
      : []),
    ...(value?.network === "web" ? ["web access"] : []),
  ];
  if (!parts.length) return "None";
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The review dialog's row for either key: before, and what changed after. */
export function describeCodeGradingChange(
  key: "scripts" | "grading",
  before: Pick<CodeGradingConfig, "scripts" | "grading">,
  after: Pick<CodeGradingConfig, "scripts" | "grading">,
): { label: string; before: string; after: string } {
  if (key === "scripts") {
    const previous = before.scripts ?? undefined;
    return {
      label: EVAL_SETUP_CLEANUP_SCRIPTS_LABEL,
      before: describeScripts(previous),
      after: describeScripts(after.scripts ?? undefined, previous),
    };
  }
  const previous = before.grading ?? undefined;
  return {
    label: "Grading",
    before: describeGrading(previous),
    after: describeGrading(after.grading ?? undefined, previous),
  };
}

/**
 * What in this config runs in an eval sandbox of its own: every script, and
 * Required code evaluators. Advisory ones don't count: a runner without
 * sandboxes declares them Not run rather than refusing the run.
 */
export function sandboxPhaseNeeds(
  config: CodeGradingConfig | null | undefined,
): string[] {
  return [
    ...(hasScripts(config?.scripts) ? ["setup and cleanup scripts"] : []),
    ...(hasRequiredCodeEvaluator(config) ? ["Required code evaluators"] : []),
  ];
}

/**
 * What needs the agent's own box, so can't run while the agent runs on the
 * member's machine. Run setup and cleanup get boxes of their own.
 */
export function agentBoxNeeds(
  config: CodeGradingConfig | null | undefined,
): string[] {
  const scripts = config?.scripts;
  return [
    ...(scripts?.iterationSetup?.trim() || scripts?.iterationCleanup?.trim()
      ? ["iteration setup and cleanup scripts"]
      : []),
    ...(normalizeGrading(config?.grading)?.files
      ? ["files to copy for grading"]
      : []),
    ...(hasRequiredCodeEvaluator(config) ? ["Required code evaluators"] : []),
  ];
}

function hasRequiredCodeEvaluator(
  config: CodeGradingConfig | null | undefined,
): boolean {
  return (config?.codeEvaluators ?? []).some(
    (evaluator) => evaluator.role === "required",
  );
}

/** "a", "a and b", "a, b and c". */
export function joinNeeds(needs: readonly string[]): string {
  return needs.length < 2
    ? (needs[0] ?? "")
    : `${needs.slice(0, -1).join(", ")} and ${needs[needs.length - 1]}`;
}
