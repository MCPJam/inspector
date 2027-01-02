import { JsonInputContext } from "../lib/json-input.js";
import { waitForSessionTurn } from "../lib/session-turn-retry.js";
import {
  addBrowserFlags,
  browserInput,
  registerSessionsBrowserCommands,
  type BrowserOptions,
} from "./sessions-browser.js";
import { registerSessionsExportCommands } from "./sessions-export.js";
import { registerSessionsToolErrorsCommand } from "./sessions-tool-errors.js";
/**
 * `mcpjam cloud sessions` — find a conversation, or list Playground chat
 * sessions.
 *
 * `search` spans every surface (Playground, user testing, evals, swarms).
 * `list` is the older Playground-only listing (`chat-sessions list`). It uses
 * the shared project-selection rule; pass `--all-projects` to list across
 * every accessible project (the previous default).
 *
 * `send`/`show`/`trace` are the agent Playground loop: send a message, read
 * the raw messages, read the per-turn spans. `send` SPENDS model credits and
 * takes a REQUIRED `--idempotency-key` — stable per intent, not per attempt,
 * so a retried invocation replays the completed turn instead of paying twice.
 */
import { Option, type Command } from "commander";
import {
  getChatSessionOperation,
  getChatSessionTraceOperation,
  compileRecordedAppCaseOperation,
  summarizeRecordedAppActionsOperation,
  proposeEvalCaseOperation,
  proposeEvalCasesOperation,
  listChatSessionsOperation,
  resolveProject,
  searchSessionsOperation,
  sendChatMessageOperation,
  type PlatformOperation,
} from "@mcpjam/sdk/platform";
import { usageError, writeResult } from "../lib/output.js";
import {
  addProjectOption,
  bindOperation,
  parseIntegerOption,
  platformOptionsOf,
  runPlatformOperation as runPlatformCommand,
  type PlatformOptions,
} from "../lib/platform-command.js";
import {
  appendProjectLinkHint,
  resolveCloudProjectArgs,
} from "../lib/cloud-scope.js";
import { getGlobalOptions } from "../lib/server-config.js";
import {
  REQUEST_EFFORT_FLAG_DESCRIPTION,
  parseEffortFlag,
} from "../lib/model-selection-flags.js";

type SearchOptions = PlatformOptions & {
  project?: string;
  query?: string;
  scope?: string;
  source?: string;
  status?: string;
  limit?: string;
  cursor?: string;
};

function requireQuery(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0) {
    throw usageError("--query needs search terms.");
  }
  return trimmed;
}

function parseSources(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const parsed = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (parsed.length === 0) {
    throw usageError(
      "--source was given but names no surfaces. Pass a comma-separated list (direct, scenario, eval, swarm), or omit the flag to search all of them."
    );
  }
  return parsed;
}

function validateOpInput<TInput>(
  op: PlatformOperation<TInput, unknown>,
  raw: unknown
): TInput {
  const parsed = op.inputSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    const error = new Error(`Invalid input: ${detail}`);
    (error as { exitCode?: number }).exitCode = 2;
    throw error;
  }
  return parsed.data;
}

const showSession: typeof getChatSessionOperation.execute = async (
  input,
  context
) => {
  let page = await getChatSessionOperation.execute(input, context);
  if (input.afterMessageIndex !== undefined || input.limit !== undefined) {
    if (page.nextMessageIndex !== undefined) {
      process.stderr.write(
        `More messages available. Continue with --after-message ${page.nextMessageIndex}.\n`
      );
    }
    return page;
  }

  if (
    page.nextMessageIndex === undefined &&
    (page.messages.length > 0 || !page.messageCount)
  ) {
    return page;
  }

  const projectId = page.projectId ?? undefined;
  const messages = [];
  let offset = 0;
  while (true) {
    if (page.messages.length === 0) {
      throw new Error("Session pagination returned an empty page.");
    }
    messages.push(...page.messages);
    const next = page.nextMessageIndex;
    if (next === undefined) return { ...page, messages };
    if (!Number.isSafeInteger(next) || next <= offset) {
      throw new Error(
        "Session pagination failed: nextMessageIndex did not advance."
      );
    }
    offset = next;
    page = await context.client.getChatSession(
      { sessionId: input.sessionId, projectId, afterMessageIndex: offset },
      { signal: context.signal }
    );
  }
};

