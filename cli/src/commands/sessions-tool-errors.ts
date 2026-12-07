/**
 * `mcpjam cloud sessions tool-errors`: a swarm run's or an eval run's failed
 * tool calls, grouped by client, server, tool, where the call stopped and its
 * cause.
 *
 * One API response reads up to 200 sessions or 20 seconds, and its counts
 * cover only that page. The command reads every page and merges them with
 * `mergeToolErrorPages`, unless `--single-page` is given, which prints one
 * page and its `nextCursor`.
 */
import type { Command } from "commander";
import {
  getToolErrorsOperation,
  mergeToolErrorPages,
  type PlatformToolErrors,
} from "@mcpjam/sdk/platform";
import { resolveCloudProjectArgs } from "../lib/cloud-scope.js";
import { usageError, writeResult } from "../lib/output.js";
import {
  addProjectOption,
  parseIntegerOption,
  platformOptionsOf,
  runPlatformOperation,
  type PlatformOptions,
} from "../lib/platform-command.js";
import { getGlobalOptions } from "../lib/server-config.js";

/** A page may take 20 seconds server-side, so the default leaves room. */
const REQUEST_TIMEOUT_MS = 60_000;

type ToolErrorsOptions = PlatformOptions & {
  project?: string;
  swarmRun?: string;
  evalRun?: string;
  sessionLimit?: string;
  cursor?: string;
  singlePage?: boolean;
};

export function registerSessionsToolErrorsCommand(sessions: Command): void {
  addProjectOption(
    sessions
      .command("tool-errors")
      .description(
        "Group the failed tool calls of a swarm run or an eval run by client, server, tool, where the call stopped and its cause, with one example call per group. Reads every page of sessions and merges them; read the example's session with `cloud sessions trace --session <sessionId>`.",
      )
      .option("--swarm-run <swarmRunId>", "Read the sessions of this swarm run")
      .option("--eval-run <evalRunId>", "Read the iterations of this eval run")
      .option(
        "--session-limit <n>",
        "Sessions to read per page, 1-200 (default 200)",
      )
      .option("--cursor <cursor>", "Start from this page's nextCursor")
      .option(
        "--single-page",
        "Print one page, whose counts cover only its sessions, and its nextCursor",
      ),
  ).action(async (options: ToolErrorsOptions, command: Command) => {
    if ((options.swarmRun === undefined) === (options.evalRun === undefined)) {
      throw usageError("Name exactly one of --swarm-run or --eval-run.");
    }
    const sessionLimit = parseIntegerOption(
      options.sessionLimit,
      "--session-limit",
      { min: 1, max: 200 },
    );
    const globalOptions = getGlobalOptions(command, REQUEST_TIMEOUT_MS);
    const platformOptions = platformOptionsOf<ToolErrorsOptions>(command);
    const resolved = resolveCloudProjectArgs({
      project: platformOptions.project,
    });

    const pages: PlatformToolErrors[] = [];
    let project: { id: string } | undefined;
    let cursor = options.cursor;
    // Later pages read the project page 1 resolved, so a name or a default
    // that changes mid-read cannot point them at another project's run.
    let projectRef = resolved.project;
    do {
      const result = await runPlatformOperation(
        platformOptions,
        globalOptions.timeout,
        ({ client, signal }) =>
          getToolErrorsOperation.execute(
            {
              project: projectRef,
              swarmRun: options.swarmRun,
              evalRun: options.evalRun,
              cursor,
              sessionLimit,
            },
            { client, signal },
          ),
        {
          announce: pages.length === 0,
          quiet: globalOptions.quiet,
          projectScope: resolved.projectScope,
          command: "cloud sessions tool-errors",
        },
      );
      project = result.project;
      projectRef = result.project.id;
      pages.push(result.toolErrors);
      cursor = result.toolErrors.nextCursor;
      if (cursor !== undefined && !options.singlePage && !globalOptions.quiet) {
        const read = pages.reduce(
          (sum, page) => sum + page.coverage.sessionsRead,
          0,
        );
        process.stderr.write(`Read ${read} sessions. Reading the next page.\n`);
      }
    } while (cursor !== undefined && !options.singlePage);

    const merged = mergeToolErrorPages(pages);
    if (!merged.countsExact && !globalOptions.quiet) {
      process.stderr.write(
        `A page left ${merged.groupsOmitted} groups out past its 200, so the merged counts are lower bounds.\n`,
      );
    }
    writeResult(
      { project, pages: pages.length, ...merged },
      globalOptions.format,
    );
  });
}
