/**
 * MCPJam's connector as a ChatGPT plugin, as chatgpt.com showed it with the
 * harness profile: "Add custom MCP server" on /plugins creates the plugin,
 * the Manage page (/settings/plugins-settings) lists the installed ones as
 * links named "<name> <description>" (the description is the name), and a
 * plugin's settings page shows its URL, a Connect button until it is
 * connected, then "Connected on <date>", and Delete app.
 *
 * As on claude.ai, a plugin is never reconnected in place: one whose address
 * isn't this run's is removed and added again, and only one MCPJam provably
 * added (its name, at a forwarding endpoint on the run's origin) is removed.
 */
import { PageDriverError, type PageDriver } from "./page-driver.js";
import {
  RealUiError,
  commonBlocker,
  needsSignIn,
  pageChanged,
  type RealUiConnector,
  type StepContext,
} from "./page-module.js";
import { CHATGPT_CHECKS, exactRole, waitForControl } from "./chatgpt-controls.js";
import { isForwardingEndpoint, isMcpjamName, isOwnConnector } from "./mcpjam-connector.js";

const ORIGIN = "https://chatgpt.com";
const MANAGE = `${ORIGIN}/settings/plugins-settings`;
const DIALOG = "role=dialog";
const UNTRUSTED = `${DIALOG} >> role=checkbox[name="I understand and want to continue"s][checked=false]`;
/** A plan wall in the add form or over the page. */
const PLAN_LIMIT = /upgrade (?:your plan|to (?:add|create|use))|not available on your plan|reached (?:the|your) .*limit/i;
/** A connected plugin's settings page: its date, and the tools it can refresh. */
const CONNECTED = /\bConnected on\b/;

/** The Manage page's link to an installed plugin: its name, then its description. */
const installedLink = (name: string) => exactRole("link", `${name} ${name}`);

/** Waits for `done`, stopping on a sign-in, a human check or a plan wall first. */
async function waitUnlessBlocked(driver: PageDriver, done: () => Promise<boolean>, ctx: StepContext, what: string) {
  await driver.waitFor(
    async () => {
      const blocked = await commonBlocker(driver, { ...CHATGPT_CHECKS, step: "connector" });
      if (blocked) throw new RealUiError(blocked);
      if (PLAN_LIMIT.test((await driver.readText(DIALOG)) ?? "")) throw planLimit();
      return done();
    },
    { timeoutMs: ctx.timeoutMs, signal: ctx.signal, what },
  );
}

const planLimit = () =>
  new RealUiError({
    kind: "plan_limit",
    step: "connector",
    message: "This ChatGPT plan can't add a custom MCP server. Use a plan with developer mode, then run again.",
  });

/** The settings page's text, with the plugin's URL among it. */
const pageText = async (driver: PageDriver) => (await driver.readText("main")) ?? "";

/** A plugin's row on the Manage page, or the line it shows when there is none. */
const INSTALLED_ROW = 'main a[href^="/settings/plugins-settings/"]';
const NONE_INSTALLED = "main >> text=/haven.t installed any plugins/i";

/**
 * Opens the Manage page and says whether `name` is installed. The list draws
 * a moment after the page, so it's read once a row or its empty line shows:
 * read sooner, an installed plugin looks absent and would be added twice.
 */
async function openManage(driver: PageDriver, name: string, ctx: StepContext): Promise<boolean> {
  await driver.navigate(MANAGE);
  await waitUnlessBlocked(
    driver,
    async () =>
      (await driver.readText(INSTALLED_ROW)) !== undefined || (await driver.readText(NONE_INSTALLED)) !== undefined,
    ctx,
    "the installed plugins",
  );
  return (await driver.readText(installedLink(name))) !== undefined;
}

/** Opens `name`'s settings page and waits for its details. */
async function openSettings(driver: PageDriver, name: string, ctx: StepContext): Promise<string> {
  await driver.click(installedLink(name));
  await waitUnlessBlocked(driver, async () => /\bURL\b/.test(await pageText(driver)), ctx, "the plugin's settings");
  return pageText(driver);
}

