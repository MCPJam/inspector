/**
 * Opens an eval iteration's browser on its environment's page before the first
 * turn (EFTW-128).
 *
 * An iteration reads the page's WebMCP tools once, while it builds its tools,
 * and that read never starts a browser. Nothing in an eval had started one by
 * then, so the read always came back empty and the agent was left with the
 * generic browser verbs. Opening the page here, on the session the browser
 * tools then drive, gives that read a page to answer about.
 *
 * Settling is the daemon's: `navigate` returns once the page has committed and
 * gone quiet. A page can still register tools after that (a framework booting,
 * a script loaded late), so the tool set is read again until two reads a poll
 * apart agree, up to a cap. Not agreeing by the cap is not a failure: the run
 * starts with whatever the page offered, exactly as a person would see it.
 */
import { randomUUID } from "node:crypto";
import { HarnessInfraSetupError } from "../../utils/harness/harness-provider-error.js";
import { logger } from "../../utils/logger.js";
import type { EvalEnvironmentPage } from "./environment-page.js";
import {
  pageToolEvidence,
  toolNamesNamedByCase,
} from "./page-tool-evidence.js";
import type { ToolCall } from "../../../shared/eval-matching.js";
import type { ToolSet } from "ai";
import { ensureHostedConversationSession } from "../../utils/built-in-tools/browser.js";
import type { BrowserSessionHandle } from "../browserd/browser-session.js";
import type { BrowserdCommandResponse } from "../browserd/browserd-codec.js";
import type {
  BrowserAction,
  BrowserCommandCorrelation,
  WebMcpToolsRevision,
} from "../browserd/protocol.js";

export const START_PAGE_TOOL_POLL_MS = 250;
export const START_PAGE_TOOL_WAIT_MS = 5_000;

/** The set-up code an iteration row carries when its page could not open. */
export const START_PAGE_FAILED_CODE = "start_page_failed";

export interface OpenedStartPage {
  /** The session the iteration's browser tools must drive. */
  handle: BrowserSessionHandle;
  /** The last tool revision read, absent when the daemon cannot report one. */
  revision?: WebMcpToolsRevision;
  /** Whether two reads agreed before the cap. */
  toolsSettled: boolean;
}

