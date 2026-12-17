/**
 * claude.ai.
 *
 * Selectors and flows were read off claude.ai while building the directory
 * reviewer's live browser and the HARN-129 spike; the site changes without
 * notice, so a missing control is a `page_changed` failure of the run, and
 * `WEB_CLIENT_PAGE_MODULE_VERSIONS.claude` dates the last check.
 *
 * What the spike showed and this module keeps to: a broken connector needs
 * remove and add (Reconnect only sends `initialize` again); the Free plan
 * allows one custom connector; a fresh browser can meet Cloudflare's human
 * check, which MCPJam never answers.
 */
import { WEB_CLIENT_PAGE_MODULE_VERSIONS, WEB_CLIENT_SITES } from "@/shared/web-clients";
import {
  CLAUDE_WEB_EFFORT_NAMES,
  claudeWebModel,
  claudeWebUnknownModelReason,
  isClaudeWebModelId,
} from "@/shared/claude-web-models";
import { MCPJAM_NAME, isForwardingEndpoint, isMcpjamName } from "./mcpjam-connector.js";
import { nodeWords, type A11yNode } from "./a11y-tree.js";
import { claudeTurnOfConversation, shownCount } from "./claude-web-chat.js";
import { logger } from "../../logger.js";
import { PageDriverError, type PageDriver } from "./page-driver.js";
import {
  RealUiError,
  answerRunApproval,
  captureSafeOn,
  commonBlocker,
  cssString,
  needsSignIn,
  pageChanged,
  requirePlaywrightSelectors,
  siteNoticeSays,
  waitUnlessBlocked,
  waitVisibleUnlessBlocked,
  type RealUiPageModule,
  type VendorApp,
  type RealUiStep,
  type SiteChecks,
  type StepContext,
} from "./page-module.js";
import {
  VendorStatusError,
  VendorTextCutOffError,
  createdSince,
  leadingJsonString,
  list,
  readShownVendorText,
  readVendorJson,
  record,
  text,
} from "./vendor-json.js";

const ORIGIN = "https://claude.ai";
const PANE = ".dframe-pane-primary";
const COMPOSER = '[data-testid="chat-input"]';
const SEND = '[data-testid="chat-input-send"]';
const CHALLENGE = 'iframe[src*="challenges.cloudflare.com"]';
// The chat can render outside the primary pane, so its messages are found page-wide.
const USER_MESSAGE = '[data-testid="user-message"]';
const ASSISTANT = "[data-is-streaming]";
const STREAMING = '[data-is-streaming="true"]';
const STOP = 'button[aria-label="Stop response"], button[aria-label="Stop"]';
const CHAT_PATH = /^\/chat\/([0-9a-f-]{36})$/;
/**
 * The account's own chrome, hidden from evidence: the sidebar (its chat
 * list, projects, and the account menu with its name at the bottom).
 */
const ACCOUNT_CHROME = ["nav", '[data-testid="user-menu-button"]'] as const;
const CONNECTORS = `${ORIGIN}/customize/connectors/yours`;
const PLAN_LIMIT =
  /you(?:'|’)ve (?:reached|hit) your (?:usage )?limit|out of free messages|upgrade to (?:add|connect) more/i;
const CHECKS: SiteChecks = { challengeSelectors: [CHALLENGE], appSelectors: [COMPOSER] };
const regexText = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** The composer's model picker; its text is the model's name, then the effort. */
const MODEL_PICKER = '[data-testid="model-selector-dropdown"]';
const MODEL_NAME = /\b(?:Fable|Opus|Sonnet|Haiku) \d+(?:\.\d+)?\b/;
const MORE_MODELS = "role=menuitem[name=/^More models/]";
const MENU = '[role="menu"]';
const EFFORT_NAME = /\b(?:Low|Medium|High|Extra|Max)\b/;
/** Where the effort menu opens from, when it isn't in the model menu itself. */
const EFFORT_SUBMENU = "role=menuitem[name=/^(?:Effort|Low|Medium|High|Extra|Max)\\b/]";

/**
 * claude.ai's name for a model id: a Claude web id (`claude-web/opus-5.5`,
 * and `claude-web/default`, which runs on a fixed model) by its catalog, and
 * an Anthropic id (`claude-opus-5-5` or MCPJam's `claude-opus-5.5`, with or
 * without a provider prefix or a date) as "Opus 5.5". Older ids that put the
 * version first (`claude-3-5-sonnet`) have no name here.
 */
export function claudeWebModelName(modelId: string): string | undefined {
  if (isClaudeWebModelId(modelId)) return claudeWebModel(modelId)?.name;
  const match = /(?:^|\/)claude-(fable|opus|sonnet|haiku)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{8})?$/.exec(modelId);
  if (!match) return undefined;
  const family = match[1]!;
  const version = match[3] ? `${match[2]}.${match[3]}` : match[2];
  return `${family[0]!.toUpperCase()}${family.slice(1)} ${version}`;
}