const showsUrl = (text: string, url: string) => text.split(/\s+/).includes(url);

/** Removes `name` only when its page shows a forwarding endpoint on `origin`. */
async function removeOwnPlugin(driver: PageDriver, name: string, origin: string, ctx: StepContext): Promise<boolean> {
  if (!isMcpjamName(name)) return false;
  const text = await pageText(driver);
  if (!text.split(/\s+/).some((word) => isForwardingEndpoint(word, origin))) return false;
  await driver.click(`main >> ${exactRole("button", "Delete app")}`);
  // The confirmation, when ChatGPT asks for one.
  const confirm = `${DIALOG} >> role=button[name=/^(Delete|Delete app|Uninstall)$/]`;
  try {
    await waitForControl(driver, confirm, { ...ctx, timeoutMs: Math.min(ctx.timeoutMs, 5_000) }, "the delete confirmation", "connector");
    await driver.click(confirm);
  } catch (error) {
    // No confirmation came: Delete app removed it at once.
    if (!(error instanceof PageDriverError && error.code === "timeout")) throw error;
  }
  await driver.waitFor(async () => !(await openManage(driver, name, ctx)), {
    timeoutMs: ctx.timeoutMs,
    intervalMs: 2_000,
    signal: ctx.signal,
    what: "the plugin to be removed",
  });
  return true;
}

async function createPlugin(driver: PageDriver, connector: RealUiConnector, ctx: StepContext): Promise<void> {
  await driver.navigate(`${ORIGIN}/plugins`);
  const add = exactRole("button", "Add");
  await waitForControl(driver, add, ctx, "the plugins list", "connector");
  await driver.click(add);
  const custom = exactRole("menuitem", "Add custom MCP server");
  await waitForControl(driver, custom, ctx, "Add custom MCP server", "connector");
  await driver.click(custom);
  const name = `${DIALOG} >> ${exactRole("textbox", "Name")}`;
  await waitUnlessBlocked(
    driver,
    async () => (await driver.readText(name)) !== undefined,
    ctx,
    "the new plugin form",
  );
  await driver.type(name, connector.name);
  await driver.type(`${DIALOG} >> ${exactRole("textbox", "Server URL")}`, connector.url);
  if (connector.auth === "capability") {
    // The URL is the credential. On OAuth, ChatGPT looks for OAuth settings
    // there, finds none, and won't create the plugin.
    if (!driver.choose) throw pageChanged("connector", "This browser can't set the plugin's authentication.");
    await driver.choose(`${DIALOG} >> ${exactRole("combobox", "Authentication")}`, "No authentication");
  }
  if ((await driver.readText(UNTRUSTED)) !== undefined) {
    // MCPJam vouches only for its own forwarding endpoint, under its own
    // name. Any other server's risk warning is the person's to accept.
    if (!isOwnConnector(connector, connector.forwardingOrigin)) {
      throw needsSignIn("consent", "connector", "Review the server in ChatGPT, confirm that you trust it, and finish creating the plugin.");
    }
    await driver.click(UNTRUSTED);
    if ((await driver.readText(UNTRUSTED)) !== undefined) {
      throw pageChanged("connector", "ChatGPT's add server form did not take the trust confirmation.");
    }
  }
  const create = `${DIALOG} >> ${exactRole("button", "Create as a plugin")}`;
  await driver.click(create);
  // Leaving before the form goes can drop the plugin. ChatGPT can open the
  // new plugin's own dialog in its place, so only the form is waited out.
  try {
    await waitUnlessBlocked(driver, async () => (await driver.readText(create)) === undefined, ctx, "ChatGPT to create the plugin");
  } catch (error) {
    if (error instanceof PageDriverError && error.code === "timeout") throw await formStuck(driver, connector.name);
    throw error;
  }
}

