/**
 * The adapter contract for a vendor's website, and the failures a run on it
 * can end in.
 *
 * A page module knows one site: where its controls are, how it says it is
 * signed in, how its connectors and chats work, and where it keeps a saved
 * conversation. The order of a turn (`drive-turn.ts`) is the same for every
 * site and lives outside the modules.
 *
 * Failures are typed so the run can say what happened and who can fix it.
 * Every one is a failure of the run, never of the project's server: nothing
 * about the server was measured when the page could not be driven.
 */
import type { ModelReasoningEffort } from "@mcpjam/sdk/host-config/internal";
import type { WebConnectorAuth } from "@/shared/web-clients";
import type { A11yNode } from "./a11y-tree.js";
import type {
  PendingStep,
  SignInReason,
} from "../../../services/web-clients/recovery/backend.js";
import { logger } from "../../logger.js";
import { ACCOUNT_CHROME_SETTLE_MS, hideAccountChrome } from "./account-chrome.js";
import type { PageDriver, WaitOptions } from "./page-driver.js";

export type RealUiStep =
  | "identity"
  | "sign_in_check"
  | "connector"
  | "new_chat"
  | "enable_connector"
  | "send"
  | "reply"
  | "read_conversation";

/** Steps from which the prompt may already be in the vendor's chat. */
export const SENT_STEPS: ReadonlySet<string> = new Set<RealUiStep>(["send", "reply", "read_conversation"]);

/**
 * Why a person has to act before the run can continue: the reasons recovery
 * records. A `human_check` ("Verify you are human" or similar) is never
 * answered by MCPJam, and `wrong_account` is signed in, but not as the
 * account the project saved.
 */
export type NeedsSignInReason = SignInReason;

// The step a run was on, kept for each step so a stopped run can be resumed
// from it once a person has finished signing in. Recovery stores it as given;
// a page turn's `stepId` is a `RealUiStep`.
export type { PendingStep };

export type RealUiFailure =
  | {
      kind: "needs_sign_in";
      reason: NeedsSignInReason;
      step: RealUiStep;
      message: string;
    }
  | {
      kind:
        | "plan_limit"
        /** An expected control is missing: the site changed under the module. */
        | "page_changed"
        /**
         * The run's connector can't be used as it is: another address, another
         * connector under its name, or an approval MCPJam can't tie to it.
         */
        | "connector_failed"
        /** The prompt may have been sent; it is never sent a second time. */
        | "send_ambiguous"
        | "reply_timeout"
        /** The browser could not do what the module asked. */
        | "driver"
        /** Another turn is running on this connector. */
        | "turn_running"
        /**
         * The front desk gave the turn no lease on its connectors: another
         * run is using them or holds them after an unconfirmed send, or this
         * attempt can't start. The message says what to do next.
         */
        | "grant_refused"
        /** The backend no longer knows the run's connector. */
        | "connector_not_found"
        /** `web-clients-enabled` is off for whoever sent the turn. */
        | "not_enabled"
        /** This machine has no Chromium for the turn yet: installing, failed or missing. */
        | "browser_not_installed";
      step: RealUiStep;
      message: string;
    };

export class RealUiError extends Error {
  constructor(
    readonly failure: RealUiFailure,
    /** Set by the turn: the step the run stopped on. */
    readonly pendingStep?: PendingStep,
  ) {
    super(failure.message);
    this.name = "RealUiError";
  }
}

export function needsSignIn(
  reason: NeedsSignInReason,
  step: RealUiStep,
  message: string,
): RealUiError {
  return new RealUiError({ kind: "needs_sign_in", reason, step, message });
}

export function pageChanged(step: RealUiStep, message: string): RealUiError {
  return new RealUiError({ kind: "page_changed", step, message });
}

export type WebAccountIdentity = { email?: string; workspace?: string };

/** One tool call as the vendor's own saved conversation records it. */
export type ConversationToolCall = {
  toolName: string;
  /** The id the vendor also sends as `_meta["claudecode/toolUseId"]`. */
  toolUseId?: string;
  /** ISO time the vendor recorded for the call, when it records one. */
  at?: string;
  /**
   * The vendor's own tool (claude.ai's `ToolSearch`) or another connector's:
   * never one of MCPJam's, so it is shown and never graded.
   */
  clientTool?: true;
};

