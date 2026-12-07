/**
 * An eval case's `interact` and widget `assert` steps, run on the vendor's
 * own page against the App the vendor drew (D12: MCPJam draws no second copy
 * for a web client turn).
 *
 * Steps reach the App through the browser's accessibility tree: the module
 * finds each App's frame in it (`appFrames`), a role or text locator is
 * matched inside that frame only, and the browser acts on the node's ref. A
 * CSS or test-id locator can't cross the vendor's frames, so it fails with a
 * reason rather than guessing. Each action and assertion is recorded as a
 * scripted browser step with a picture of the page after it, when the page
 * may be captured (the module's `captureSafe`); the picture before the
 * first step is the reply's own capture (`evidence/capture.ts`).
 * Calls MCPJam forwarded while a step ran are the step's widget tool calls.
 */
import type {
  EvalTraceWidgetToolCall,
  RunnerBrowserInteractionStep,
} from "@/shared/eval-trace";
import type { ElementLocator } from "@/shared/scripted-steps";
import type { InteractAction, WidgetAssertion } from "@/shared/steps";
import {
  describeScriptedStep,
  interactActionToScriptedStep,
  scriptedKindToAction,
  widgetAssertionToStepAssertion,
  type WidgetStepOutcome,
} from "../browser-session-context.js";
import { nodeWords, parseA11yTree, walkA11y, type A11yNode } from "../../utils/harness/real-ui/a11y-tree.js";
import { PageDriverError, type PageDriver } from "../../utils/harness/real-ui/page-driver.js";
import type { RealUiPageModule, VendorApp } from "../../utils/harness/real-ui/page-module.js";
import { logger } from "../../utils/logger.js";

/** How long a step waits for the App and the vendor to react before the picture. */
const SETTLE_MS = 1_000;
const SCROLL_PX = 100;
/**
 * How long the first step waits for the App to draw. claude.ai shows the
 * tool's card with the reply and loads the App into it after, so a step
 * right after the reply can find the card still empty.
 */
const APP_WAIT_MS = 20_000;

export type VendorPageStepsInput = {
  driver: PageDriver;
  module: Pick<RealUiPageModule, "appFrames" | "captureSafe">;
  turnId: string;
  promptIndex: number;
  /** Calls MCPJam forwarded for this turn between two times. */
  callsBetween?: (from: number, to: number) => EvalTraceWidgetToolCall[];
  record: (step: RunnerBrowserInteractionStep) => void;
  settleMs?: number;
  appWaitMs?: number;
  /** The run's stop: it ends a wait on the page, the App's draw above all, at once. */
  signal?: AbortSignal;
};

type Unsupported = { ok: false; code: "unsupported_on_vendor_page"; reason: string };
type Found = { ok: true; app: VendorApp } | { ok: false; reason: string } | Unsupported;

