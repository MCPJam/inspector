/**
 * `mcpjam cloud swarms run|plan|stop|resume`: launch a whole swarm run on the
 * server, see what it would launch first, stop it, and finish a stopped one.
 *
 * A launch names what it starts in one way: a swarm (the positional, which
 * launches the goals of its latest swarm run), `--swarm-run` (that run's
 * goals again) or `--goal` alone (exactly those goals). With a swarm or a
 * swarm run, `--goal` narrows which of its goals launch.
 */
import { randomUUID } from "node:crypto";
import type { Command } from "commander";
import {
  launchSwarmRunOperation,
  planSwarmRunOperation,
  resumeSwarmRunOperation,
  stopSwarmRunOperation,
} from "@mcpjam/sdk/platform";
import { usageError } from "../lib/output.js";
import {
  addProjectOption,
  bindOperation,
  parseIntegerOption,
  type PlatformOptions,
} from "../lib/platform-command.js";

/** Bounds mirrored from the operation schema, so a typo fails locally. */
const ITERATIONS_BOUNDS = { min: 1, max: 5 };
const SPONSORED_BOUNDS = { min: 0 };

type SelectorOptions = PlatformOptions & {
  project?: string;
  swarmRun?: string;
  goal?: string[];
  iterations?: string;
  environment?: string[];
  expectedSponsored?: string;
  mcpRequestsPerMinute?: string;
  mcpBackoff?: string;
};

const collect = (value: string, previous: string[] = []) => [
  ...previous,
  value,
];

function addSelectorOptions(command: Command): Command {
  return addProjectOption(
    command
      .argument("[swarm]", "Swarm ID: launch the goals of its latest swarm run")
      .option("--swarm-run <id>", "Launch this swarm run's goals again")
      .option(
        "--goal <id>",
        "Only this goal. Repeatable. With no swarm and no --swarm-run, launch exactly these goals.",
        collect
      )
      .option(
        "--iterations <n>",
        "Sessions per target for every goal (1-5). Sessions = goals x targets x iterations, and every session spends."
      )
      .option(
        "--environment <id>",
        "Run every goal against this environment instead of its own targets. Repeatable, up to 10.",
        collect
      )
      .option(
        "--expected-sponsored <n>",
        "Refuse the launch, starting nothing, if fewer than this many conversations would be sponsored."
      )
      .option(
        "--mcp-requests-per-minute <n>",
        "Cap request starts per minute to each MCP server (1-600)"
      )
      .option(
        "--mcp-backoff <on|off>",
        "Pause when an MCP server rate-limits requests (on by default when a rate is set)"
      )
  );
}

/** The launch request the flags name, minus its key. */
function selectorInput(options: SelectorOptions, swarm: string | undefined) {
  if (swarm && options.swarmRun) {
    throw usageError("Name a swarm or --swarm-run, not both.");
  }
  const goals = options.goal ?? [];
  if (!swarm && !options.swarmRun && goals.length === 0) {
    throw usageError("Name what to launch: a swarm, --swarm-run or --goal.");
  }
  const iterations = parseIntegerOption(
    options.iterations,
    "--iterations",
    ITERATIONS_BOUNDS
  );
  const expectedSponsored = parseIntegerOption(
    options.expectedSponsored,
    "--expected-sponsored",
    SPONSORED_BOUNDS
  );
  const narrowed = Boolean(swarm || options.swarmRun);
  const requestsPerMinute = parseIntegerOption(
    options.mcpRequestsPerMinute,
    "--mcp-requests-per-minute",
    { min: 1, max: 600 }
  );
  const backoff = options.mcpBackoff;
  if (backoff !== undefined && backoff !== "on" && backoff !== "off") {
    throw usageError("--mcp-backoff must be on or off.");
  }
  return {
    project: options.project,
    ...(swarm ? { swarm } : {}),
    ...(options.swarmRun ? { swarmRun: options.swarmRun } : {}),
    ...(goals.length > 0
      ? narrowed
        ? { goalIds: goals }
        : { goals: goals.map((goalId) => ({ goalId })) }
      : {}),
    ...(iterations !== undefined ? { iterations } : {}),
    ...(options.environment?.length
      ? { environmentIds: options.environment }
      : {}),
    ...(expectedSponsored !== undefined ? { expectedSponsored } : {}),
    ...(requestsPerMinute !== undefined || backoff !== undefined
      ? {
          mcpTraffic: {
            ...(requestsPerMinute !== undefined ? { requestsPerMinute } : {}),
            ...(backoff !== undefined ? { backoff: backoff === "on" } : {}),
          },
        }
      : {}),
  };
}

export function registerSwarmRunLaunchCommands(swarms: Command): void {
  bindOperation(
    addSelectorOptions(
      swarms
        .command("run")
        .description(
          "Launch a swarm run: every goal of a swarm, of a swarm run, or a list of goals. Returns once the first goal started; the rest start on the server. Spends credits on every session: run `swarms plan` with the same flags first to see the count."
        )
        .option(
          "--preapprove-mcp-tool <server-id=tool-name>",
          "Let unattended Claude Code call this exact tool on this server. Repeatable.",
          collect
        )
        .option(
          "--idempotency-key <key>",
          "Retry key. The same key returns the same launch, and resumes it once stopped. One is made and printed when you leave it out."
        )
    ),
    launchSwarmRunOperation,
    (
      options: SelectorOptions & { idempotencyKey?: string; preapproveMcpTool?: string[] },
      swarm?: string
    ) => {
      const input = selectorInput(options, swarm);
      const preapprovedMcpTools = options.preapproveMcpTool?.map((pair) => {
        const separator = pair.indexOf("=");
        if (separator < 1 || separator === pair.length - 1) {
          throw usageError("--preapprove-mcp-tool expects a server ID and exact tool name separated by =.");
        }
        return { serverId: pair.slice(0, separator), toolName: pair.slice(separator + 1) };
      });
      const idempotencyKey = options.idempotencyKey ?? randomUUID();
      if (options.idempotencyKey === undefined) {
        // On stderr, before the call: a retry after a dropped response needs
        // the key, and `--format json` stdout stays parseable.
        process.stderr.write(
          `Swarm launch idempotency key: ${idempotencyKey} (pass --idempotency-key ${idempotencyKey} to retry it)\n`
        );
      }
      return { ...input, idempotencyKey, ...(preapprovedMcpTools ? { preapprovedMcpTools } : {}) };
    }
  );

  bindOperation(
    addSelectorOptions(
      swarms
        .command("plan")
        .description(
          "Show what `swarms run` would launch with the same flags, with nothing launched: each goal's targets, iterations and sessions, the total, any problem that would refuse it, and how it would be funded."
        )
    ),
    planSwarmRunOperation,
    (options: SelectorOptions, swarm?: string) => selectorInput(options, swarm)
  );

  bindOperation(
    addProjectOption(
      swarms
        .command("stop")
        .description(
          "Stop a swarm run: its launch starts no more goals, and every goal run still running stops. Results already collected are kept."
        )
        .argument("<swarm-run>", "Swarm run ID")
    ),
    stopSwarmRunOperation,
    (options: SelectorOptions, swarmRun = "") => ({
      project: options.project,
      swarmRun,
    })
  );

  bindOperation(
    addProjectOption(
      swarms
        .command("resume")
        .description(
          "Start the goals your stopped or interrupted launch did not start, with the keys they were given, so none starts twice. Spends credits on their sessions."
        )
        .argument("<swarm-run>", "Swarm run ID")
    ),
    resumeSwarmRunOperation,
    (options: SelectorOptions, swarmRun = "") => ({
      project: options.project,
      swarmRun,
    })
  );
}