/** A line the add form shows when it refuses the server, as ChatGPT words it. */
const FORM_PROBLEM = /\b(?:error|invalid|unable|couldn.t|can.t|cannot|failed|required|must|already exists|not (?:supported|allowed|reachable))\b/i;
/**
 * A plugin of this name that isn't installed: one whose connection was
 * removed stays on /plugins as the account's own cloud plugin, which the
 * Manage page doesn't list. It shows no server address, so MCPJam can't
 * confirm it added it and leaves it to the person.
 */
const NAME_TAKEN = /already exists/i;

/** Why the add form is still open, from what it shows: its own message, or the trust box. */
async function formStuck(driver: PageDriver, name: string): Promise<RealUiError> {
  const shown = ((await driver.readText(DIALOG)) ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => FORM_PROBLEM.test(line) && !/^Only connect to MCP servers you trust/.test(line));
  if (shown.some((line) => NAME_TAKEN.test(line))) {
    // `page_changed`, not `connector_failed`: the account is in the way, never
    // the server under test, so an eval doesn't count it against the server.
    return pageChanged(
      "connector",
      `ChatGPT already has a plugin named ${name} that MCPJam can't confirm it added. Delete it in ChatGPT (Plugins, then ${name}, More actions, Edit, More actions, Delete plugin), then run again.`,
    );
  }
  const said = shown.length ? ` It says: ${shown.slice(0, 3).join(" ")}` : "";
  const unticked = (await driver.readText(UNTRUSTED)) !== undefined ? " Its trust box is not ticked." : "";
  return pageChanged("connector", `ChatGPT kept the add server form open.${said}${unticked} Check the form in ChatGPT, then run again.`);
}

/** Connects the plugin whose settings page is open; its Connect asks once more in a dialog. */
async function connect(driver: PageDriver, name: string, ctx: StepContext): Promise<void> {
  if (CONNECTED.test(await pageText(driver))) return;
  await driver.click(`main >> ${exactRole("button", "Connect")}`);
  const confirm = `${DIALOG} >> ${exactRole("button", `Connect ${name}`)}`;
  await waitUnlessBlocked(driver, async () => (await driver.readText(confirm)) !== undefined, ctx, "the connect dialog");
  await driver.click(confirm);
  // Connect can open a sign-in or consent page instead.
  await waitUnlessBlocked(driver, async () => CONNECTED.test(await pageText(driver)), ctx, "the plugin to connect");
}

/** The plugin named `connector.name` is installed, points at `connector.url` and is connected. */
export async function ensureChatGptPlugin(driver: PageDriver, connector: RealUiConnector, ctx: StepContext): Promise<void> {
  if (await openManage(driver, connector.name, ctx)) {
    const text = await openSettings(driver, connector.name, ctx);
    if (showsUrl(text, connector.url)) {
      await connect(driver, connector.name, ctx);
      return;
    }
    const origin = connector.forwardingOrigin;
    if (!origin || !(await removeOwnPlugin(driver, connector.name, origin, ctx))) {
      throw new RealUiError({
        kind: "connector_failed",
        step: "connector",
        message: `ChatGPT has a plugin named ${connector.name} that MCPJam can't confirm it added. Remove it in ChatGPT, then run again.`,
      });
    }
  }
  await createPlugin(driver, connector, ctx);
  try {
    // The Manage page lists a new plugin once it is loaded again.
    await driver.waitFor(() => openManage(driver, connector.name, ctx), {
      timeoutMs: ctx.timeoutMs,
      intervalMs: 2_000,
      signal: ctx.signal,
      what: "the installed plugin",
    });
  } catch (error) {
    if (error instanceof PageDriverError && error.code === "timeout") {
      throw pageChanged("connector", "ChatGPT didn't list the plugin it created.");
    }
    throw error;
  }
  const text = await openSettings(driver, connector.name, ctx);
  if (!showsUrl(text, connector.url)) {
    throw new RealUiError({ kind: "connector_failed", step: "connector", message: "ChatGPT shows a different address for this plugin." });
  }
  await connect(driver, connector.name, ctx);
}