async function pickedModel(driver: PageDriver): Promise<string | undefined> {
  return MODEL_NAME.exec((await driver.readText(MODEL_PICKER)) ?? "")?.[0];
}

/** Waits for `selector` for a short while; false when it doesn't show. */
async function showsSoon(driver: PageDriver, selector: string, ctx: StepContext): Promise<boolean> {
  try {
    await driver.waitFor(async () => (await driver.readText(selector)) !== undefined, {
      timeoutMs: Math.min(ctx.timeoutMs, 5_000),
      signal: ctx.signal,
      what: "the model menu",
    });
    return true;
  } catch (error) {
    if (error instanceof PageDriverError && error.code === "timeout") return false;
    throw error;
  }
}

async function selectClaudeModel(driver: PageDriver, name: string, ctx: StepContext): Promise<void> {
  await waitVisible(driver, MODEL_PICKER, ctx, "the model picker", "new_chat");
  if ((await pickedModel(driver)) === name) return;
  const item = `role=menuitemradio[name=/^${regexText(name)}\\b/]`;
  await driver.click(MODEL_PICKER);
  let found = await showsSoon(driver, item, ctx);
  if (!found && (await driver.readText(MORE_MODELS)) !== undefined) {
    await driver.press("ArrowRight", MORE_MODELS);
    found = await showsSoon(driver, item, ctx);
  }
  if (!found) {
    const offered = [...new Set((await driver.readText(MENU))?.match(new RegExp(MODEL_NAME, "g")) ?? [])];
    await driver.press("Escape");
    await driver.press("Escape");
    const offers = offered.length ? ` It offers ${offered.join(", ")}.` : "";
    throw pageChanged("new_chat", `claude.ai's model menu doesn't offer ${name}, the run's model.${offers} Pick a model it offers, then run again.`);
  }
  await driver.click(item);
  try {
    await driver.waitFor(async () => (await pickedModel(driver)) === name, {
      timeoutMs: Math.min(ctx.timeoutMs, 10_000),
      signal: ctx.signal,
      what: `the chat to switch to ${name}`,
    });
  } catch (error) {
    if (!(error instanceof PageDriverError && error.code === "timeout")) throw error;
    throw new RealUiError({
      kind: "plan_limit",
      step: "new_chat",
      message: `claude.ai didn't switch this chat to ${name}, the run's model; this account's plan may not include it. Nothing was sent.`,
    });
  }
}

/** The effort the open chat is set to, as the picker shows it after the model. */
async function pickedEffort(driver: PageDriver): Promise<string | undefined> {
  const shown = (await driver.readText(MODEL_PICKER)) ?? "";
  return EFFORT_NAME.exec(shown.replace(MODEL_NAME, ""))?.[0];
}

/**
 * Sets the open chat's effort to `name` ("Extra" is MCPJam's xhigh) and
 * checks the picker shows it, before anything is sent. A model whose menu
 * has no such effort stops the turn.
 */
