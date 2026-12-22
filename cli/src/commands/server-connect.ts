import type { Command } from "commander";
import {
  cancelProjectServerConnectionOperation,
  connectProjectServerOperation,
  getProjectServerConnectionStatusOperation,
  listProjectsOperation,
  type PlatformOperation,
} from "@mcpjam/sdk/platform";
import { openUrlInBrowser } from "@mcpjam/sdk";
import {
  setProcessExitCode,
  usageError,
  writeResult,
  type OutputFormat,
} from "../lib/output.js";
import { recordCommandOutcome } from "../lib/command-outcome.js";
import {
  platformOptionsOf,
  runPlatformCommand,
  type CloudClientContext,
  type PlatformOptions as SharedPlatformOptions,
} from "../lib/platform-command.js";
import {
  resolveCloudProjectArgs,
  type ProjectCloudScope,
} from "../lib/cloud-scope.js";
import {
  canPromptForProject,
  projectRequiredError,
  promptForProject,
} from "../lib/project-picker.js";
import { getGlobalOptions } from "../lib/server-config.js";

type PlatformOptions = SharedPlatformOptions & {
  project?: string;
};

/**
 * Who a handoff link will belong to, and which deployment it lives on.
 *
 * WHY THIS EXISTS. A handoff link is bound to the account that created it, and
 * the browser that opens it is refused unless it is signed in to that same
 * account. Nothing in the old output said which account that was, so the two
 * ends could disagree with no warning and no way to diagnose it — most sharply
 * when an agent runs this command and relays the link to a person, because the
 * agent cannot see either side of the mismatch.
 *
 * The deployment goes on the line too. This CLI can be pointed at prod,
 * staging, or a local server, and a link only works on the one that minted it.
 *
 * BEST EFFORT, ALWAYS. The connection request already succeeded by the time
 * this runs; failing the command because a decorative lookup failed would
 * trade a working result for none. An unresolved account simply drops that
 * half of the sentence.
 */
async function resolveHandoffAudience(
  context: Pick<CloudClientContext, "client" | "webOrigin">,
  signal?: AbortSignal,
): Promise<{ email: string | null; origin: string }> {
  try {
    const me = await context.client.getMe({ signal });
    return { email: me.email ?? null, origin: context.webOrigin };
  } catch {
    // An unresolved account drops that half of the sentence, nothing more.
    return { email: null, origin: context.webOrigin };
  }
}

/** The audience line, as printed. Pure, so its wording is testable without a
 * network call. */
function describeHandoffAudience(audience: {
  email: string | null;
  origin: string;
}): string {
  const host = new URL(audience.origin).host;
  return audience.email
    ? `This link belongs to ${audience.email} on ${host}. Open it in a browser signed in to that account.\n`
    : `This link belongs to the account this CLI is logged into, on ${host}. Open it in a browser signed in to that account — \`mcpjam cloud whoami\` names it.\n`;
}

/**
 * The commands that follow or stop a request left running. A request exists
 * only on the deployment that created it, so a one-off `--api-url` goes on the
 * line, single-quoted so zsh does not glob a bracketed IPv6 host. Credentials
 * never do: a key or header passed as a flag is named, not printed.
 */