export type SavedConversation = {
  conversationId: string;
  url: string;
  userPrompt?: string;
  /** The last assistant reply, as the vendor saved it. */
  replyText: string;
  /** The last user message's calls: in a continued chat, only this turn's. */
  toolCalls: ConversationToolCall[];
};

export type StepContext = { signal?: AbortSignal; timeoutMs: number };

export type TurnConversation = Omit<SavedConversation, "url">;

export interface TurnModule<Driver, Conversation extends TurnConversation> {
  checkIdentity?(driver: Driver, ctx: StepContext): Promise<void>;
  resume(driver: Driver, ref: string): Promise<void>;
  currentRef(driver: Driver): Promise<string>;
  waitFor(driver: Driver, condition: () => Promise<boolean>, options: WaitOptions): Promise<void>;
  /** Signed in with a usable chat, and whose account it is. */
  signedIn(driver: Driver, ctx: StepContext): Promise<WebAccountIdentity>;
  /** A sign-in step, human check or plan wall on the page now, if any. */
  blocker(driver: Driver): Promise<RealUiFailure | undefined>;
  /**
   * The connector named `name` exists, points at `url` and is connected.
   * A broken one is removed and added again, never reconnected. Room for it
   * is never made by removing one named in `keep`, the turn's own.
   */
  ensureConnector(
    driver: Driver,
    connector: RealUiConnector,
    ctx: StepContext,
    keep?: readonly string[],
  ): Promise<void>;
  openNewChat(driver: Driver, ctx: StepContext): Promise<void>;
  /**
   * Opens a chat an earlier turn of this Inspector sent to, ready for the
   * next message, and resolves false when the site no longer has it. Never
   * opens or lists any other chat. Absent where a chat can't be continued.
   */
  openConversation?(driver: Driver, conversationRef: string, ctx: StepContext): Promise<boolean>;
  /**
   * The vendor's name for a model MCPJam names by id ("claude-opus-5-5" is
   * claude.ai's "Opus 5.5"), or undefined for a model the site doesn't offer
   * by that name. Absent where the module can't pick a chat's model.
   */
  modelNameFor?(modelId: string): string | undefined;
  /**
   * Why the run's model can't be set here at all: an id in this site's own
   * namespace that its catalog doesn't name. The turn stops before anything
   * is sent rather than run on whatever model the new chat opened with.
   */
  unknownModelReason?(modelId: string): string | undefined;
  /** The model the open chat is set to, as the site names it. */
  currentModel?(driver: Driver): Promise<string | undefined>;
  /**
   * Sets the open chat to `name` and resolves once the site shows it; stops
   * the turn when the site doesn't offer it or won't switch to it.
   */
  selectModel?(driver: Driver, name: string, ctx: StepContext): Promise<void>;
  /** The vendor's name for an effort level ("xhigh" is claude.ai's "Extra"). */
  effortNameFor?(effort: ModelReasoningEffort): string | undefined;
  /** The effort the open chat is set to, as the site names it. */
  currentEffort?(driver: Driver): Promise<string | undefined>;
  /** Sets the open chat's effort to `name`, like {@link selectModel}. */
  selectEffort?(driver: Driver, name: string, ctx: StepContext): Promise<void>;
  enableConnector(driver: Driver, name: string, ctx: StepContext): Promise<void>;
  /**
   * Sends `prompt` once; resolves with the chat it landed in, when known,
   * and how many replies the chat showed before it (`replySignals`).
   */
  send(
    driver: Driver,
    prompt: string,
    ctx: StepContext,
  ): Promise<{ conversationRef?: string; repliesBefore?: number }>;
  /**
   * After a restart: the chat that already holds this prompt, if any. Only a
   * chat the site created at or after `since`, when the send began, counts:
   * an earlier one with the same prompt is another turn's.
   */
  findSent(
    driver: Driver,
    prompt: string,
    ctx: StepContext,
    since: string,
  ): Promise<{ conversationRef: string } | undefined>;
  /** Answers the app's own tool approval prompt for one of the run's connectors; true when it did. */
  answerApproval(driver: Driver, connectorNames: readonly string[]): Promise<boolean>;
  /**
   * Each positive sign the reply has finished; done only when all hold. In
   * a continued chat, `since.repliesBefore` (from `send`) keeps an earlier
   * turn's finished reply from reading as this one's.
   */
  replySignals(
    driver: Driver,
    since?: { repliesBefore: number },
  ): Promise<{ finished: boolean; signals: string[] }>;
  readConversation(
    driver: Driver,
    conversationRef: string,
    ctx: StepContext,
  ): Promise<Conversation>;
}