async function selectClaudeEffort(driver: PageDriver, name: string, ctx: StepContext): Promise<void> {
  await waitVisible(driver, MODEL_PICKER, ctx, "the model picker", "new_chat");
  if ((await pickedEffort(driver)) === name) return;
  const item = `role=menuitemradio[name=/^${regexText(name)}\\b/]`;
  await driver.click(MODEL_PICKER);
  let found = await showsSoon(driver, item, ctx);
  if (!found && (await driver.readText(EFFORT_SUBMENU)) !== undefined) {
    await driver.press("ArrowRight", EFFORT_SUBMENU);
    found = await showsSoon(driver, item, ctx);
  }
  if (!found) {
    await driver.press("Escape");
    await driver.press("Escape");
    throw pageChanged("new_chat", `claude.ai doesn't offer the ${name} effort for this chat's model, the run's effort. Pick another effort, then run again.`);
  }
  await driver.click(item);
  try {
    await driver.waitFor(async () => (await pickedEffort(driver)) === name, {
      timeoutMs: Math.min(ctx.timeoutMs, 10_000),
      signal: ctx.signal,
      what: `the chat to switch to ${name} effort`,
    });
  } catch (error) {
    if (!(error instanceof PageDriverError && error.code === "timeout")) throw error;
    throw new RealUiError({
      kind: "plan_limit",
      step: "new_chat",
      message: `claude.ai didn't switch this chat to ${name} effort, the run's effort; this account's plan may not include it. Nothing was sent.`,
    });
  }
  // The effort menu can stay open after the pick; close it before the composer.
  if ((await driver.readText(MENU)) !== undefined) await driver.press("Escape");
}

/** Playwright's own role engine, not CSS: scope one with `>>`, never a space. */
const role = (kind: string, name: string) =>
  `role=${kind}[name="${cssString(name)}"]`;

async function onSite(driver: PageDriver): Promise<URL> {
  return new URL(await driver.url());
}

const waitVisible = (driver: PageDriver, selector: string, ctx: StepContext, what: string, step: RealUiStep) =>
  waitVisibleUnlessBlocked(driver, selector, ctx, { ...CHECKS, what, step });

/**
 * Waits for `done` while adding a connector. An account handoff (a consent
 * page, a password or code prompt, a human check) is read first, so a dialog
 * that closes onto one, or holds one, stops the turn as `needs_sign_in`.
 */
async function waitConnectorUnlessBlocked(
  driver: PageDriver,
  done: () => Promise<boolean>,
  ctx: StepContext,
  what: string,
): Promise<void> {
  await driver.waitFor(
    async () => {
      const blocked = await commonBlocker(driver, { ...CHECKS, step: "connector" });
      if (blocked) throw new RealUiError(blocked);
      return done();
    },
    { timeoutMs: ctx.timeoutMs, signal: ctx.signal, what },
  );
}

/** The organization the account's chats are kept in: the first that can chat. */
async function chatOrganization(driver: PageDriver): Promise<Record<string, unknown>> {
  const orgs = list(await readVendorJson(driver, `${ORIGIN}/api/organizations`)).map(record);
  return orgs.find((org) => list(org.capabilities).includes("chat")) ?? orgs[0] ?? {};
}

async function chatOrganizationName(driver: PageDriver): Promise<string | undefined> {
  try {
    return text((await chatOrganization(driver)).name);
  } catch (error) {
    if (!(error instanceof VendorTextCutOffError)) throw error;
    logger.debug("[real-ui] claude.ai's organization list was too long to read; saving without a workspace");
    return undefined;
  }
}

async function organizationId(driver: PageDriver): Promise<string> {
  const id = text((await chatOrganization(driver)).uuid);
  if (!id) throw pageChanged("read_conversation", "claude.ai named no organization for this account.");
  return id;
}

/** The signed-in account's email. An error answer names none, on either driver. */
async function accountEmail(driver: PageDriver): Promise<string | undefined> {
  // `/api/account` lists every membership, often past the hosted browser's
  // text cap, so that browser takes the email from the answer's start (it
  // comes first) instead of parsing all of it. A sign-in page names none.
  if (!driver.canEvaluate) {
    return leadingJsonString(await readShownVendorText(driver, `${ORIGIN}/api/account`), "email_address");
  }
  try {
    return text(record(await readVendorJson(driver, `${ORIGIN}/api/account`)).email_address);
  } catch (error) {
    if (error instanceof VendorStatusError) return undefined;
    throw error;
  }
}

/** Opens the connector list and waits for its rows (they render after the page). */
async function openConnectorList(driver: PageDriver, ctx: StepContext): Promise<void> {
  await driver.navigate(CONNECTORS);
  await waitVisible(driver, `${PANE} [data-testid="plugins-tabbed-list-mine"]`, ctx, "the connector list", "connector");
  // /plugins/yours can open a popover over the list on load.
  await driver.press("Escape");
}

/**
 * Opens connector `name`'s page and waits for its details to render: one
 * that's connected, not connected, or can't reach its server ("Can't
 * connect", which the turn treats as broken and replaces).
 */