function recoveryCommands(
  connectionRequestId: string,
  options: SharedPlatformOptions,
): { status: string; cancel: string; credentialNote: string } {
  const target = `--request ${connectionRequestId}${
    options.apiUrl
      ? ` --api-url '${options.apiUrl.replace(/'/g, "'\\''")}'`
      : ""
  }`;
  return {
    status: `mcpjam cloud projects servers connect-status ${target}`,
    cancel: `mcpjam cloud projects servers connect-cancel ${target}`,
    credentialNote:
      options.apiKey || options.apiHeader?.length
        ? "Pass the same --api-key and --api-header flags this command used.\n"
        : "",
  };
}
/**
 * The handoff-first connection flow under `cloud projects servers`: `connect`
 * and the `connect-status` / `connect-cancel` pair that follow a request it
 * left running.
 */
export function registerServerConnectCommands(servers: Command): void {
  servers
    .command("connect")
    .description(
      "Connect an MCP server URL to a project, authorizing in a browser if needed",
    )
    .requiredOption("--url <url>", "MCP server URL to connect")
    .option("--project <id-or-name>", "Project name or ID")
    .option(
      "--server <id>",
      "Existing server ID, when the project has several on this URL",
    )
    .option("--name <name>", "Name for the server, if one is created")
    .option("--reauthorize", "Force a fresh authorization")
    .option(
      "--no-browser",
      "Print the authorization link instead of opening it",
    )
    .option("--no-wait", "Return as soon as the request is created")
    .action(
      async (
        options: PlatformOptions & {
          url: string;
          server?: string;
          name?: string;
          reauthorize?: boolean;
          browser?: boolean;
          wait?: boolean;
        },
        command,
      ) => {
        const globalOptions = getGlobalOptions(command);
        const platformOptions = platformOptionsOf<PlatformOptions>(command);

        // Parsed at the keyboard, like every sibling command here. Commander
        // hands back whatever was typed, so without this `--url " "` and
        // `--url file:///etc/passwd` travel all the way to the API to be
        // rejected there — a slower, vaguer error for a mistake visible now.
        const resolved = resolveCloudProjectArgs(platformOptions);
        const parsedInput = validateInput(connectProjectServerOperation, {
          url: options.url,
          // NOT `options.project` — the `servers` group declares `--project` too
          // and therefore consumes it, so the subcommand's own copy is always
          // undefined and this command quietly connected to the default project
          // instead of the one that was named.
          project: resolved.project,
          serverId: options.server,
          name: options.name,
          reauthorize: options.reauthorize,
        });
        const projectScope =
          resolved.project === undefined
            ? await chooseProject(platformOptions, globalOptions)
            : resolved.projectScope;
        const input = { ...parsedInput, project: projectScope.selector };

        // The same client and deployment answer who the link belongs to.
        const { created, context } = await runPlatformCommand(
          platformOptions,
          globalOptions.timeout,
          async ({ client, signal, webOrigin }) => ({
            created: await connectProjectServerOperation.execute(input, {
              client,
              signal,
            }),
            context: { client, webOrigin },
          }),
          { cloudScope: projectScope },
        );
        const recovery = recoveryCommands(
          created.connectionRequestId,
          platformOptions,
        );

        // For when the CLI stops watching before it knows whether a person is
        // needed. A fresh request is usually still `discovering`, so the wording
        // must not say one is, yet the link is the only way to finish it if one
        // turns out to be.
        const writeTentativeHandoff = async (
          handoffUrl: string,
          signal?: AbortSignal,
        ) => {
          process.stderr.write(
            `If the server needs sign-in, open:\n  ${handoffUrl}\n`,
          );
          process.stderr.write(
            describeHandoffAudience(
              await resolveHandoffAudience(context, signal),
            ),
          );
        };

        const writeSettled = async (connection: ServerConnection) => {
          const confirmed = await withServerDetails(
            connection,
            platformOptions,
            globalOptions.timeout,
          );
          writeResult(withoutSpentHandoff(confirmed), globalOptions.format);
          reportSettledConnection(confirmed, recovery.status);
        };

        if (options.wait === false) {
          if (!isTerminalConnectionStatus(created.status)) {
            process.stderr.write(
              `Not waiting on request ${created.connectionRequestId}.\n`,
            );
            if (created.handoffUrl) {
              await writeTentativeHandoff(created.handoffUrl);
            }
            process.stderr.write(
              `Follow it with:\n  ${recovery.status}\n` +
                `Or stop it with:\n  ${recovery.cancel}\n` +
                recovery.credentialNote,
            );
          }
          await writeSettled(created);
          return;
        }

        // The backend mints the link on every create, before discovery knows
        // whether anyone has to act. Showing it only once the request waits on a
        // person keeps a server that connects unattended from sending the user
        // off to sign in.
        let handoffShown = false;
        const showHandoffIfNeeded = async (
          status: string,
          signal?: AbortSignal,
        ) => {
          if (
            handoffShown ||
            !created.handoffUrl ||
            !NEEDS_PERSON_STATUSES.has(status)
          ) {
            return;
          }
          handoffShown = true;
          // Printed even when we open it: a browser that fails to launch, or
          // launches on the wrong machine over SSH, otherwise leaves the user
          // with a request they cannot finish and no link to finish it with.
          process.stderr.write(
            `Open this link to finish connecting:\n  ${created.handoffUrl}\n`,
          );
          process.stderr.write(
            describeHandoffAudience(
              await resolveHandoffAudience(context, signal),
            ),
          );
          // Ctrl-C during the account lookup means the user stopped watching;
          // the link above is still theirs to open by hand.
          if (options.browser !== false && !signal?.aborted) {
            await openUrlInBrowser(created.handoffUrl).catch(() => {
              process.stderr.write(
                "Could not open a browser automatically — open the link above.\n",
              );
            });
          }
        };

        if (isTerminalConnectionStatus(created.status)) {
          await writeSettled(created);
          return;
        }
        await showHandoffIfNeeded(created.status);

        // Whenever the CLI stops watching a request that is still running, the
        // user needs the id to follow it and, if no status has shown the link
        // yet, the link that may be the only way to finish it. After Ctrl-C the
        // account lookup is skipped, so these lines print right away.
        const interrupt = new AbortController();
        const writeStillRunning = async (headline: string) => {
          if (!handoffShown && created.handoffUrl) {
            await writeTentativeHandoff(created.handoffUrl, interrupt.signal);
          }
          process.stderr.write(
            headline +
              (handoffShown ? "Open the link above to finish it, or:\n" : "") +
              `  ${recovery.status}\n` +
              `  ${recovery.cancel}\n` +
              recovery.credentialNote,
          );
        };

        let settled: Awaited<ReturnType<typeof pollConnection>>;
        try {
          settled = await pollConnection(
            platformOptions,
            globalOptions.timeout,
            created.connectionRequestId,
            created.expiresAt,
            showHandoffIfNeeded,
            interrupt,
          );
        } catch (error) {
          // A failed status check says nothing about the request itself, which
          // keeps running in the cloud. The error still decides the exit code.
          await writeStillRunning(
            `Could not check request ${created.connectionRequestId}. Its current state is unknown.\n`,
          );
          throw error;
        }
        // An interrupt during the first request leaves no fresher status than the
        // one the create call returned, so report that rather than nothing.
        const latest = settled.result ?? created;
        if (settled.gaveUp) {
          writeResult(withoutSpentHandoff(latest), globalOptions.format);
          // Giving up while still `discovering` never reached a status that
          // shows the link, and poll results do not carry it. A script must be
          // able to tell "it finished" from "I stopped watching"; returning the
          // last poll silently made those identical.
          await writeStillRunning(
            `Stopped waiting; the request is still ${latest.status} and continues in the cloud.\n`,
          );
          setProcessExitCode(1);
          return;
        }
        await writeSettled(latest);
      },
    );

  servers
    .command("connect-status")
    .description(
      "Check a connection request started by `cloud projects servers connect`",
    )
    .requiredOption("--request <id>", "Connection request id (scr_…)")
    .action(async (options: PlatformOptions & { request: string }, command) => {
      const globalOptions = getGlobalOptions(command);
      const input = validateInput(getProjectServerConnectionStatusOperation, {
        connectionRequestId: options.request,
      });
      const payload = await runPlatformCommand(
        platformOptionsOf<PlatformOptions>(command),
        globalOptions.timeout,
        ({ client, signal }) =>
          getProjectServerConnectionStatusOperation.execute(input, {
            client,
            signal,
          }),
        { cloudScope: { kind: "account" }, quiet: globalOptions.quiet },
      );
      writeResult(payload, globalOptions.format);
    });

  servers
    .command("connect-cancel")
    .description(
      "Cancel a pending connection request started by `cloud projects servers connect`",
    )
    .requiredOption("--request <id>", "Connection request id (scr_…)")
    .action(async (options: PlatformOptions & { request: string }, command) => {
      const globalOptions = getGlobalOptions(command);
      const input = validateInput(cancelProjectServerConnectionOperation, {
        connectionRequestId: options.request,
      });
      const payload = await runPlatformCommand(
        platformOptionsOf<PlatformOptions>(command),
        globalOptions.timeout,
        ({ client, signal }) =>
          cancelProjectServerConnectionOperation.execute(input, {
            client,
            signal,
          }),
        { cloudScope: { kind: "account" }, quiet: globalOptions.quiet },
      );
      writeResult(payload, globalOptions.format);
    });
}