export function createVendorPageSteps(input: VendorPageStepsInput) {
  const { module, signal } = input;
  const driver: PageDriver = signal
    ? { ...input.driver, waitFor: (until, wait) => input.driver.waitFor(until, { ...wait, signal }) }
    : input.driver;
  const toolCallId = `web-steps:${input.turnId}`;
  let stepIndex = 0;
  const calledDuringSteps: EvalTraceWidgetToolCall[] = [];

  const findApp = async (toolName: string): Promise<Found> => {
    if (!driver.accessibilityTree || !module.appFrames) {
      return unsupported("Steps can't run on this vendor's page yet.");
    }
    const readTree = driver.accessibilityTree.bind(driver);
    const appFrames = module.appFrames.bind(module);
    let apps: VendorApp[] = [];
    const drawn = async () => {
      apps = appFrames(parseA11yTree(await readTree()));
      return (apps[apps.length - 1]?.root.children.length ?? 0) > 0;
    };
    try {
      await driver.waitFor(drawn, { timeoutMs: input.appWaitMs ?? APP_WAIT_MS, what: "the vendor's App to draw" });
    } catch (error) {
      // Not drawn in time: the step fails below on what the page shows.
      if (!(error instanceof PageDriverError && error.code === "timeout")) throw error;
    }
    const app = apps[apps.length - 1];
    if (!app) return { ok: false, reason: `no App for tool "${toolName}" on the vendor's page` };
    // The newest App, as a step on MCPJam's own render targets the mounted one.
    // One whose card names no tool could be any tool's, so it fails closed too.
    if (app.toolName !== toolName) {
      const newest = app.toolName ? `the newest is "${app.toolName}"` : "the newest App's card names no tool";
      return { ok: false, reason: `no App for tool "${toolName}" on the vendor's page (${newest})` };
    }
    return { ok: true, app };
  };

  const picture = async (): Promise<string | undefined> => {
    try {
      if (!driver.screenshot) return undefined;
      // As the reply's own capture: only the chat page, with no sign-in, check or dialog on it.
      if (!(await module.captureSafe(driver))) return undefined;
      const shot = await driver.screenshot();
      return shot ? Buffer.from(shot.data).toString("base64") : undefined;
    } catch (error) {
      // A step without its picture still has its verdict.
      logger.warn("[web-clients] a step's picture of the vendor's page was not taken", {
        message: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  };

  const record = async (
    base: Pick<RunnerBrowserInteractionStep, "action" | "ok" | "locatorLabel" | "assertion" | "text">,
    toolName: string,
    startedAt: number,
    calls: EvalTraceWidgetToolCall[],
  ) => {
    const screenshotBase64 = await picture();
    input.record({
      toolCallId,
      stepIndex: stepIndex++,
      promptIndex: input.promptIndex,
      source: "scripted",
      toolName,
      turnId: input.turnId,
      ts: startedAt,
      elapsedMs: Date.now() - startedAt,
      ...base,
      ...(calls.length ? { widgetToolCalls: calls } : {}),
      ...(screenshotBase64 ? { screenshotBase64 } : {}),
    });
  };

  return {
    /** `shownText`: a type action's text as its record shows it, when the action types a secret's value. */
    async replayInteractStep(toolName: string, action: InteractAction, shownText?: string): Promise<WidgetStepOutcome> {
      const startedAt = Date.now();
      const scripted = interactActionToScriptedStep(action);
      const label = describeScriptedStep(scripted);
      const outcome = await runAction(input, toolName, action, findApp);
      // Settle only after an action ran, so its calls and its effect show.
      if (outcome.ok) await pause(input.settleMs ?? SETTLE_MS);
      const calls = input.callsBetween?.(startedAt, Date.now()) ?? [];
      calledDuringSteps.push(...calls);
      await record(
        {
          action: scriptedKindToAction(scripted),
          ok: outcome.ok,
          ...(label ? { locatorLabel: label } : {}),
          ...(action.kind === "type" ? { text: shownText ?? action.text } : {}),
        },
        toolName,
        startedAt,
        calls,
      );
      return { ...outcome, ...(calls.length ? { widgetToolCalls: calls.map(toWidgetCall) } : {}) };
    },

    async evaluateWidgetAssertion(toolName: string, assertion: WidgetAssertion): Promise<WidgetStepOutcome> {
      const startedAt = Date.now();
      const found = await findApp(toolName);
      const outcome = found.ok ? judge(found.app.root, assertion, calledDuringSteps) : found;
      const stepAssertion = widgetAssertionToStepAssertion(assertion);
      const label = describeScriptedStep({ kind: "assert", assertion: stepAssertion });
      await record(
        {
          action: "screenshot",
          ...(label ? { locatorLabel: label } : {}),
          assertion: { type: stepAssertion.type, passed: outcome.ok, ...(outcome.reason ? { reason: outcome.reason } : {}) },
        },
        toolName,
        startedAt,
        [],
      );
      return outcome;
    },
  };
}

async function runAction(
  input: VendorPageStepsInput,
  toolName: string,
  action: InteractAction,
  findApp: (toolName: string) => Promise<Found>,
): Promise<WidgetStepOutcome> {
  const { driver } = input;
  if (action.kind === "wait") {
    await pause(action.ms);
    return { ok: true };
  }
  if (action.kind === "click" && action.clickType && action.clickType !== "left") {
    return unsupported(`A ${action.clickType} click isn't supported on the vendor's page.`);
  }
  const locatorRefused = "target" in action ? unsupportedLocator(action.target) : undefined;
  if (locatorRefused) return unsupported(locatorRefused);
  const found = await findApp(toolName);
  if (!found.ok) return found;
  try {
    if (action.kind === "key") {
      // Into the App, never wherever the vendor's page has focus: after a reply, its message box.
      const ref = found.app.root.ref;
      if (!ref || !driver.pressRef) return unsupported("This browser can't press keys in the vendor's App.");
      await driver.pressRef(ref, action.key);
      return { ok: true };
    }
    if (action.kind === "scroll") {
      const ref = found.app.root.ref;
      if (!ref || !driver.pointer) return unsupported("This browser can't scroll the App.");
      const deltaY = (action.amount ?? 3) * SCROLL_PX * (action.direction === "up" ? -1 : 1);
      await driver.pointer({ verb: "scroll", target: { ref }, deltaY });
      return { ok: true };
    }
    const node = resolveLocator(found.app.root, action.target);
    if (!node?.ref) return { ok: false, reason: `Nothing in the "${toolName}" App matches ${describeLocator(action.target)}.` };
    if (action.kind === "click") {
      if (!driver.pointer) return unsupported("This browser can't click on the vendor's page.");
      await driver.pointer({ verb: "click", target: { ref: node.ref } });
      return { ok: true };
    }
    if (!driver.fillRef) return unsupported("This browser can't type on the vendor's page.");
    await driver.fillRef(node.ref, action.text);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

function judge(
  root: A11yNode,
  assertion: WidgetAssertion,
  calls: readonly EvalTraceWidgetToolCall[],
): WidgetStepOutcome {
  if (assertion.kind === "widgetToolCalled") {
    const called = calls.some((call) => call.name === assertion.calledToolName);
    return called ? { ok: true } : { ok: false, reason: `"${assertion.calledToolName}" was not called during the steps` };
  }
  if (assertion.kind === "textVisible") {
    const shown = [...walkA11y([root])].some((node) => nodeWords(node).includes(assertion.text));
    return shown ? { ok: true } : { ok: false, reason: `"${assertion.text}" is not shown in the App` };
  }
  const locatorRefused = unsupportedLocator(assertion.target);
  if (locatorRefused) return unsupported(locatorRefused);
  const node = resolveLocator(root, assertion.target);
  const label = describeLocator(assertion.target);
  if (assertion.kind === "elementVisible") return node ? { ok: true } : { ok: false, reason: `${label} is not shown in the App` };
  if (assertion.kind === "elementHidden") return node ? { ok: false, reason: `${label} is shown in the App` } : { ok: true };
  if (!node) return { ok: false, reason: `${label} is not shown in the App` };
  const value = node.text ?? "";
  return value === assertion.equals ? { ok: true } : { ok: false, reason: `${label} holds "${value}", not "${assertion.equals}"` };
}

/**
 * A step that can't run on the vendor's page at all: the case or this
 * browser is the cause, not the App, so the executor doesn't count it as the
 * App failing.
 */
function unsupported(reason: string): Unsupported {
  return { ok: false, code: "unsupported_on_vendor_page", reason };
}

/** Why a locator can't be used on the vendor's page, if it can't. */
function unsupportedLocator(target: ElementLocator): string | undefined {
  if (target.role || target.text) return undefined;
  return "CSS and test-id locators can't reach into the vendor's App. Use a role or text locator.";
}

/** The locator's match inside the App's frame, as Playwright's role and text locators match. */
export function resolveLocator(root: A11yNode, target: ElementLocator): A11yNode | undefined {
  const nodes = [...walkA11y(root.children)];
  const matches = nodes.filter((node) => {
    if (target.role) {
      if (node.role !== target.role.role) return false;
      const name = target.role.name;
      if (name !== undefined && !sameText(node.name ?? "", name, target.role.exact)) return false;
    }
    return target.text === undefined || sameText(nodeWords(node), target.text, false);
  });
  return matches[target.nth ?? 0];
}

function sameText(actual: string, wanted: string, exact: boolean | undefined): boolean {
  if (exact) return actual === wanted;
  return actual.toLowerCase().includes(wanted.toLowerCase());
}

function describeLocator(target: ElementLocator): string {
  return describeScriptedStep({ kind: "click", target }) ?? "the target";
}

function toWidgetCall(call: EvalTraceWidgetToolCall) {
  return { ...call, args: (call.args ?? {}) as Record<string, unknown> };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