export function registerSessionsCommands(program: Command): void {
  const sessions = program
    .command("sessions")
    .description(
      "List Playground chat sessions, or search conversations across Playground, user testing, evals and swarms."
    );

  addProjectOption(
    sessions
      .command("list")
      .description(
        "List Playground chat sessions, newest first (one project; pass --all-projects to include every accessible project)"
      )
  )
    .addOption(
      new Option(
        "--all-projects",
        "List sessions across every accessible project, ignoring the project link and MCPJAM_PROJECT"
      ).conflicts("project")
    )
    .option("--status <status>", "Filter by session status")
    .option("--limit <n>", "Maximum sessions to return (1-200)", (value) =>
      Number.parseInt(value, 10)
    )
    .action(
      async (
        options: PlatformOptions & {
          project?: string;
          allProjects?: boolean;
          status?: string;
          limit?: number;
        },
        command
      ) => {
        const globalOptions = getGlobalOptions(command);
        if (options.allProjects) {
          const input = validateOpInput(listChatSessionsOperation, {
            ...(options.status === undefined ? {} : { status: options.status }),
            ...(options.limit === undefined ? {} : { limit: options.limit }),
          });
          const result = await runPlatformCommand(
            platformOptionsOf(command),
            globalOptions.timeout,
            ({ client, signal }) =>
              listChatSessionsOperation.execute(input, { client, signal }),
            {
              quiet: globalOptions.quiet,
              cloudScope: { kind: "all-projects" },
            }
          );
          writeResult(result, globalOptions.format);
          return;
        }

        const resolved = resolveCloudProjectArgs(options);
        const result = await runPlatformCommand(
          platformOptionsOf(command),
          globalOptions.timeout,
          async ({ client, signal }) => {
            let project = resolved.project;
            if (project === undefined) {
              const page = await client.listProjects({}, { signal });
              const resolution = resolveProject(page.items, undefined);
              if (!resolution.ok) {
                throw usageError(
                  appendProjectLinkHint(
                    resolution.message,
                    resolved.projectScope
                  )
                );
              }
              project = resolution.project.id;
            }
            const input = validateOpInput(listChatSessionsOperation, {
              project,
              ...(options.status === undefined
                ? {}
                : { status: options.status }),
              ...(options.limit === undefined ? {} : { limit: options.limit }),
            });
            return listChatSessionsOperation.execute(input, {
              client,
              signal,
            });
          },
          {
            quiet: globalOptions.quiet,
            projectScope: resolved.projectScope,
            cloudScope: resolved.projectScope,
          }
        );
        writeResult(result, globalOptions.format);
      }
    );

  bindOperation(
    addProjectOption(
      sessions
        .command("search")
        .description(
          "Search a project's sessions by relevance. Searches titles and opening messages by default; pass --scope transcripts to search what was actually said inside the conversations. Every result carries a link you can open."
        )
        .requiredOption("--query <text>", "Search terms")
        .option(
          "--scope <scope>",
          "titles (default) or transcripts. Transcript search excludes sessions created before 2026-08-14."
        )
        .option(
          "--source <types>",
          "Comma-separated surfaces: direct, scenario, eval, swarm. Defaults to all."
        )
        .option("--status <status>", "active (default) or archived")
        .option("--limit <n>", "Results per page (1-200)")
        .option(
          "--cursor <cursor>",
          "Opaque cursor from a previous page's nextCursor. Page with the same --query and --scope you started with."
        )
    ),
    searchSessionsOperation,
    (options: SearchOptions) => ({
      query: requireQuery(options.query),
      project: options.project,
      scope: options.scope as "titles" | "transcripts" | undefined,
      sourceTypes: parseSources(options.source) as
        | ("direct" | "scenario" | "eval" | "swarm")[]
        | undefined,
      status: options.status as "active" | "archived" | undefined,
      limit: parseIntegerOption(options.limit, "--limit", {
        min: 1,
        max: 200,
      }),
      cursor: options.cursor,
    })
  );

  registerSessionsBrowserCommands(sessions);
  registerSessionsExportCommands(sessions);
  registerSessionsToolErrorsCommand(sessions);

  // ── Agent Playground ──────────────────────────────────────────────────────

  bindOperation(
    addBrowserFlags(
      addProjectOption(
        sessions
          .command("send")
          .description(
            "Send one message to a project's MCP servers and print the reply plus the raw tool calls, latency and token usage. SPENDS model credits. Omit --session to start a conversation; pass the sessionId it returns to continue one."
          )
          .requiredOption(
            "--message <text>",
            "The message to send, as the user"
          )
          .requiredOption(
            "--idempotency-key <key>",
            "Stable key for THIS turn's intent. Reuse it when retrying: a retry with the same key replays the completed turn instead of running and billing it again. Do NOT generate a fresh key per attempt."
          )
          .option(
            "--session <sessionId>",
            "Continue this session instead of starting one. Configuration is fixed at the first turn, so the config flags below are refused with a session. The per-turn flags are not: --client, --max-steps and --max-tool-calls apply to whichever turn sends them, and --client in particular must be RE-SENT on every turn of a host-bound conversation — a session started with --client alone refuses a continuation that omits it."
          )
          .option(
            "--model <modelId>",
            'Provider-prefixed model id, e.g. "anthropic/claude-sonnet-5". Omit it on the first turn to use the environment or client model; the resolved model stays pinned. A bare id is rejected rather than guessed.'
          )
          .option(
            "--client <hostId>",
            "Client ID (from `mcpjam cloud clients list`) to run the turn AS. A client that declares an agent harness (Claude Code, Codex, Cursor CLI) runs the REAL runtime; without one the turn runs MCPJam's emulated engine. Per-turn, NOT pinned to the session — pass it on every turn, and check the printed `engine` to see what ran. Continuing a session you started with --client alone REQUIRES it: without it the turn is refused rather than answered by the emulated engine. Alongside --environment it only asserts which host you expect (a mismatch is refused). It cannot be combined with --server: --client cannot be pinned beside a pinned server set, so a later turn that omitted it would run the emulated engine on a session established on the harness. Use --environment, or --client alone (which connects the client's own servers). A harness turn needs --tool-mode auto with no --max-tool-calls."
          )
          .option(
            "--environment <environmentId>",
            "Run against this environment's servers (mutually exclusive with --server). An environment pins its own host, so a harness environment runs its harness on every turn, continuations included."
          )
          .option(
            "--server <serverId...>",
            "Run against these project servers (mutually exclusive with --environment)"
          )
          .option("--no-servers", "Start with no MCP servers; the empty selection stays pinned.")
          .option("--system-prompt <text>", "System prompt for the session")
          .option(
            "--tool-mode <mode>",
            "read_only (default) advertises only tools annotated readOnlyHint:true. auto advertises everything and MAY CAUSE REAL SIDE EFFECTS."
          )
          .option("--max-steps <n>", "Maximum engine steps this turn (1-16)")
          .option(
            "--max-tool-calls <n>",
            "Cap the tool calls this turn may make. 0 answers without tools."
          )
          .option("--temperature <n>", "Sampling temperature (0-2)")
          .option(
            "--effort <level>",
            `${REQUEST_EFFORT_FLAG_DESCRIPTION} First turn only: pinned to the session, refused on a continuation. Replaces the temperature, so it cannot be combined with --temperature.`
          )
      )
    ),
    {
      ...sendChatMessageOperation,
      execute: (input, context) =>
        waitForSessionTurn(
          () => sendChatMessageOperation.execute(input, context),
          context.signal
        ),
    },
    (options: SendOptions) => ({
      idempotencyKey: options.idempotencyKey ?? "",
      message: options.message ?? "",
      browser: browserInput(options),
      project: options.project,
      sessionId: options.session,
      modelId: options.model,
      hostId: options.client,
      environmentId: options.environment,
      serverIds: sendServerIds(options),
      systemPrompt: options.systemPrompt,
      toolMode: options.toolMode as "read_only" | "auto" | undefined,
      maxSteps: parseIntegerOption(options.maxSteps, "--max-steps", {
        min: 1,
        max: 16,
      }),
      maxToolCalls: parseIntegerOption(
        options.maxToolCalls,
        "--max-tool-calls",
        { min: 0, max: 16 }
      ),
      temperature: parseFloatOption(options.temperature),
      reasoningEffort:
        options.effort !== undefined
          ? parseEffortFlag(options.effort)
          : undefined,
    }),
    // A Playground turn runs a model, and often tools with it. The 30s program
    // default expired mid-turn while the turn kept running and spending, which
    // reads to the caller as "it failed" when it had not.
    { defaultTimeoutMs: 360_000 }
  );

  bindOperation(
    addProjectOption(
      sessions
        .command("show")
        .description(
          "Print session metadata and all raw messages. Use --after-message or --limit for one window. Absolute message indices match `sessions trace` spans."
        )
        .requiredOption("--session <sessionId>", "The session to read")
        .option(
          "--after-message <index>",
          "Start the window at this absolute transcript index"
        )
        .option("--limit <n>", "Messages to return (1-200)")
    ),
    { ...getChatSessionOperation, execute: showSession },
    (options: ShowOptions) => ({
      sessionId: options.session ?? "",
      project: options.project,
      afterMessageIndex: parseIntegerOption(
        options.afterMessage,
        "--after-message",
        { min: 0 }
      ),
      limit: parseIntegerOption(options.limit, "--limit", { min: 1, max: 200 }),
    })
  );

  bindOperation(
    addProjectOption(
      sessions
        .command("trace")
        .description(
          "Print a session's per-turn execution spans: per-tool-call latency, token usage, and indices into the transcript. A turn an MCP event started also prints its event. Returns the LATEST turn by default — page older turns with --after-turn, or use --no-spans for cheap summaries."
        )
        .requiredOption("--session <sessionId>", "The session to trace")
        .option("--turn <turnId>", "Return exactly this turn")
        .option(
          "--after-turn <promptIndex>",
          "Page forward from this turn index (mutually exclusive with --turn)"
        )
        .option("--limit <n>", "Turns to return (1-20). Defaults to 1.")
        .option("--no-spans", "Return per-turn summaries without span payloads")
        .option("--app-recording", "Include recorded persona app actions")
    ),
    getChatSessionTraceOperation,
    (options: TraceOptions) => ({
      sessionId: options.session ?? "",
      project: options.project,
      turnId: options.turn,
      afterPromptIndex: parseIntegerOption(options.afterTurn, "--after-turn", {
        min: 0,
      }),
      limit: parseIntegerOption(options.limit, "--limit", { min: 1, max: 20 }),
      // Commander's `--no-spans` sets `spans: false` and leaves it `true` when
      // absent, so only an explicit opt-out is forwarded — the route's own
      // default stays the source of truth for everyone else.
      includeSpans: options.spans === false ? false : undefined,
      includeAppRecording: options.appRecording === true ? true : undefined,
    })
  );
  bindOperation(
    addProjectOption(
      sessions
        .command("propose-case")
        .description(
          "Propose an eval case from a Playground chat or goal-run session. Includes prompts, saved replies, approvals capped at the recorded calls, app clicks and typing, and suggested checks. " +
            "Read-only. Prints { sessionId, projectId, case, proposals, notes }. " +
            "After review, pass the case object to `cloud eval cases create --suite <suite> --json <case>`. " +
            "On create only, add source.chatSessionId to that object using the returned sessionId. " +
            "Copy --prompt to source.promptIndex (--prompt 0 means source.promptIndex: 0). Omit source.promptIndex for the whole session. " +
            "Set source.contentTransferAcknowledged to true only with explicit consent to transfer the session content."
        )
        .requiredOption("--session <sessionId>", "The session to turn into a case")
        .option(
          "--prompt <promptIndex>",
          "Compile only the turn this prompt opened (0-based). Defaults to the whole session."
        )
        .option("--title <title>", "The case title. Defaults to the first prompt.")
    ),
    proposeEvalCaseOperation,
    (options: PlatformOptions & { project?: string; session?: string; prompt?: string; title?: string }) => ({
      session: options.session ?? "",
      project: options.project,
      promptIndex: parseIntegerOption(options.prompt, "--prompt", { min: 0 }),
      title: options.title,
    })
  );
  bindOperation(
    addProjectOption(
      sessions
        .command("propose-cases")
        .description(
          "Turn a settled swarm run, a finished goal run, or up to 20 sessions, into proposed eval cases: a goal's case replays its passing session with the fewest tool calls and expects the goal as the run launched it. Prints { nextCursor?, skipped, cases }; save each case with `cloud eval cases create --json`."
        )
        .option("--swarm-run <swarmRunId>", "A settled swarm run: a case for each goal, oldest first")
        .option("--goal-run <goalRunId>", "A finished goal run")
        .option("--session <sessionId...>", "Sessions to turn into cases")
        .option("--route-assertions", "Put a goal case's recorded route checks in its steps")
        .option("--limit <n>", "Goals per page for a swarm run, 1-10. Defaults to 3.")
        .option("--cursor <cursor>", "The nextCursor of the previous page")
    ),
    proposeEvalCasesOperation,
    (
      options: PlatformOptions & {
        project?: string;
        swarmRun?: string;
        goalRun?: string;
        session?: string[];
        routeAssertions?: boolean;
        limit?: string;
        cursor?: string;
      }
    ) => ({
      project: options.project,
      swarmRunId: options.swarmRun,
      goalRunId: options.goalRun,
      sessionIds: options.session,
      includeRouteAssertions: options.routeAssertions,
      limit: parseIntegerOption(options.limit, "--limit", { min: 1, max: 10 }),
      cursor: options.cursor,
    })
  );
  bindOperation(
    sessions
      // Deprecated with its operation: still runs, no longer listed in help.
      .command("compile-app-case", { hidden: true })
      .description("Compile recorded persona clicks into a model-free eval case")
      .requiredOption("--json <input>", "Case inputs as JSON, @file, or - for stdin"),
    compileRecordedAppCaseOperation,
    (options: PlatformOptions & { json: string }) =>
      validateOpInput(
        compileRecordedAppCaseOperation,
        new JsonInputContext().parseJsonInputRecord(options.json, "--json")
      )
  );

  bindOperation(
    addProjectOption(
      sessions
        .command("summarize-app-actions")
        .description("Count persona app clicks and recording coverage across goal-run sessions")
        .requiredOption("--session <id...>", "Goal-run session IDs")
    ),
    summarizeRecordedAppActionsOperation,
    (options: PlatformOptions & { session: string[]; project?: string }) => ({
      sessionIds: options.session,
      project: options.project,
    })
  );

}