const TERMINAL_CONNECTION_STATUSES = new Set([
  "ready",
  "failed",
  "expired",
  "cancelled",
]);

function isTerminalConnectionStatus(status: string): boolean {
  return TERMINAL_CONNECTION_STATUSES.has(status);
}

/** The statuses where the request cannot move until a person opens the link. */
const NEEDS_PERSON_STATUSES = new Set([
  "awaiting_project",
  "awaiting_authorization",
]);

type ServerConnection = Awaited<
  ReturnType<typeof connectProjectServerOperation.execute>
>;

/**
 * A settled request's link can no longer be used, and it is a bearer
 * capability, so it stays out of output an agent may copy elsewhere.
 */
function withoutSpentHandoff(connection: ServerConnection): ServerConnection {
  if (!isTerminalConnectionStatus(connection.status)) return connection;
  const { handoffUrl: _spent, ...rest } = connection;
  return rest;
}

/**
 * A `ready` response may leave the server out, and then nothing in it says
 * whether the server is enabled. Ask the status endpoint once.
 */
async function withServerDetails(
  connection: ServerConnection,
  options: SharedPlatformOptions,
  timeoutMs: number,
): Promise<ServerConnection> {
  if (
    connection.status !== "ready" ||
    connection.server?.enabled !== undefined
  ) {
    return connection;
  }
  try {
    return await runPlatformCommand(
      options,
      timeoutMs,
      ({ client, signal }) =>
        getProjectServerConnectionStatusOperation.execute(
          { connectionRequestId: connection.connectionRequestId },
          { client, signal },
        ),
      { announce: false },
    );
  } catch (error) {
    // The connection itself settled, so its result is still printed; the
    // caller reports the server as unconfirmed and exits non-zero.
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Could not read the saved server: ${reason}\n`);
    return connection;
  }
}

/**
 * The project for a `connect` that named none. The choice is made here, not in
 * the browser: a person picks from a list, and a script or agent gets
 * `PROJECT_REQUIRED` with the projects to ask about.
 */
async function chooseProject(
  options: SharedPlatformOptions,
  globalOptions: { timeout: number; format: OutputFormat },
): Promise<ProjectCloudScope> {
  const { items } = await runPlatformCommand(
    options,
    globalOptions.timeout,
    ({ client, signal }) =>
      listProjectsOperation.execute({}, { client, signal }),
    { announce: false },
  );
  if (!canPromptForProject(globalOptions.format)) {
    throw projectRequiredError(items);
  }
  const project = await promptForProject(items);
  return {
    kind: "project",
    selector: project.id,
    source: "prompt",
    promptedName: project.name,
  };
}

/**
 * Exit non-zero for every settled outcome that did not leave a usable server,
 * so a script cannot read a failed or disabled connection as success.
 */
function reportSettledConnection(
  connection: ServerConnection,
  statusCommand: string,
): void {
  if (connection.status === "ready") {
    if (connection.server?.enabled === undefined) {
      process.stderr.write(
        "Connected, but could not confirm the saved server is enabled. Check it with:\n" +
          `  ${statusCommand}\n`,
      );
      setProcessExitCode(1);
    } else if (!connection.server.enabled) {
      // Connect adopted a saved server someone disabled on purpose. Turning it
      // back on is their decision, not a side effect of connecting.
      process.stderr.write(
        `Connected, but the saved server ${connection.server.id} is disabled, so nothing will use it. ` +
          "It stays disabled until you enable it yourself.\n",
      );
      setProcessExitCode(1);
    }
    return;
  }
  if (!isTerminalConnectionStatus(connection.status)) return;
  const reason = connection.error
    ? `: ${connection.error.code}: ${connection.error.message}`
    : "";
  process.stderr.write(
    `Connection request ${connection.connectionRequestId} ${connection.status}${reason}\n`,
  );
  setProcessExitCode(1);
}

/** Validate an input object against an operation's schema. */
function validateInput<TInput>(
  op: PlatformOperation<TInput, unknown>,
  raw: unknown,
): TInput {
  const parsed = op.inputSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw usageError(`Invalid input: ${detail}`);
  }
  return parsed.data;
}

/** How long to keep watching when the server did not say when it expires. */
const FALLBACK_POLL_WINDOW_MS = 60 * 60 * 1000;

/**
 * Poll until the request settles.
 *
 * Backs off from 2s to 10s: the first few seconds are when discovery finishes
 * for an unauthenticated server, and after that the flow is waiting on a human
 * at a browser, where a tighter interval buys nothing.
 *
 * THE DEADLINE COMES FROM THE SERVER. The request's own `expiresAt` is the
 * authority on how long it can still be finished; a duplicated 60-minute
 * constant here would silently disagree the moment that TTL changed, and would
 * disagree in the wrong direction — watching a request that already expired, or
 * abandoning one that had not. The constant above is only for a response that
 * omitted the field.
 *
 * CTRL-C STOPS THE POLLING, NOT THE REQUEST. The request lives in the cloud, so
 * a user who gives up on watching can still open the link and finish. Saying so
 * matters: the default reading of Ctrl-C is "I cancelled it", and acting on that
 * belief means abandoning a request that was about to succeed.
 *
 * Returns `gaveUp` so the caller can tell "it finished" from "I stopped
 * watching" — a distinction a script cannot recover from the status alone.
 */
async function pollConnection(
  options: PlatformOptions,
  timeoutMs: number,
  connectionRequestId: string,
  expiresAt: string | null | undefined,
  onStatus: (status: string, signal: AbortSignal) => Promise<void>,
  /** Aborted by Ctrl-C. Waking the sleep is no help when the interrupt lands
   * while a status request is in flight: the flag is not read again until that
   * request resolves, so the terminal stays hung for up to the request timeout
   * after the user asked for it back. */
  interruptController: AbortController,
): Promise<{
  /**
   * Undefined only when Ctrl-C landed during the very first status request, so
   * no poll ever returned. The caller has the create response and prints that
   * instead — there is nothing newer to report, and inventing a status would be
   * worse than saying what we last knew.
   */
  result:
    | Awaited<
        ReturnType<typeof getProjectServerConnectionStatusOperation.execute>
      >
    | undefined;
  gaveUp: boolean;
}> {
  let delayMs = 2_000;

  const expiryMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const deadline = Number.isFinite(expiryMs)
    ? expiryMs
    : Date.now() + FALLBACK_POLL_WINDOW_MS;

  let interrupted = false;
  /** Wakes the backoff sleep so Ctrl-C is felt now rather than in up to ten
   * seconds. Without it the handler sets a flag that nothing reads until the
   * timer fires, and the terminal looks hung at exactly the moment the user
   * asked for it back. */
  let wakeSleep: (() => void) | undefined;
  /** The last status we actually received, so an interrupt mid-request can
   * still report something true rather than failing the command. */
  let lastResult:
    | Awaited<
        ReturnType<typeof getProjectServerConnectionStatusOperation.execute>
      >
    | undefined;
  const onInterrupt = () => {
    interrupted = true;
    recordCommandOutcome("interrupted");
    process.stderr.write(
      "\nStopped watching. The request continues in the cloud.\n",
    );
    wakeSleep?.();
    interruptController.abort(new Error("Interrupted by the user."));
  };
  // Registered only for the duration of the wait, and `once`, so a second
  // Ctrl-C still terminates the process the way a user expects.
  process.once("SIGINT", onInterrupt);

  try {
    for (;;) {
      // Already merged by the caller — this helper receives resolved options
      // rather than a Commander command.
      let current: Awaited<
        ReturnType<typeof getProjectServerConnectionStatusOperation.execute>
      >;
      try {
        current = await runPlatformCommand(
          options,
          timeoutMs,
          ({ client, signal }) =>
            getProjectServerConnectionStatusOperation.execute(
              { connectionRequestId },
              { client, signal },
            ),
          { externalSignal: interruptController.signal, announce: false },
        );
      } catch (error) {
        // OUR abort, not a failure: the user asked to stop and we cancelled the
        // request to make that immediate. Any other error is still the caller's
        // to see.
        if (!interrupted) throw error;
        return { result: lastResult, gaveUp: true };
      }
      lastResult = current;
      await onStatus(current.status, interruptController.signal);

      if (isTerminalConnectionStatus(current.status)) {
        return { result: current, gaveUp: false };
      }
      if (interrupted) return { result: current, gaveUp: true };
      // Checked BEFORE the sleep. Checking after it meant spending a round trip
      // to discover the deadline had passed while we were asleep.
      if (Date.now() + delayMs > deadline) {
        return { result: current, gaveUp: true };
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delayMs);
        wakeSleep = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      wakeSleep = undefined;
      if (interrupted) {
        return { result: current, gaveUp: true };
      }
      delayMs = Math.min(delayMs * 1.5, 10_000);
    }
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}
