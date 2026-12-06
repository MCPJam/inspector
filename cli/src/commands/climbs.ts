/**
 * `mcpjam cloud climbs`: start a climb from a finished eval run, read and stop
 * it, and run a round. A round tries one change on a mock of the climb's server
 * and reruns the run's suite against it. Every command runs the operation of
 * the same name, so the CLI, the SDK, REST and MCP return the same results.
 *
 *   mcpjam cloud climbs start --run <id> --server "docs"
 *   mcpjam cloud climbs round --climb <id> --mock "docs (mock)" --aim pass_rate --summary "Clearer search description"
 *   mcpjam cloud climbs get --climb <id>
 */
import type { Command } from "commander";
import {
  getClimbOperation,
  listClimbsOperation,
  startClimbOperation,
  stopClimbOperation,
  submitClimbRoundOperation,
} from "@mcpjam/sdk/platform";
import { usageError } from "../lib/output.js";
import { addProjectOption, bindOperation, parseIntegerOption, type PlatformOptions } from "../lib/platform-command.js";

type Options = PlatformOptions & { project?: string };
const KINDS = ["pass_rate", "goal", "tokens", "tool_calls"] as const;
/**
 * A round reads the climb, its baseline run and the mock, then starts an eval
 * run: about twenty calls, past the burst a key gets, so some wait out the
 * rate limit. The 30s probe default timed out where `eval run` has 120s.
 */
const ROUND_TIMEOUT_MS = 120_000;
/**
 * A round starts its run, then registers itself with that run, so a timeout
 * between the two leaves a run that no round has and that spends credits
 * until it ends. The command takes no --idempotency-key, so the timeout says
 * how to find that run instead.
 */
const ROUND_TIMEOUT_ADVICE =
  "The round may have started its run without registering the round, and that run spends credits until it ends. " +
  "Read the climb with `mcpjam cloud climbs get --climb <id>`. If no round has the newest run of its suite " +
  "(`mcpjam cloud eval runs --suite <suite id>`), cancel that run with `mcpjam cloud eval cancel --run <id>`, then submit the round again.";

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
        .description("Read a climb: the client and models its rounds run with, targets, baseline numbers, and rounds with a member's reason for each keep or revert")
        .requiredOption("--climb <id>", "The climb's ID")
    ),
    getClimbOperation,
    (options: Options & { climb: string }) => ({ project: options.project, climb: options.climb })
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
          "Run one round: rerun the climb's suite with the mock in place of its server. Starts an eval run and returns at once. A climb takes at most 10 kept or reverted change rounds"
        )
        .requiredOption("--climb <id>", "The climb's ID")
        .requiredOption("--mock <id-or-name>", "The mock server holding the change")
        .requiredOption("--summary <text>", "What changed in the mock (up to 500 characters)")
        .option("--aim <key>", "The target key the change should move (required for a change round)")
        .option("--mock-version <n>", "The mock's current version, checked before the run, since a round runs the mock as it is now")
        .option("--baseline", "Run the mock unchanged to measure noise")
    ),
    submitClimbRoundOperation,
    (options: Options & { climb: string; mock: string; summary: string; aim?: string; mockVersion?: string; baseline?: boolean }) => ({
      project: options.project,
      climb: options.climb,
      mock: options.mock,
      summary: options.summary,
      aim: options.aim,
      version: parseIntegerOption(options.mockVersion, "--mock-version", { min: 1 }),
      kind: options.baseline ? ("baseline" as const) : ("change" as const),
    }),
    { defaultTimeoutMs: ROUND_TIMEOUT_MS, timeoutAdvice: ROUND_TIMEOUT_ADVICE }
  );
}