export interface OpenEvalStartPageArgs {
  startUrl: string;
  /** Starts (or finds) this iteration's own browser session. */
  ensure: (signal?: AbortSignal) => Promise<BrowserSessionHandle>;
  correlation?: BrowserCommandCorrelation;
  signal?: AbortSignal;
  pollMs?: number;
  waitMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

function failed(message: string): HarnessInfraSetupError {
  return new HarnessInfraSetupError(message, {
    source: "sandbox_setup",
    code: START_PAGE_FAILED_CODE,
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Why a daemon reply is not a usable result, or null when it is one. */
function refusalOf(response: BrowserdCommandResponse): string | null {
  if (response.status !== "ok")
    return `the browser answered "${response.status}"`;
  if (!response.result.ok)
    return response.result.error ?? "the browser reported an error";
  return null;
}

/**
 * Open `startUrl` in the iteration's browser and wait for its tools to settle.
 * Throws a typed set-up error when the browser cannot start or the page cannot
 * be opened, so the iteration is recorded as `setup_failed` rather than scored.
 */
export async function openEvalStartPage(
  args: OpenEvalStartPageArgs,
): Promise<OpenedStartPage> {
  const sleep = args.sleep ?? defaultSleep;
  const now = args.now ?? Date.now;
  let handle: BrowserSessionHandle;
  try {
    handle = await args.ensure(args.signal);
  } catch (error) {
    if (args.signal?.aborted) throw error;
    throw failed(`The browser for this run did not start: ${errorText(error)}`);
  }
  const send = (action: BrowserAction, timeoutMs?: number) =>
    handle.client.sendCommand(
      {
        commandId: randomUUID(),
        source: "eval",
        ...(args.correlation ? { correlation: args.correlation } : {}),
        action,
      },
      handle.bootId,
      args.signal || timeoutMs !== undefined
        ? {
            ...(args.signal ? { signal: args.signal } : {}),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          }
        : undefined,
    );

  let opened: BrowserdCommandResponse;
  try {
    opened = await send({ kind: "navigate", url: args.startUrl });
  } catch (error) {
    if (args.signal?.aborted) throw error;
    throw failed(`The page ${args.startUrl} did not open: ${errorText(error)}`);
  }
  const refusal = refusalOf(opened);
  if (refusal || opened.status !== "ok") {
    throw failed(`The page ${args.startUrl} did not open: ${refusal}`);
  }

  // A daemon without `webmcp-eager` cannot answer a revision read; the tool
  // read the iteration makes next still works, it just cannot be waited on.
  let revision = opened.result.webmcpTools;
  if (!revision) return { handle, toolsSettled: false };
  const deadline = now() + (args.waitMs ?? START_PAGE_TOOL_WAIT_MS);
  const pollMs = args.pollMs ?? START_PAGE_TOOL_POLL_MS;
  while (now() < deadline) {
    await sleep(Math.min(pollMs, deadline - now()), args.signal);
    // The cap covers each read too, not only the sleeps between them: a read
    // that stalls is cut off at the cap, not at the client's own deadline.
    const left = deadline - now();
    if (left <= 0) break;
    // A failed read is not a failed page: the page opened, and the tool read
    // that follows reports what is there. A cancelled run still stops here.
    let read: BrowserdCommandResponse;
    try {
      read = await send({ kind: "observe", mode: "webmcp_revision" }, left);
    } catch (error) {
      if (args.signal?.aborted) throw error;
      return { handle, revision, toolsSettled: false };
    }
    const next =
      read.status === "ok" && read.result.ok
        ? read.result.webmcpTools
        : undefined;
    if (!next) return { handle, revision, toolsSettled: false };
    if (next.revision === revision.revision && next.hash === revision.hash) {
      return { handle, revision: next, toolsSettled: true };
    }
    revision = next;
  }
  return { handle, revision, toolsSettled: false };
}

/**
 * Open the environment's page for one hosted iteration, or return undefined
 * when the run names no page or the iteration drives no browser of its own.
 *
 * A harness iteration is left alone: it takes its browser through its own
 * runtime, and typed page tools there are separate work.
 */
export async function openIterationStartPage(args: {
  page: EvalEnvironmentPage | undefined;
  harness: boolean;
  browserAdvertised: boolean;
  box?: { sandboxRowId: string; sandboxId: string; runtimeKind: string };
  bearer: string;
  projectId?: string;
  iterationId?: string;
  browserProfileId?: string;
  signal?: AbortSignal;
}): Promise<BrowserSessionHandle | undefined> {
  if (!args.page || args.harness) return undefined;
  if (
    !args.browserAdvertised ||
    args.box?.runtimeKind !== "desktop-browser" ||
    !args.projectId ||
    !args.iterationId
  ) {
    throw failed(
      `This run's environment names the page ${args.page.startUrl}, but the run got no browser to open it in. Check that Hosted Browser is on for this organization, then run it again.`,
    );
  }
  const { box, projectId, iterationId } = args;
  const opened = await openEvalStartPage({
    startUrl: args.page.startUrl,
    // The arguments the iteration's browser tools would ensure with, so the
    // handle handed to them is the session they would have started.
    ensure: (signal) =>
      ensureHostedConversationSession({
        bearer: args.bearer,
        projectId,
        contextMode: "ephemeral",
        logicalSessionId: iterationId,
        ownerKind: "eval_iteration",
        target: {
          kind: "sandbox",
          sandboxRowId: box.sandboxRowId,
          sandboxId: box.sandboxId,
          record: true,
        },
        ...(args.browserProfileId
          ? { browserProfileId: args.browserProfileId }
          : {}),
        ...(signal ? { signal } : {}),
      }),
    correlation: { iterationId },
    ...(args.signal ? { signal: args.signal } : {}),
  });
  logger.info("[evals] opened the environment's page before the first turn", {
    iterationId,
    toolsSettled: opened.toolsSettled,
    toolCount: opened.revision?.count,
    webmcpSupported: opened.revision?.supported,
  });
  return opened.handle;
}

type IterationPageOpenArgs = Omit<
  Parameters<typeof openIterationStartPage>[0],
  "page" | "projectId" | "iterationId"
> & {
  /** The iteration's billing target; only its project is read. */
  target: unknown;
  iterationId?: string | null;
};

function projectIdOf(target: unknown): string | undefined {
  const projectId =
    target && typeof target === "object" && "projectId" in target
      ? target.projectId
      : undefined;
  return typeof projectId === "string" ? projectId : undefined;
}

/**
 * Everything one hosted iteration does about its environment's page, behind
 * one object so the runner only wires it in: open the page, hand its session
 * to the browser tools (keeping their minted names), and give grading the
 * page tools under the site's own names. With no page every part is a no-op,
 * so a run without one grades exactly as before.
 */
/**
 * `browser_act` verbs that change the page. Looking and moving around (scroll,
 * hover) stay allowed, and so does dismissing a dialog, which only cancels.
 */
const INTERACTION_VERBS: ReadonlySet<string> = new Set([
  "click",
  "type",
  "press",
  "drag",
  "select",
  "fill_form",
  "accept_dialog",
]);

/**
 * Refuse clicking and typing on a page whose environment leaves interaction
 * off, so the agent cannot press by hand a button a page tool would press.
 * The run's browser rule cannot say this: it decides by tool and origin, and
 * `browser_act` carries both clicking and scrolling.
 */
function withoutInteraction(tools: ToolSet): ToolSet {
  const act = tools.browser_act;
  if (!act?.execute) return tools;
  const execute = act.execute;
  return {
    ...tools,
    browser_act: {
      ...act,
      execute: (input, options) => {
        const verb = (input as { verb?: unknown } | undefined)?.verb;
        return typeof verb === "string" && INTERACTION_VERBS.has(verb)
          ? {
              error:
                `interaction_not_allowed: clicking and typing are off on this page, so "${verb}" was not run. ` +
                "Use the page's own tools instead.",
            }
          : execute(input, options);
      },
    },
  };
}

export function iterationPage(page: EvalEnvironmentPage | undefined) {
  const pageToolNames = new Map<string, string>();
  let session: BrowserSessionHandle | undefined;
  return {
    async open(args: IterationPageOpenArgs): Promise<void> {
      const { target, iterationId, ...rest } = args;
      session = await openIterationStartPage({
        ...rest,
        page,
        projectId: projectIdOf(target),
        ...(iterationId ? { iterationId: String(iterationId) } : {}),
      });
    },
    /** The iteration's tools, with clicking and typing off unless allowed. */
    guardInteraction(tools: ToolSet | undefined): ToolSet | undefined {
      if (!session || !tools || page?.allowInteraction === true) return tools;
      return withoutInteraction(tools);
    },
    /** Fields for `resolveHostTools`' context; empty until a page is open. */
    toolContext() {
      if (!session) return {};
      return {
        browserSessionHandle: session,
        onBrowserPageTools: (info: {
          minted: ReadonlyArray<{ name: string; rawName: string }>;
        }) => {
          for (const tool of info.minted) {
            pageToolNames.set(tool.name, tool.rawName);
          }
        },
      };
    },
    /** Grading's view of every turn's calls; `test` is the authored case. */
    evidence(calls: ToolCall[][], test: unknown): ToolCall[][] {
      // No open page (a harness iteration) grades exactly as before.
      if (!page || !session) return calls;
      return pageToolEvidence(calls, {
        pageToolNames,
        namedByChecks: toolNamesNamedByCase(test),
      });
    },
  };
}