async function openConnector(driver: PageDriver, name: string, ctx: StepContext): Promise<void> {
  await driver.click(`${PANE} >> ${role("button", `View ${name}`)}`);
  await driver.waitFor(
    async () =>
      (await connectorConnected(driver)) ||
      (await driver.readText(`${PANE} >> text="Not connected"`)) !== undefined ||
      (await driver.readText(`${PANE} >> text=/^Can.t connect$/`)) !== undefined,
    { timeoutMs: ctx.timeoutMs, signal: ctx.signal, what: "the connector's page" },
  );
}

/** A connector's page: a Disconnect button (old page) or "Connected" (/plugins/id/*). */
async function connectorConnected(driver: PageDriver): Promise<boolean> {
  if ((await driver.readText(`${PANE} >> ${role("button", "Disconnect")}`)) !== undefined) return true;
  return (await driver.readText(`${PANE} >> text="Connected"`)) !== undefined;
}

async function connectorRowVisible(driver: PageDriver, name: string) {
  return (await driver.readText(`${PANE} >> ${role("button", `View ${name}`)}`)) !== undefined;
}

/**
 * Removes the connector named `name`, and answers true, only when MCPJam
 * provably added it: the name is MCPJam's, and its page shows an MCPJam
 * forwarding endpoint on the run's own origin as its address.
 */
async function removeOwnConnector(driver: PageDriver, name: string, origin: string, ctx: StepContext): Promise<boolean> {
  if (!isMcpjamName(name)) return false;
  await openConnectorList(driver, ctx);
  await openConnector(driver, name, ctx);
  const pane = (await driver.readText(PANE)) ?? "";
  if (!pane.split(/\s+/).some((word) => isForwardingEndpoint(word, origin))) return false;
  await openConnectorList(driver, ctx);
  await driver.click(`${PANE} >> ${role("button", `More actions for ${name}`)}`);
  await driver.click("role=menuitem[name=/^(Remove|Delete)/]");
  // /plugins/yours confirms in an alertdialog.
  await driver.click(":is([role=dialog], [role=alertdialog]) >> role=button[name=/^(Remove|Delete)$/]");
  await driver.waitFor(async () => !(await connectorRowVisible(driver, name)), {
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
    what: "the connector to be removed",
  });
  return true;
}

async function addConnector(
  driver: PageDriver,
  connector: { name: string; url: string },
  ctx: StepContext,
): Promise<void> {
  await driver.click(`${PANE} >> role=button[name=/^Add( connector)?$/]`);
  await driver.click(role("menuitem", "Add custom connector"));
  const dialog = "role=dialog";
  // The form, or a plan wall in its place. Another mention of upgrading is
  // no wall: a plan wall here lets ensureConnector remove a connector.
  await waitVisible(driver, dialog, ctx, "the add connector form", "connector");
  await waitForAddForm(driver, dialog, ctx);
  if (PLAN_LIMIT.test((await driver.readText(dialog)) ?? "")) {
    throw new RealUiError({
      kind: "plan_limit",
      step: "connector",
      message: "This Claude plan allows no more custom connectors. Remove one in claude.ai or use a paid plan.",
    });
  }
  // Name and URL on one step, or the URL first and the name (prefilled from
  // the server) on the next: the name is set wherever the form asks for it,
  // since the turn finds its connector by name.
  let named = await fillPresent(driver, dialog, NAME_FIELDS, connector.name);
  if (!(await fillPresent(driver, dialog, URL_FIELDS, connector.url))) {
    throw pageChanged("connector", "claude.ai's add connector form has no server URL field.");
  }
  // Added under any other name, the connector is one MCPJam can neither find
  // nor remove, so a Free seat would stay at its plan's limit.
  const unnamed = () =>
    pageChanged("connector", "claude.ai's add connector form has no Name field, so MCPJam didn't add the connector.");
  const next = await firstPresent(driver, dialog, [exact("button", "Continue"), exact("button", "Add")]);
  if (!next) throw pageChanged("connector", "claude.ai's add connector form has no Continue or Add button.");
  const addsNow = next.endsWith(exact("button", "Add"));
  if (addsNow && !named) throw unnamed();
  await driver.click(next);
  if (addsNow) {
    await waitDialogClosed(driver, dialog, ctx);
    return;
  }
  // A connector that needs no sign-in can be added on Continue: the dialog
  // closes with no second step (/plugins/yours).
  let secondStep = false;
  await waitConnectorUnlessBlocked(
    driver,
    async () => {
      secondStep = (await firstPresent(driver, dialog, [exact("button", "Add"), "text=/Step 2 of/"])) !== undefined;
      return secondStep || (await driver.readText(dialog)) === undefined;
    },
    ctx,
    "the connector's second step",
  );
  if (!secondStep) return;
  named = (await fillPresent(driver, dialog, NAME_FIELDS, connector.name)) || named;
  if ((await driver.readText(`${dialog} >> ${exact("button", "Add")}`)) === undefined) {
    // No Add without authorization: someone has to approve MCPJam's sign-in.
    throw needsSignIn("consent", "connector", "Adding the connector needs someone to approve access.");
  }
  if (!named) throw unnamed();
  await driver.click(`${dialog} >> ${exact("button", "Add")}`);
  await waitDialogClosed(driver, dialog, ctx);
}