export interface RealUiPageModule extends Omit<
  TurnModule<PageDriver, SavedConversation>,
  "resume" | "currentRef" | "waitFor" | "send" | "findSent"
> {
  readonly id: string;
  /** Pinned by date in `WEB_CLIENT_PAGE_MODULE_VERSIONS` for the vendors. */
  readonly version: string;
  /** The only sites the signed-in browser may open for this module. */
  readonly sites: readonly string[];
  send(
    driver: PageDriver,
    prompt: string,
    ctx: StepContext,
  ): Promise<{ conversationUrl?: string; repliesBefore?: number }>;
  /**
   * After a restart: the chat that already holds this prompt, if any. Only a
   * chat the site created at or after `since`, when the send began, counts:
   * an earlier one with the same prompt is another turn's.
   */
  findSent(
    driver: PageDriver,
    prompt: string,
    ctx: StepContext,
    since: string,
  ): Promise<{ conversationUrl: string } | undefined>;
  /**
   * Whether the page now may be captured as evidence: the site's new-chat or
   * chat page (only the chat page for a video frame), with nothing of the
   * account's sign-in or setup on it, and the account's own chrome (its chat
   * list, name and avatar) hidden. Hides that chrome first when it isn't yet.
   */
  captureSafe(driver: PageDriver, picture?: CapturedPicture): Promise<boolean>;
  /**
   * The MCP Apps the vendor drew on the page, oldest first, read from its
   * accessibility tree. Absent where eval steps can't run on this vendor's
   * page yet.
   */
  appFrames?(tree: readonly A11yNode[]): VendorApp[];
}

/**
 * A connector the turn adds to the vendor's app. `auth` says how the vendor
 * proves it may use it: `capability` means the URL itself is the credential,
 * so the vendor must not look for OAuth there. `forwardingOrigin` is the
 * run's own public origin, taken from its settings and not from `url`: a
 * connector is MCPJam's only at a forwarding endpoint there.
 */
export type RealUiConnector = { name: string; url: string; auth?: WebConnectorAuth; forwardingOrigin?: string };

/** One App on the vendor's page: its frame's tree, and the tool that drew it. */
export type VendorApp = { toolName?: string; root: A11yNode };

/** A video frame, checked after the browser drew it. */
export type CapturedPicture = {
  /** When the browser drew it, ms since epoch. */
  takenAt: number;
};

/** The pages a module may capture, and the checks a capture must pass. */
export type CapturablePages = {
  origin: string;
  newChatPaths: readonly string[];
  chatPath: RegExp;
  blocker: (driver: PageDriver) => Promise<RealUiFailure | undefined>;
  /**
   * The account's own elements, hidden before any capture
   * (`account-chrome.ts`): the sidebar with its chat list first, which must
   * be on the page, then any account control outside it. Empty for a site
   * with no account data on its chat page.
   */
  accountChrome: readonly string[];
  /**
   * The account's own elements as this site's markup needs them read, in
   * place of `ACCOUNT_ELEMENTS`: chatgpt.com keeps closed dialogs in the
   * page, so it names only the ones shown.
   */
  accountElements?: readonly string[];
};

/** Anything on a page that belongs to the account rather than the chat. */
export const ACCOUNT_ELEMENTS = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  'input[type="password"]',
  'input[autocomplete="one-time-code"]',
] as const;

/**
 * True only on the site's new-chat or chat page with no human check,
 * sign-in, code, consent or dialog (a connector's setup, an approval) on it,
 * never on `/plugins/*`, and with the account's chrome hidden: for a
 * `picture` already taken, hidden since before it was drawn, and on the chat
 * page since before it was drawn. A page that can't be read, or whose chrome
 * can't be confirmed hidden, is not captured.
 */
