/**
 * `mcpjam cloud climbs`: start a climb from a finished eval run, read and stop
 * it, and run a round. A round tries one change on a mock of the climb's server
 * and reruns the run's suite against it. Every command runs the operation of
 * the same name, so the CLI, the SDK, REST and MCP return the same results.
 *
 *   mcpjam cloud climbs start --run <id> --server "docs"
 *   mcpjam cloud climbs round --climb <id> --mock "docs (mock)" --aim pass_rate --summary "Clearer search description" --request-key <key>
 *   mcpjam cloud climbs get --climb <id> --mock "docs (mock)"
 *   mcpjam cloud climbs changes --climb <id> --format human
 */
import type { Command } from "commander";
import {
  getClimbChangesOperation,
  getClimbOperation,
  listClimbsOperation,
  startClimbOperation,
  stopClimbOperation,
  submitClimbRoundOperation,
} from "@mcpjam/sdk/platform";
import type { GetClimbChangesResult } from "@mcpjam/sdk/platform";
import { usageError } from "../lib/output.js";
import { addProjectOption, bindOperation, parseIntegerOption, type PlatformOptions } from "../lib/platform-command.js";

function removalScope(value?: string): "tools" | "skills" | "both" | undefined {
  if (value === undefined || value === "tools" || value === "skills" || value === "both") return value;
  throw usageError("--remove-all expects tools, skills or both.");
}

type Options = PlatformOptions & { project?: string };
const KINDS = ["pass_rate", "goal", "tokens", "tool_calls"] as const;
/**
 * A round reads the climb, its baseline run and the mock, then starts an eval
 * run: about twenty calls, past the burst a key gets, so some wait out the
 * rate limit. The 30s probe default timed out where `eval run` has 120s.
 */
const ROUND_TIMEOUT_MS = 120_000;
const ROUND_TIMEOUT_ADVICE =
  "Read the climb with mcpjam cloud climbs get --climb <id>. Retry with the same --request-key and unchanged inputs, never cancel an ordinary eval by timestamp.";

/** `kind` or `finding:<findingId>`, one per --target. A finding needs its ID. */
export function parseClimbTarget(value: string) {
  const [kind, findingId, ...rest] = value.split(":");
  if (kind === "finding" && findingId && rest.length === 0) return { kind: "finding" as const, findingId };
  const found = KINDS.find((candidate) => candidate === kind);
  if (!found || findingId !== undefined) {
    throw usageError(`--target must be one of ${KINDS.join(", ")}, or finding:<id> for a finding.`);
  }
  return { kind: found };
}

const shown = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));
const indented = (text: string) => text.replace(/^/gm, "    ");

/**
 * `--format human`: the hand-over's prompt as it is, ready to paste into a
 * coding agent, or a round's changes with each value before and after.
 */
export function formatClimbChanges(result: GetClimbChangesResult): string {
  if (result.view === "hand_over") {
    const lines = [result.prompt || "No change is kept yet, so there is nothing to hand over."];
    for (const round of result.revertedInside ?? []) {
      lines.push(`Round ${round.number} (${round.summary}) was reverted after later rounds were built on it, so the best round's mock still carries its change.`);
    }
    for (const round of result.keptElsewhere) {
      lines.push(`Round ${round.number} (${round.summary}) was kept too, but the best round's mock does not carry its change. Try it on top of the best mock in a new round to measure them together.`);
    }
    return lines.join("\n\n");
  }
  const against = result.against === null ? "the real server" : `round ${result.against}`;
  const versions = result.fromVersion === null ? `version ${result.toVersion}` : `version ${result.fromVersion} to ${result.toVersion}`;
  if (result.changes.length === 0 && result.skillEvidence === undefined) return `Round ${result.round} changed nothing compared with ${against} (${versions}).`;
  const lines = [`Round ${result.round} compared with ${against}, ${versions} of the mock:`];
  if (result.skillEvidence !== undefined) {
    const observed = result.skillEvidence;
    if (result.round === 0) {
      lines.push(`Server skills: ${observed?.complete ? "recorded" : "unknown"}.`);
    } else {
      lines.push(`Server skills vs. parent: ${observed?.parent?.status ?? "unknown"}. Against round 0: ${observed?.original?.status ?? "unknown"}.`);
    }
    lines.push("Use --format json to inspect delivery and verified reads by case.");
  }
  for (const change of result.changes) {
    lines.push("", `- ${change.summary}`);
    if (change.before !== undefined) lines.push(`  Before${change.beforeFrom === "server" ? " (real server)" : ""}:`, indented(shown(change.before)));
    if (change.after !== undefined) lines.push(`  After${change.afterFrom === "server" ? " (real server)" : ""}:`, indented(shown(change.after)));
  }
  return lines.join("\n");
}