/**
 * claude.ai opens the add dialog showing "Loading" and draws its form a
 * moment later, so the form is read once a field or a plan wall shows, or
 * when the step's time runs out. A form that still has no URL field then
 * stops as a changed page.
 */
async function waitForAddForm(driver: PageDriver, dialog: string, ctx: StepContext): Promise<void> {
  try {
    await waitConnectorUnlessBlocked(
      driver,
      async () =>
        (await firstPresent(driver, dialog, [...URL_FIELDS, ...NAME_FIELDS])) !== undefined ||
        PLAN_LIMIT.test((await driver.readText(dialog)) ?? ""),
      ctx,
      "the add connector form's fields",
    );
  } catch (error) {
    if (!(error instanceof PageDriverError && error.code === "timeout")) throw error;
  }
}

/** The add form's fields, by label first, then the placeholders claude.ai has used. */
const NAME_FIELDS = [exact("textbox", "Name"), '[placeholder="Name"]'];
const URL_FIELDS = [exact("textbox", "Server URL"), '[placeholder="MCP server URL"]', '[placeholder^="https://"]'];

/** An exact-name role match: "Add" must not match "Add extra header". */
function exact(kind: string, name: string): string {
  return `role=${kind}[name="${cssString(name)}"s]`;
}

/** The first of `candidates` inside `scope` that's on the page now. */
async function firstPresent(driver: PageDriver, scope: string, candidates: readonly string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    const selector = `${scope} >> ${candidate}`;
    if ((await driver.readText(selector)) !== undefined) return selector;
  }
  return undefined;
}

/** Fills the first of `fields` that's there; false when none is. */
async function fillPresent(driver: PageDriver, scope: string, fields: readonly string[], value: string): Promise<boolean> {
  const field = await firstPresent(driver, scope, fields);
  if (field) await driver.type(field, value);
  return field !== undefined;
}

/** Leaving before the dialog closes can drop the add (/plugins/yours). */
async function waitDialogClosed(driver: PageDriver, dialog: string, ctx: StepContext): Promise<void> {
  await waitConnectorUnlessBlocked(driver, async () => (await driver.readText(dialog)) === undefined, ctx, "claude.ai to add the connector");
}

/** The connector page shows `url`, directly or in its details. */
async function pointsAt(driver: PageDriver, url: string): Promise<boolean> {
  const pane = (await driver.readText(PANE)) ?? "";
  return pane.split(/\s+/).some((word) => word === url);
}

/** The tool a card names in its header: "MCPJam … · create_view". */
const APP_TOOL = /^·\s*(\S+)$/;

/**
 * claude.ai draws an App as a proxy frame on claudemcpcontent.com holding the
 * App's own frame, under a card whose header names the tool. Each App is the
 * inner frame's tree, so a step's locator can never reach claude.ai's own
 * controls: its "Edit" button edits the user's message, not the App.
 */
export function claudeAppFrames(tree: readonly A11yNode[]): VendorApp[] {
  const apps: VendorApp[] = [];
  let toolName: string | undefined;
  const visit = (nodes: readonly A11yNode[]) => {
    for (const node of nodes) {
      const tool = APP_TOOL.exec(nodeWords(node).trim())?.[1];
      if (tool) toolName = tool;
      const inner = node.children[0];
      if (node.role === "iframe" && node.children.length === 1 && inner?.role === "iframe") {
        apps.push({ ...(toolName ? { toolName } : {}), root: inner });
        toolName = undefined;
        continue;
      }
      visit(node.children);
    }
  };
  visit(tree);
  return apps;
}