type SendOptions = BrowserOptions & {
  project?: string;
  message?: string;
  idempotencyKey?: string;
  session?: string;
  model?: string;
  client?: string;
  environment?: string;
  server?: string[];
  servers?: boolean;
  systemPrompt?: string;
  toolMode?: string;
  maxSteps?: string;
  maxToolCalls?: string;
  temperature?: string;
  effort?: string;
};

function sendServerIds(options: SendOptions): string[] | undefined {
  if (options.servers !== false) return options.server;
  if (options.server !== undefined) throw usageError("Use either --server or --no-servers.");
  return [];
}

type ShowOptions = PlatformOptions & {
  project?: string;
  session?: string;
  afterMessage?: string;
  limit?: string;
};

type TraceOptions = PlatformOptions & {
  project?: string;
  session?: string;
  turn?: string;
  afterTurn?: string;
  limit?: string;
  spans?: boolean;
  appRecording?: boolean;
};

/** Parse a float option, refusing a non-numeric value rather than dropping it. */
function parseFloatOption(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  // Rejected BEFORE `Number`, which maps "" and "   " to 0 — so an empty flag
  // would silently pin the session to a temperature of zero rather than
  // telling the caller their value was missing.
  if (value.trim() === "") {
    throw usageError("--temperature needs a number.");
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw usageError("--temperature must be a number.");
  }
  return parsed;
}