export async function captureSafeOn(
  driver: PageDriver,
  pages: CapturablePages,
  picture?: CapturedPicture,
): Promise<boolean> {
  try {
    const url = new URL(await driver.url());
    if (url.origin !== new URL(pages.origin).origin) return false;
    if (/^\/plugins(\/|$)/.test(url.pathname)) return false;
    if (!pages.newChatPaths.includes(url.pathname) && !pages.chatPath.test(url.pathname)) return false;
    if (picture && !frameOnChat(driver, url.pathname, pages.chatPath, picture)) return false;
    if (await pages.blocker(driver)) return false;
    for (const selector of pages.accountElements ?? ACCOUNT_ELEMENTS) {
      if ((await driver.readText(selector)) !== undefined) return false;
    }
    return await accountChromeHidden(driver, pages.accountChrome, picture);
  } catch (error) {
    // Not knowing what the page shows is a reason not to capture it.
    logger.debug("[web-clients] a page could not be checked before capture", {
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * Where each recording page was first seen on its chat, and when. The
 * new-chat page greets the account by name outside the chrome a module
 * hides, so a video keeps only frames drawn on the chat page. A frame drawn
 * just before the chat opened can be checked after it has, so a frame must
 * also be drawn a moment after the chat page was first seen.
 */
const chatSeen = new WeakMap<PageDriver, { path: string; since: number }>();

function frameOnChat(driver: PageDriver, path: string, chatPath: RegExp, picture: CapturedPicture): boolean {
  if (!chatPath.test(path)) {
    chatSeen.delete(driver);
    return false;
  }
  let seen = chatSeen.get(driver);
  if (seen?.path !== path) {
    seen = { path, since: Date.now() };
    chatSeen.set(driver, seen);
  }
  return picture.takenAt >= seen.since + ACCOUNT_CHROME_SETTLE_MS;
}

/**
 * Every browser hides the chrome before a capture. The hosted browser signs
 * in the project's own web accounts too, so it gets no exception: it can't
 * add the stylesheet yet, and its pages aren't captured until it can.
 */
async function accountChromeHidden(
  driver: PageDriver,
  selectors: readonly string[],
  picture: CapturedPicture | undefined,
): Promise<boolean> {
  const check = await hideAccountChrome(driver, selectors);
  if (!check.hidden) {
    logger.debug("[web-clients] the account's chrome isn't hidden, so the page isn't captured", { why: check.why });
    return false;
  }
  return !picture || picture.takenAt >= check.since + ACCOUNT_CHROME_SETTLE_MS;
}

const HUMAN_CHECK_TEXT =
  /verify you are human|security verification|checking your browser|just a moment|are you a robot/i;

/**
 * The site's own notices: dialogs and alerts it raises over the page. A
 * plan wall is read here and never from the chat, where a tool's result or
 * a reply can quote any text.
 */
const SITE_NOTICES = ['[role="alertdialog"]', '[role="dialog"]', '[role="alert"]'] as const;

/** How many notices of one role are read: a page shows a few, not dozens. */
const NOTICES_READ_PER_ROLE = 8;

/**
 * Whether one of the site's own notices says `pattern`. Every notice of a
 * role is read, not only the first: a live region the site keeps on the page,
 * or an unrelated alert, can come before the wall.
 */
export async function siteNoticeSays(driver: PageDriver, pattern: RegExp): Promise<boolean> {
  for (const selector of SITE_NOTICES) {
    for (let index = 0; index < NOTICES_READ_PER_ROLE; index++) {
      const notice = await driver.readText(`${selector} >> nth=${index}`);
      if (notice === undefined) break;
      if (pattern.test(notice)) return true;
    }
  }
  return false;
}

/**
 * Where a site's own human checks show. The chat can quote any text, so
 * while the site's chat app is on the page its words are never read as a
 * human check: only the challenge frame counts there.
 */
export type SiteChecks = {
  /** The site's human-check frames. */
  challengeSelectors: readonly string[];
  /** Controls only the site's chat app shows, such as its composer. */
  appSelectors: readonly string[];
};

/**
 * Blockers every site shares: a human check, a password or code field, an
 * authorization consent page. Read from the page, never acted on.
 */
export async function commonBlocker(
  driver: PageDriver,
  options: SiteChecks & { step: RealUiStep },
): Promise<RealUiFailure | undefined> {
  const { step } = options;
  for (const selector of options.challengeSelectors) {
    if ((await driver.readText(selector)) !== undefined) {
      return {
        kind: "needs_sign_in",
        reason: "human_check",
        step,
        message: "The site is asking to verify a person is there.",
      };
    }
  }
  if (await humanCheckPage(driver, options.appSelectors)) {
    return {
      kind: "needs_sign_in",
      reason: "human_check",
      step,
      message: "The site is asking to verify a person is there.",
    };
  }
  if ((await driver.readText('input[autocomplete="one-time-code"]')) !== undefined) {
    return {
      kind: "needs_sign_in",
      reason: "mfa",
      step,
      message: "The site is asking for a verification code.",
    };
  }
  if ((await driver.readText('input[type="password"]')) !== undefined) {
    return {
      kind: "needs_sign_in",
      reason: "password",
      step,
      message: "The site is asking for the account's password.",
    };
  }
  const path = new URL(await driver.url()).pathname;
  if (/\/(oauth|authorize|consent)\b/i.test(path)) {
    return {
      kind: "needs_sign_in",
      reason: "consent",
      step,
      message: "The site is asking someone to approve access.",
    };
  }
  return undefined;
}

/** A whole page of the site's human check, shown in place of its app. */
async function humanCheckPage(driver: PageDriver, appSelectors: readonly string[]): Promise<boolean> {
  for (const selector of appSelectors) {
    if ((await driver.readText(selector)) !== undefined) return false;
  }
  return HUMAN_CHECK_TEXT.test((await driver.readText("body")) ?? "");
}

/**
 * Waits for `selector` to show. A sign-in, human check or code prompt in its
 * way stops the wait at once as `needs_sign_in`: the account needs a person,
 * and the page did not change.
 */
export async function waitVisibleUnlessBlocked(
  driver: PageDriver,
  selector: string,
  ctx: StepContext,
  wait: SiteChecks & { what: string; step: RealUiStep },
): Promise<void> {
  await waitUnlessBlocked(driver, async () => (await driver.readText(selector)) !== undefined, ctx, wait);
}

/** Waits for `done`, stopping as `needs_sign_in` the way `waitVisibleUnlessBlocked` does. */
export async function waitUnlessBlocked(
  driver: PageDriver,
  done: () => Promise<boolean>,
  ctx: StepContext,
  wait: SiteChecks & { what: string; step: RealUiStep },
): Promise<void> {
  await driver.waitFor(
    async () => {
      if (await done()) return true;
      const blocked = await commonBlocker(driver, wait);
      if (blocked) throw new RealUiError(blocked);
      return false;
    },
    { timeoutMs: ctx.timeoutMs, signal: ctx.signal, what: wait.what },
  );
}

/**
 * Stops a module written in Playwright's selectors on a driver whose reads
 * take CSS only, before its first such read: each one there would refuse.
 */
export function requirePlaywrightSelectors(driver: PageDriver, step: RealUiStep, site: string): void {
  if (driver.playwrightSelectors) return;
  throw new RealUiError({
    kind: "driver",
    step,
    message: `MCPJam can't use ${site} in the hosted browser yet. To use it, run npx @mcpjam/inspector@latest on your computer.`,
  });
}

/** Where an app asks to approve a tool: a dialog, or claude.ai's card in the chat. */
const APPROVAL_PROMPT = ':is(dialog, [role="dialog"], [role="alertdialog"], [data-approval-card-root])';

/**
 * Answers the app's approval prompt for one of the run's own connectors: the
 * first of `answers` in a prompt that names one. Always allow is granted to
 * the run's connectors only (decision E3), so an approval prompt anywhere
 * else on the page, for another connector or in a dialog naming none of the
 * run's, stops the turn unanswered rather than grant it on the account.
 */
export async function answerRunApproval(
  driver: PageDriver,
  prompt: { site: string; connectorNames: readonly string[]; answers: readonly string[] },
): Promise<boolean> {
  const button = (answer: string) => `role=button[name="${cssString(answer)}"]`;
  for (const name of prompt.connectorNames) {
    const dialog = `${APPROVAL_PROMPT}:has-text("${cssString(name)}")`;
    for (const answer of prompt.answers) {
      const scoped = `${dialog} >> ${button(answer)}`;
      if ((await driver.readText(scoped)) === undefined) continue;
      await driver.click(scoped);
      return true;
    }
  }
  for (const answer of prompt.answers) {
    if ((await driver.readText(button(answer))) === undefined) continue;
    throw new RealUiError({
      kind: "connector_failed",
      step: "reply",
      message: `${prompt.site} asked to approve a tool MCPJam can't tie to this run's connector, so it was left unanswered. Turn off this account's other connectors in ${prompt.site}, then run again.`,
    });
  }
  return false;
}

/** Escapes text for use inside a CSS attribute selector's quotes. */
export function cssString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