export const claudeWebPageModule: RealUiPageModule = {
  id: "claude-web",
  version: WEB_CLIENT_PAGE_MODULE_VERSIONS.claude,
  sites: WEB_CLIENT_SITES.claude,

  async signedIn(driver, ctx) {
    await driver.navigate(`${ORIGIN}/new`);
    const blocked = await this.blocker(driver);
    if (blocked) throw new RealUiError({ ...blocked, step: "sign_in_check" });
    const url = await onSite(driver);
    if (url.origin !== ORIGIN || /^\/(login|logout|oauth|auth)\b/.test(url.pathname)) {
      throw needsSignIn("signed_out", "sign_in_check", "The Claude account is signed out.");
    }
    await waitVisible(driver, COMPOSER, ctx, "the chat composer", "sign_in_check");
    const email = await accountEmail(driver);
    if (!email) throw needsSignIn("signed_out", "sign_in_check", "The Claude account is signed out.");
    // The organization whose chats the turn reads, not merely the first. The
    // name is optional: a list too long for the hosted browser's text read
    // still leaves the account identified.
    return { email, workspace: await chatOrganizationName(driver) };
  },

  async blocker(driver) {
    const found = await commonBlocker(driver, { ...CHECKS, step: "reply" });
    if (found) return found;
    // Only claude.ai's own notice: the chat can quote a plan wall's words.
    return (await siteNoticeSays(driver, PLAN_LIMIT))
      ? { kind: "plan_limit", step: "reply", message: "The Claude account has reached its plan's limit." }
      : undefined;
  },

  async ensureConnector(driver, connector, ctx, keep = []) {
    requirePlaywrightSelectors(driver, "connector", "claude.ai");
    // The chat's connector menu opens with a key pressed on it. A browser
    // that can't do that is refused here, before any connector on the
    // account changes, not at the menu after.
    if (driver.pressesOnElement === false) {
      throw new RealUiError({
        kind: "driver",
        step: "connector",
        message: "This browser can't open claude.ai's connector menu yet. Close its browser pane and run again in a minute, so the run gets an up-to-date browser.",
      });
    }
    const origin = URL.canParse(connector.url) ? new URL(connector.url).origin : "";
    if (!origin || !isMcpjamName(connector.name) || !isForwardingEndpoint(connector.url, origin)) {
      throw new RealUiError({
        kind: "connector_failed",
        step: "connector",
        message: "MCPJam adds only its own connectors to claude.ai, under its name and at its forwarding endpoint.",
      });
    }
    await openConnectorList(driver, ctx);
    if (await connectorRowVisible(driver, connector.name)) {
      await openConnector(driver, connector.name, ctx);
      const connected = await connectorConnected(driver);
      if (connected && (await pointsAt(driver, connector.url))) return;
      // Never Reconnect: it only sends `initialize` again, so a connector
      // that broke stays broken. Remove it and add it fresh.
      if (!(await removeOwnConnector(driver, connector.name, origin, ctx))) {
        throw new RealUiError({
          kind: "connector_failed",
          step: "connector",
          message: `claude.ai has a connector named ${connector.name} that MCPJam can't confirm it added. Remove it in claude.ai, then run again.`,
        });
      }
    }
    try {
      await addConnector(driver, connector, ctx);
    } catch (error) {
      if (!(error instanceof RealUiError) || error.failure.kind !== "plan_limit") throw error;
      // Free allows one custom connector. Only one provably MCPJam's makes
      // room; with anything else there, the turn stops at the plan's limit.
      await openConnectorList(driver, ctx);
      const shown = await driver.readText(`${PANE} >> role=button[name=/^View ${MCPJAM_NAME}$/]`);
      const other = shown?.replace(/^View\s+/, "").trim();
      if (!other || other === connector.name) throw error;
      // The turn's own: removing it would break the turn, so it can't fit here.
      if (keep.includes(other)) {
        throw new RealUiError({
          kind: "plan_limit",
          step: "connector",
          message: "This Claude plan can't hold a connector for each server this run uses. Select fewer servers or use a paid plan.",
        });
      }
      if (!(await removeOwnConnector(driver, other, origin, ctx))) throw error;
      await openConnectorList(driver, ctx);
      await addConnector(driver, connector, ctx);
    }
    await openConnectorList(driver, ctx);
    await waitVisible(driver, `${PANE} >> ${role("button", `View ${connector.name}`)}`, ctx, "the added connector", "connector");
    await openConnector(driver, connector.name, ctx);
    // /plugins/yours adds a connector "Not connected"; its Connect button
    // connects one that needs no sign-in.
    const notConnected = `${PANE} >> text="Not connected"`;
    await waitConnectorUnlessBlocked(
      driver,
      async () => (await connectorConnected(driver)) || (await driver.readText(notConnected)) !== undefined,
      ctx,
      "the connector's status",
    );
    if (!(await connectorConnected(driver))) {
      await driver.click(`${PANE} >> role=button[name="Connect"s] >> nth=-1`);
    }
    // Connect can open a consent page or a password prompt instead.
    await waitConnectorUnlessBlocked(driver, () => connectorConnected(driver), ctx, "the connector to connect");
    if (!(await pointsAt(driver, connector.url))) {
      throw new RealUiError({
        kind: "connector_failed",
        step: "connector",
        message: "claude.ai shows a different address for this connector.",
      });
    }
  },

  async openNewChat(driver, ctx) {
    await driver.navigate(`${ORIGIN}/new`);
    await waitVisible(driver, COMPOSER, ctx, "a new chat", "new_chat");
    if ((await driver.readText(USER_MESSAGE)) !== undefined) {
      throw pageChanged("new_chat", "claude.ai did not open an empty chat.");
    }
  },

  async openConversation(driver, conversationUrl, ctx) {
    const url = new URL(conversationUrl);
    const id = CHAT_PATH.exec(url.pathname)?.[1];
    if (url.origin !== ORIGIN || !id) return false;
    // Asked of this one chat only: the account's others are never listed. A
    // browser that can't ask finds out by opening it.
    if (driver.canEvaluate) {
      try {
        await readVendorJson(driver, `${ORIGIN}/api/organizations/${await organizationId(driver)}/chat_conversations/${id}`);
      } catch (error) {
        if (error instanceof VendorStatusError && (error.status === 404 || error.status === 403)) return false;
        throw error;
      }
    }
    await driver.navigate(`${ORIGIN}/chat/${id}`);
    // The site sends a chat it can't show elsewhere, or shows no messages.
    let open = false;
    try {
      await driver.waitFor(
        async () => {
          const blocked = await commonBlocker(driver, { ...CHECKS, step: "new_chat" });
          if (blocked) throw new RealUiError(blocked);
          if (CHAT_PATH.exec((await onSite(driver)).pathname)?.[1] !== id) return true;
          open =
            (await driver.readText(COMPOSER)) !== undefined &&
            (await driver.readText(USER_MESSAGE)) !== undefined;
          return open;
        },
        { timeoutMs: ctx.timeoutMs, signal: ctx.signal, what: "the chat to reopen" },
      );
    } catch (error) {
      if (!(error instanceof PageDriverError && error.code === "timeout")) throw error;
    }
    return open;
  },

  modelNameFor: claudeWebModelName,
  unknownModelReason: claudeWebUnknownModelReason,
  currentModel: pickedModel,
  selectModel: selectClaudeModel,
  effortNameFor: (effort) => CLAUDE_WEB_EFFORT_NAMES[effort],
  currentEffort: pickedEffort,
  selectEffort: selectClaudeEffort,

  async enableConnector(driver, name, ctx) {
    const toggle = `role=menuitemcheckbox[name="${cssString(name)}"]`;
    // Plugins can hold the toggles itself, or a Connectors submenu that does.
    const connectors = "role=menuitem[name=/^Connectors/]";
    await driver.click('[data-testid="chat-input-attach"]');
    // The submenu is "Plugins" since the /plugins redesign.
    await driver.press("ArrowRight", ':is([data-testid="add-menu-connectors"], [data-testid="add-menu-plugins"])');
    const shown = async (selector: string) => (await driver.readText(selector)) !== undefined;
    await waitUnlessBlocked(driver, async () => (await shown(toggle)) || (await shown(connectors)), ctx, {
      ...CHECKS,
      what: "the connector in the chat menu",
      step: "enable_connector",
    });
    const nested = !(await shown(toggle)) && (await shown(connectors));
    if (nested) await driver.press("ArrowRight", connectors);
    await waitVisible(driver, toggle, ctx, "the connector in the chat menu", "enable_connector");
    if ((await driver.readText(`${toggle}[checked=true]`)) === undefined) {
      await driver.click(toggle);
    }
    if ((await driver.readText(`${toggle}[checked=true]`)) === undefined) {
      throw pageChanged("enable_connector", "The connector did not switch on for this chat.");
    }
    // One Escape per menu level open.
    for (let level = nested ? 3 : 2; level > 0; level -= 1) await driver.press("Escape");
  },

  async send(driver, prompt, ctx) {
    // A continued chat already shows earlier turns: the prompt is the next
    // message, and the reply the next one after those.
    const promptsBefore = await shownCount(driver, USER_MESSAGE);
    const repliesBefore = await shownCount(driver, ASSISTANT);
    await driver.type(COMPOSER, prompt);
    if ((await driver.readText(COMPOSER)) !== prompt) {
      throw pageChanged("send", "The composer did not take the exact prompt; nothing was sent.");
    }
    await driver.click(SEND);
    let conversationUrl: string | undefined;
    await driver.waitFor(
      async () => {
        const url = await onSite(driver);
        if (!CHAT_PATH.test(url.pathname)) return false;
        if ((await driver.readText(`${USER_MESSAGE} >> nth=${promptsBefore}`)) !== prompt) return false;
        conversationUrl = `${url.origin}${url.pathname}`;
        return true;
      },
      { timeoutMs: ctx.timeoutMs, signal: ctx.signal, what: "claude.ai to open the chat" },
    );
    return { conversationUrl, repliesBefore };
  },

  async findSent(driver, prompt, _ctx, since) {
    // The newest chats are listed first; the prompt's own chat is one
    // claude.ai created since the send began whose first message is exactly
    // this prompt.
    const org = await organizationId(driver);
    const chats = list(
      await readVendorJson(
        driver,
        `${ORIGIN}/api/organizations/${org}/chat_conversations?limit=10`,
      ),
    );
    for (const chat of chats) {
      const id = text(record(chat).uuid);
      if (!id || !createdSince(record(chat).created_at, since)) continue;
      const saved = await this.readConversation(driver, `${ORIGIN}/chat/${id}`, {
        timeoutMs: 15_000,
      });
      if (saved.userPrompt === prompt) return { conversationUrl: saved.url };
    }
    return undefined;
  },

  async answerApproval(driver, connectorNames) {
    return answerRunApproval(driver, {
      site: "claude.ai",
      connectorNames,
      answers: ["Always allow", "Allow once", "Allow"],
    });
  },

  async replySignals(driver, since) {
    const signals: string[] = [];
    const reply = since ? `${ASSISTANT} >> nth=${since.repliesBefore}` : ASSISTANT;
    if ((await driver.readText(STOP)) === undefined) signals.push("no stop button");
    if ((await driver.readText(STREAMING)) === undefined) signals.push("nothing streaming");
    if ((await driver.readText(reply)) !== undefined) signals.push("an assistant message");
    if ((await driver.readText(COMPOSER)) !== undefined) signals.push("the composer is back");
    return { finished: signals.length === 4, signals };
  },

  async captureSafe(driver, picture) {
    return captureSafeOn(driver, {
      origin: ORIGIN,
      newChatPaths: ["/new"],
      chatPath: CHAT_PATH,
      blocker: (page) => this.blocker(page),
      accountChrome: ACCOUNT_CHROME,
    }, picture);
  },

  appFrames: claudeAppFrames,

  async readConversation(driver, conversationUrl) {
    const id = CHAT_PATH.exec(new URL(conversationUrl).pathname)?.[1];
    if (!id) throw pageChanged("read_conversation", "The chat's address has no conversation id.");
    const org = await organizationId(driver);
    const saved = record(
      await readVendorJson(
        driver,
        `${ORIGIN}/api/organizations/${org}/chat_conversations/${id}?tree=True&rendering_mode=messages&render_all_tools=true`,
      ),
    );
    return claudeTurnOfConversation(saved, { id, url: `${ORIGIN}/chat/${id}` });
  },
};