export function registerClimbsCommands(cloud: Command): void {
  const climbs = cloud
    .command("climbs")
    .description("Climb: try one change a round on a mock of a server and keep what moves the numbers.");

  bindOperation(
    addProjectOption(
      climbs
        .command("start")
        .description("Start a climb from a finished eval run on one of its real servers. Prints the climb's ID")
        .requiredOption("--run <id>", "The finished eval run to climb from")
        .requiredOption("--server <id-or-name>", "The real server to improve")
        .option(
          "--target <kind>",
          `More to watch (repeatable): ${KINDS.join(", ")}, or finding:<id>. The pass rate, and the goal when the run has goal grades, are always watched`,
          (v: string, all: string[] = []) => [...all, v]
        )
    ),
    startClimbOperation,
    (options: Options & { run: string; server: string; target?: string[] }) => ({
      project: options.project,
      run: options.run,
      server: options.server,
      targets: options.target?.map(parseClimbTarget),
    })
  );

  bindOperation(
    addProjectOption(
      climbs
        .command("get")
        .description(
          "Read a climb: the client and models its rounds run with, targets, baseline numbers, rounds with a member's reason for each keep or revert, and the mock's sign-in",
        )
        .requiredOption("--climb <id>", "The climb's ID")
        .option(
          "--mock <id-or-name>",
          "The mock whose sign-in to show (defaults to the latest round's)",
        ),
    ),
    getClimbOperation,
    (options: Options & { climb: string; mock?: string }) => ({
      project: options.project,
      climb: options.climb,
      mock: options.mock,
    }),
  );

  bindOperation(
    addProjectOption(
      climbs
        .command("changes")
        .description(
          "What the climb kept, as the changes to make in the real server with a prompt for a coding agent (--format human prints the prompt), or with --round what one round changed on the mock"
        )
        .requiredOption("--climb <id>", "The climb's ID")
        .option("--round <n>", "A round's number, to read what it changed compared with the round it was measured against")
    ),
    getClimbChangesOperation,
    (options: Options & { climb: string; round?: string }) => ({
      project: options.project,
      climb: options.climb,
      round: parseIntegerOption(options.round, "--round", { min: 0 }),
    }),
    { formatHuman: formatClimbChanges }
  );

  bindOperation(
    addProjectOption(climbs.command("list").description("List the project's climbs")),
    listClimbsOperation,
    (options: Options) => ({ project: options.project })
  );

  bindOperation(
    addProjectOption(
      climbs.command("stop").description("Stop a climb so it takes no more rounds").requiredOption("--climb <id>", "The climb's ID")
    ),
    stopClimbOperation,
    (options: Options & { climb: string }) => ({ project: options.project, climb: options.climb })
  );

  bindOperation(
    addProjectOption(
      climbs
        .command("round")
        .description(
          "Run one round: rerun the climb's suite with the mock in place of its server. Starts an eval run and returns at once. A climb takes at most 10 settled change rounds"
        )
        .requiredOption("--climb <id>", "The climb's ID")
        .requiredOption("--mock <id-or-name>", "The mock server holding the change")
        .requiredOption("--summary <text>", "What changed in the mock (up to 500 characters)")
        .option("--aim <key>", "The target key the change should move (required for a change round)")
        .option("--mock-version <n>", "The mock's current version, checked before the run, since a round runs the mock as it is now")
        .requiredOption("--request-key <key>", "Choose a unique key and reuse it for an identical retry")
        .option("--parent <n>", "The settled round you edited")
        .option("--live-skills", "Discover the mock’s skills on each iteration. Required on the baseline and every change to remove skills.")
        .option("--remove <entries...>", "One group of hidden tool names or skill:// URIs")
        .option("--remove-all <scope>", "Hidden group from the parent: tools, skills or both")
        .option("--baseline", "Run the mock unchanged to measure noise")
    ),
    submitClimbRoundOperation,
    (options: Options & { climb: string; mock: string; summary: string; aim?: string; mockVersion?: string; baseline?: boolean; requestKey: string; parent?: string; remove?: string[]; liveSkills?: boolean; removeAll?: string }) => ({
      project: options.project,
      climb: options.climb,
      mock: options.mock,
      summary: options.summary,
      requestKey: options.requestKey,
      ...(options.liveSkills ? { liveSkillsEnabled: true as const } : {}),
      parent: parseIntegerOption(options.parent, "--parent", { min: 0 }),
      removals: options.remove?.map(name => ({kind: name.startsWith("skill://") ? "skill" as const : "tool" as const, name})),
      removeAll: removalScope(options.removeAll),
      aim: options.aim,
      version: parseIntegerOption(options.mockVersion, "--mock-version", { min: 1 }),
      kind: options.baseline ? ("baseline" as const) : ("change" as const),
    }),
    { defaultTimeoutMs: ROUND_TIMEOUT_MS, timeoutAdvice: ROUND_TIMEOUT_ADVICE }
  );
}
