import { randomUUID } from "node:crypto";
import type { ScriptedClientAction } from "../utils/browser-harness/drive-client-control";
import { admitRunApp, readRunAppCatalog, type RunAppCatalogHost } from "./run-app-catalog";
import { createRunClientSession } from "./run-client-session";
import { runSignIn, type RunToolResult } from "./run-sign-in";
import { createRunAppParts, type RunAppParts } from "./run-app-parts";
import type { ViewToolCallRecord } from "../utils/mcp-app-view-tools.js";
import { buildWidgetToolVerbs, WIDGET_TOOL_VERBS } from "./widget-tool-verbs.js";
import { pluginModelContextMessage } from "../../shared/plugin-model-context.js";
import type { SecretRegistryEntry } from "../../shared/secret-scrubber.js";
import { createSessionSecrets, type SessionSecrets } from "./browser-session-secrets";
import type { HarnessPresentation, RunAppCatalog, RunAppOpenIntent, RunWorkspaceIntent } from "../../shared/unattended-workspace";
import { currentAppToolVisibility } from "../utils/browser-harness/current-tool";
import { ViewReplacedError } from "../utils/webmcp-view/action-queue.js";
import { entryControls, readAppControls, readAppScreenText, type PersonaAppControl } from "../utils/browser-harness/app-controls";
import { workspaceEntryFor } from "../utils/browser-harness/host-controls";
import { ClientPageSetupError, clientPageRun, type ClientPageClient } from "../utils/browser-harness/client-page-run";
/**
 * browser-session-context.ts — per-session browser-rendered MCP App context for
 * any runner that mocks a user session (eval iterations, synthetic scenario
 * sessions).
 *
 * Grown out of the eval-only `browser-eval-context.ts` (PR 14): the harness
 * wiring is surface-neutral, so the same context now serves every consumer
 * through two attachment styles:
 *
 *   Engine paths (`runAssistantTurn` → `runChatEngineLoop`):
 *   - `computerWidgetTools` — wire-format `computer` + `finish_widget` tools
 *     (regular function tools; the provider-native factory's lazy schema
 *     serializes to an empty object on the Convex `/stream` wire). Merged into
 *     the tool map the runner passes to `runAssistantTurn`, executed locally by
 *     `executeToolCallsFromMessages`, with screenshots reaching the model as
 *     image content via the tool's `toModelOutput` (honored by the shared
 *     executor since PR 14).
 *   - `prepareAdvertisedTools` — hides both tools until a widget is actually
 *     mounted in the harness (the engine additionally enforces execution
 *     against the advertised subset).
 *   - `handleEngineToolResult` — the engine's `onToolResult` hook (awaited by
 *     `emitToolResults` since PR 14, so a rendered widget is mounted before the
 *     next step's gate runs). Renders MCP App tool results in the harness and
 *     records `RunnerWidgetRenderObservation`s.
 *   - `noteToolCallInput` — the engine's `onToolCall` hook; caches tool-call
 *     inputs so the render hook can feed the OpenAI-compat shim the same
 *     `toolInput` the live widget would have received.
 *
 *   Local AI-SDK paths (`runDirectChatTurn`):
 *   - `handleDirectToolResultChunk` — the `traceEvents.onToolResultChunk`
 *     hook (awaited by the helper). The chunk already carries the normalized
 *     tool input, so no input cache is involved.
 *   - The same `computerWidgetTools` / `prepareAdvertisedTools` attach to the
 *     helper's tool map and prepareStep gate. Note the tools stay wire-format
 *     here too: the local consumers (eval local-BYOK, simulation local org
 *     BYOK) share finalize/persistence paths with hosted runs, and the
 *     function-tool surface works on every provider.
 *
 * One context per session/iteration; `dispose()` MUST run (callers wrap the
 * body in try/finally) so a launched Chromium never outlives its session.
 */

import type { MCPClientManager } from "@mcpjam/sdk";
import type { ToolSet } from "ai";
import {
  ChromiumNotInstalledError,
  DEFAULT_VIEWPORT,
  McpAppBrowserHarness,
  type ScriptedStepResult,
  type WidgetToolCall,
  type McpAppBrowserHarnessOptions,
} from "../utils/mcp-app-browser-harness";
import { acquireRunWorkspaceSlot } from "./evals/run-concurrency";
import {
  MAX_SCRIPTED_STEP_TEXT_CHARS,
  type ElementLocator,
  type ScriptedStep,
  type ScriptedWidgetCheck,
  type StepAssertion,
} from "@/shared/scripted-steps";
import type { InteractAction, WidgetAssertion } from "@/shared/steps";
import {
  buildComputerUseTools,
  resolveComputerUseToolVersion,
} from "../utils/computer-use-tool";
import { modelSupportsComputerUse } from "../utils/model-capabilities";
import {
  isRenderableMcpAppTool,
  renderMcpAppToolResult,
} from "../utils/mcp-app-render-observation";
import type { MCPJamToolResultEvent } from "../utils/mcpjam-stream-handler.js";
import type { DirectChatTurnToolResultChunk } from "../utils/direct-chat-turn.js";
import type { PrepareAdvertisedTools } from "../utils/advertised-tools";
import {
  isEvalTraceBrowserStepNote,
  type EvalTraceBrowserAction,
  type RunnerBrowserInteractionStep,
  type RunnerWidgetRenderObservation,
} from "@/shared/eval-trace";
import {
  LIVE_FRAME_MAX_BYTES,
  type LiveBrowserFrame,
} from "@/shared/browser-live-frame";
import { logger } from "../utils/logger";
import { targetWaitMs, waitForApp } from "../utils/browser-harness/app-wait";

/** Cap on the number of `ui/message` follow-ups recorded as a per-step artifact
 *  (the *driven* count is bounded separately by `MAX_WIDGET_FOLLOWUP_TURNS`). */
const MAX_FOLLOWUP_ARTIFACTS_PER_STEP = 10;

/**
 * Bound widget `ui/message` follow-up text before it becomes a durable trace
 * artifact: cap the count per step and truncate each string. Keeps a misbehaving
 * widget (one that spams long messages) from bloating the persisted trace. The
 * per-string cap reuses the harness's scripted-text limit.
 */
/** Truncate one follow-up message to the scripted-text limit. Shared by the
 *  artifact bound and the model-driving drain so a single oversized `ui/message`
 *  can neither bloat the persisted trace nor the next LLM request. */
function truncateFollowUpText(text: string): string {
  return text.length > MAX_SCRIPTED_STEP_TEXT_CHARS
    ? text.slice(0, MAX_SCRIPTED_STEP_TEXT_CHARS)
    : text;
}

export function boundFollowUpsForArtifact(
  followUps: readonly string[],
): string[] {
  return followUps
    .slice(0, MAX_FOLLOWUP_ARTIFACTS_PER_STEP)
    .map(truncateFollowUpText);
}

/** Map a scripted step to the closest Computer Use action verb so it shares the
 *  existing `browserInteractionStep.action` enum (no closed-union change). An
 *  `assert` step has no verb — it captures/inspects state, so → `"screenshot"`,
 *  disambiguated by the `assertion` field on the recorded step. */
export function scriptedKindToAction(step: ScriptedStep): EvalTraceBrowserAction {
  switch (step.kind) {
    case "click":
      return step.clickType === "double"
        ? "double_click"
        : step.clickType === "right"
          ? "right_click"
          : "left_click";
    case "type":
      return "type";
    case "key":
      return "key";
    case "scroll":
      return "scroll";
    case "wait":
      return "wait";
    case "assert":
      return "screenshot";
  }
}

/** Human-readable target label for the replay timeline. */
function describeLocator(t: ElementLocator): string {
  if (t.testId) return `testId=${t.testId}`;
  if (t.role)
    return `role=${t.role.role}${t.role.name ? `[name="${t.role.name}"]` : ""}`;
  if (t.text) return `text="${t.text}"`;
  if (t.css) return `css=${t.css}`;
  return "";
}

/**
 * For the step's trace, never its verdict: app tool calls the action made
 * that were still running when the step stopped waiting, or a click the app
 * made no call for, with how long the step waited for one.
 */
function appCallNote(step: ScriptedStep, res: ScriptedStepResult): string | undefined {
  const label = (t: ElementLocator) => (t.role?.name ? JSON.stringify(t.role.name) : describeLocator(t));
  const action =
    step.kind === "click" ? `The click on ${label(step.target)}`
    : step.kind === "type" ? `Typing into ${label(step.target)}`
    : "The step";
  const running = res.appCallsRunning ?? [];
  if (running.length) {
    const names = running.map((call) => JSON.stringify(call.name)).join(", ");
    const ms = Math.max(...running.map((call) => call.elapsedMs));
    return `${action} made app tool call${running.length > 1 ? "s" : ""} ${names}, still running after ${ms} ms`;
  }
  // A call an earlier action made can end during this one: it is not this click's.
  if (step.kind !== "click" || step.target.scope === "host" || !res.ok || res.widgetToolCalls.length > (res.earlierAppCalls ?? 0)) return undefined;
  const wait = res.appCallWaitMs === undefined ? "" : ` within ${res.appCallWaitMs} ms`;
  return `${action} made no app tool call${wait}`;
}

export function describeScriptedStep(step: ScriptedStep): string | undefined {
  if (step.kind === "click" || step.kind === "type")
    return describeLocator(step.target);
  if (step.kind === "key") return `key=${step.key}`;
  if (step.kind === "assert") {
    const a = step.assertion;
    if (a.type === "textVisible") return `text="${a.text}"`;
    if (a.type === "widgetToolCalled") return `tool=${a.toolName}`;
    return describeLocator(a.target);
  }
  return undefined;
}

/**
 * Map a unified-model `InteractAction` onto the legacy `ScriptedStep` the
 * harness already knows how to replay. The two vocabularies are intentionally
 * isomorphic for the action kinds (click/type/key/scroll/wait) — see
 * `shared/steps.ts`. The `assert` `ScriptedStep` kind has no `InteractAction`
 * counterpart (assertions are first-class `assert` steps, never inside
 * `interact`), so this never produces one.
 */
export function interactActionToScriptedStep(
  action: InteractAction,
): ScriptedStep {
  switch (action.kind) {
    case "click":
      return {
        kind: "click",
        target: action.target,
        ...(action.clickType ? { clickType: action.clickType } : {}),
      };
    case "type":
      return { kind: "type", target: action.target, text: action.text };
    case "key":
      return { kind: "key", key: action.key };
    case "scroll":
      return {
        kind: "scroll",
        direction: action.direction,
        ...(action.amount ? { amount: action.amount } : {}),
      };
    case "wait":
      return { kind: "wait", ms: action.ms };
  }
}

/**
 * Map a unified-model `WidgetAssertion` onto the legacy `StepAssertion` the
 * harness evaluates against the live widget DOM. `widgetRendered` is NOT a
 * `WidgetAssertion` (it is a transcript `Predicate`), so it never reaches here.
 */
export function widgetAssertionToStepAssertion(
  assertion: WidgetAssertion,
): StepAssertion {
  switch (assertion.kind) {
    case "textVisible":
      return { type: "textVisible", text: assertion.text };
    case "elementVisible":
      return { type: "elementVisible", target: assertion.target };
    case "elementHidden":
      return { type: "elementHidden", target: assertion.target };
    case "inputValue":
      return {
        type: "inputValue",
        target: assertion.target,
        equals: assertion.equals,
      };
    case "widgetToolCalled":
      return { type: "widgetToolCalled", toolName: assertion.calledToolName };
  }
}

/** Outcome of replaying one unified-model `interact`/widget `assert` step. */
export interface WidgetStepOutcome {
  ok: boolean;
  reason?: string;
  /**
   * Widget→host tool calls the action triggered (e.g. a click that made the
   * widget invoke an MCP tool). The unified executor folds these into the
   * iteration transcript so a "tool was called" check sees widget-initiated
   * calls. Absent/empty ⇒ the action invoked no host tools.
   */
  widgetToolCalls?: WidgetToolCall[];
  /** For the step's trace, never its verdict: a click the app made no tool call for, or a call still running when the step stopped waiting. */
  traceNote?: string;
  /** The step can't run where the App is drawn (a CSS locator on a vendor's page): the case's or the browser's failure, not the App's. */
  code?: "unsupported_on_vendor_page";
}

export interface CreateBrowserSessionContextParams {
  getWorkspacePresentation?: () => HarnessPresentation;
  /** The shared workspace draws the client page, read once at the run's start (`client-page-swarms`). */
  clientPage?: boolean;
  /** The client the client page presents its Apps, as the run resolved it. */
  presentedClient?: ClientPageClient;
  /** Driver model id for model-driven turns (text + MCP tool calls + widget
   *  render). Omitted for model-free sessions (a pinned-tool-call / render-check
   *  iteration). NOTE: this no longer governs Computer Use — see
   *  `enableComputerUse`. The harness renders widgets and records observations
   *  regardless of the driver. */
  model?: string;
  /** Opt IN to Computer Use (the model-facing `computer` + `finish_widget`
   *  tools that let the driver drive a rendered widget by screenshots).
   *  **Default OFF.** Computer Use is non-deterministic/agentic and is reserved
   *  for session simulation; evals are deterministic and never opt in (they use
   *  `Interact` steps for widget interaction). When true AND `model` supports it
   *  (mapped Claude ids resolve offline; others need vision + tool calling per
   *  model-capabilities.ts), the computer tools are advertised. */
  enableComputerUse?: boolean;
  enableViewTools?: boolean;
  yieldNativeTurnOnAppMessage?: boolean;
  callWidgetTool?: McpAppBrowserHarnessOptions["callTool"];
  /**
   * A call the person makes from the client page's own controls: an App
   * entry, a quick action, a settings save or an @-mention search. The person
   * is the one acting, so nothing asks them to approve their own call, as an
   * App's calls may need. Absent, these calls take the App's path.
   */
  callPersonTool?: (serverId: string, name: string, args: Record<string, unknown>) => Promise<unknown>;
  mcpClientManager: MCPClientManager;
  injectOpenAiCompat?: boolean;
  /** Effective capabilities pinned by the selected client profile. */
  hostCapabilities?: Record<string, unknown>;
  blockModelOnlyCalls?: boolean;
  /** A host-side policy, separate from the widget's ui/initialize response. */
  contextDelivery?: boolean;
  /** Log prefix so each surface stays greppable. Defaults to `"evals"`. */
  logScope?: "evals" | "sessionSimulation";
  /** Iteration-level render budget (ms). Applied to the harness when first
   *  launched; used by pinned-tool-call turns that carry a `renderTimeoutMs`
   *  override. Harness default applies when absent. */
  renderTimeoutMs?: number;
  /**
   * Live-view sink, called as each Computer Use action COMPLETES — capture time,
   * not persist time. Artifacts otherwise only leave this context on a drain,
   * which is post-turn: a frame delivered then is a delayed batch, not "watch it
   * click". Absent ⇒ no live channel and no thumbnail work at all.
   *
   * Fire-and-forget by contract: the context never awaits the sink and never
   * lets it fail an action.
   */
  onBrowserAction?: (frame: LiveBrowserFrame) => void;
}

export type { PersonaAppControl };

export interface BrowserSessionContext {
  startWorkspace(options: {
    host?: RunAppCatalogHost;
    servers: readonly { id: string; name: string }[];
    discoverApps: boolean;
    hasClientDecisions?: boolean;
    signal?: AbortSignal;
  }): Promise<void>;
  /** Text-only presentation; never installs another execution owner. */
  setWorkspacePresentation?: (read: () => HarnessPresentation) => void;
  /** Whether the driver model gets the `computer` / `finish_widget` tools. */
  readonly computerUseSupported: boolean;
  /** Anthropic provider-native version for mapped Claude ids, else null.
   *  Null does NOT mean Computer Use is off — see `computerUseSupported`. */
  readonly computerUseVersion: ReturnType<typeof resolveComputerUseToolVersion>;
  /** Wire-format `computer` + `finish_widget`, or `{}` when the driver model
   *  lacks vision/tool-calling. */
  readonly computerWidgetTools: ToolSet;
  readonly viewTools: ToolSet;
  setWidgetToolCallPolicy(call: McpAppBrowserHarnessOptions["callTool"]): void;
  readonly viewToolCalls: Array<{ promptIndex: number; call: ViewToolCallRecord }>;
  /** Collected render observations (promptIndex stamped at push time). */
  readonly widgetRenderObservations: RunnerWidgetRenderObservation[];
  /** Collected Computer Use steps (promptIndex/stepIndex stamped at push time). */
  readonly browserInteractionSteps: RunnerBrowserInteractionStep[];
  /** Advertised-tool gate: hide computer tools until a widget is mounted. */
  readonly prepareAdvertisedTools: PrepareAdvertisedTools | undefined;
  /** Failed widget interaction checks (a failed assertion, or a group whose
   *  widget never rendered). Non-empty ⇒ the runner fails the iteration. */
  readonly scriptedCheckFailures: { toolName: string; reason: string }[];
  /**
   * Take and clear the `ui/message` follow-ups captured since the last drain.
   * The runner replays each as a new user turn after the current prompt's turn
   * (and its widget interactions) complete — the run-side analogue of chat's
   * `onSendFollowUp -> sendMessage`.
   */
  drainFollowUps(signal?: AbortSignal): Promise<string[]>;
  getModelContext(): import("ai").ModelMessage | undefined;
  /** Runner loop bookkeeping: stamp artifacts with the active prompt turn. */
  setActivePromptIndex(promptIndex: number): void;
  /**
   * Stamp subsequently-recorded artifacts (render observations + interaction
   * steps) with the authored `TestStep.id` currently executing, so the replay
   * Steps view can bucket each artifact under its authored step. Pass `null`
   * when no authored step is active (Computer Use / session-simulation paths)
   * so those artifacts stay legacy-shaped. Mirrors `setActivePromptIndex`.
   */
  setActiveAuthoredStepId(stepId: string | null): void;
  /**
   * Set the current turn's per-widget check groups. The render hooks replay a
   * group's steps the moment its widget mounts (model OR pinned). Flushes the
   * previous turn's groups first — any group whose widget never rendered is
   * recorded as a failure (fail-closed: you asserted on a widget that didn't
   * appear).
   */
  setActiveWidgetChecks(checks: ScriptedWidgetCheck[]): void;
  /** Flush the active turn's groups (record unrun groups as failures). Call
   *  after the last turn so a trailing turn's unrun checks still fail closed. */
  flushActiveWidgetChecks(): void;
  /** Engine `onToolCall` hook — caches inputs for the render hook. */
  noteToolCallInput(event: { toolCallId: string; input: unknown }): void;
  /** Engine `onToolResult` hook — renders MCP App results in the harness. */
  handleEngineToolResult(event: MCPJamToolResultEvent): Promise<void>;
  /** Local AI-SDK `traceEvents.onToolResultChunk` hook — same render path,
   *  with the tool input taken from the chunk instead of the call cache. */
  handleDirectToolResultChunk(
    chunk: Pick<
      DirectChatTurnToolResultChunk,
      "toolCallId" | "toolName" | "input" | "output" | "serverId"
    >,
  ): Promise<void>;
  /**
   * Model-free pinned-tool-call render path. Same render+observe pipeline as
   * the model hooks, but a tool with no UI resource records an explicit
   * `no_ui_resource` observation (so a render check fails closed) instead of
   * being silently skipped. Like the model hooks, it also replays any active
   * widget-check group matching the rendered tool.
   */
  renderPinnedToolResult(args: {
    toolCallId: string;
    toolName: string;
    serverId: string;
    toolInput: Record<string, unknown> | undefined;
    output: unknown;
  }): Promise<void>;
  /**
   * The tool that rendered the currently-mounted widget, or `null` when no
   * widget is live. The unified step executor reads this to target an
   * `interact`/widget-`assert` step at "the most-recent widget for `toolName`"
   * and to fail closed when nothing is mounted or the live widget belongs to a
   * different tool. The harness keeps at most one widget mounted, so this is
   * unambiguous by construction.
   */
  readonly mountedWidgetToolName: string | null;
  listPersonaAppControls(): Promise<PersonaAppControl[]>;
  /** `signal` ends the wait for the app's tool calls early, as an agent step's deadline does. */
  clickPersonaAppControl(control: PersonaAppControl, signal?: AbortSignal): Promise<WidgetStepOutcome>;
  /** An agent step's view of `toolName`'s app (the mounted one when omitted), with its fields; `null` when not showing. */
  listAppControls(toolName?: string): Promise<PersonaAppControl[] | null>;
  /** The text of the same app, without its fields' values or protected secrets; `null` when not showing. */
  readAppText(toolName?: string): Promise<string | null>;
  /** Types `text`; the record keeps `shownText`, so a substituted secret stays out of the trace. */
  typeInAppControl(control: PersonaAppControl, text: string, shownText: string, signal?: AbortSignal): Promise<WidgetStepOutcome>;
  /**
   * An agent step's secret values. From now on they are scrubbed from
   * everything this session records or returns, since an app can show or pass
   * on a typed value; once one is typed, it keeps no more screenshots and no
   * video (`browser-session-secrets.ts`). With `sent`, a value goes out
   * unseen, in a saved reply, so it keeps none from now on.
   */
  protectSecrets(secrets: readonly SecretRegistryEntry[], sent?: boolean): void;
  /** `text` with every protected value so far in `{{secret:NAME}}` form, as the records keep it. */
  scrubSecrets(text: string): string;
  /** The same guard, for what a web client's steps and pictures record on the vendor's page. */
  readonly secrets: Pick<SessionSecrets, "noteTyped" | "typed" | "keep" | "scrub">;
  /** Runs the app's tool calls inside an agent step's async context, or as they come with `null`. */
  runAppToolCallsIn(context: (<R>(call: () => R) => R) | null): void;
  /**
   * Replay one unified-model `interact` action against the currently-mounted
   * widget for `toolName`. FAILS CLOSED (`ok: false`) when no widget is mounted
   * or the live widget was rendered by a different tool — the executor records
   * a fail-closed interaction failure that fails the iteration. Records a
   * `browserInteractionStep` exactly like a scripted check step.
   */
  replayInteractStep(
    toolName: string,
    action: InteractAction,
    /** A type action's text as its record shows it, when the action types a secret's value. */
    shownText?: string,
  ): Promise<WidgetStepOutcome>;
  /**
   * Evaluate one unified-model widget `assert` (DOM-level `WidgetAssertion`)
   * against the currently-mounted widget for `toolName`. FAILS CLOSED when no
   * matching widget is mounted. Records a `browserInteractionStep` carrying the
   * assertion verdict.
   */
  evaluateWidgetAssertion(
    toolName: string,
    assertion: WidgetAssertion,
  ): Promise<WidgetStepOutcome>;
  /**
   * Tell the session to KEEP rendered widgets mounted so the unified step
   * executor can drive a later `interact`/`assert` step against them. The
   * executor calls this once with `true` when the case carries any such step.
   */
  setKeepWidgetsMountedForSteps(keep: boolean): void;
  /**
   * Return artifacts appended since the previous drain (both arrays stay
   * intact for end-of-run consumers like `finalizeEvalIteration`). Lets
   * per-turn persisters (the simulation runner) upload incrementally.
   */
  drainNewArtifacts(): {
    observations: RunnerWidgetRenderObservation[];
    steps: RunnerBrowserInteractionStep[];
  };
  /** Start-of-turn hygiene: a widget kept mounted by a previous prompt turn
   *  must not bleed into this one. */
  dismissCarriedWidget(): Promise<void>;
  /**
   * Terminal-artifact hook: finalize and read the iteration's replay `.webm`,
   * or `null` when no browser ran / recording failed. Idempotent + fail-soft
   * (never throws); closes the harness context to flush the video, so a later
   * `dispose()` is a no-op for that part. Call once, just before `dispose()`,
   * from the shared finalize step.
   */
  collectVideo(): Promise<Buffer | null>;
  performClientAction(action: ScriptedClientAction, signal?: AbortSignal): Promise<void>;
  /** Tear down the harness (and Chromium, if launched). Always call. */
  dispose(): Promise<void>;
}

export async function createBrowserSessionContext(
  params: CreateBrowserSessionContextParams,
): Promise<BrowserSessionContext> {
  const { mcpClientManager, injectOpenAiCompat } = params;
  let widgetToolCall = params.callWidgetTool;
  let appCallContext: (<R>(call: () => R) => R) | null = null;
  const secrets = createSessionSecrets();
  const viewToolCalls: Array<{ promptIndex: number; call: ViewToolCallRecord }> = [];
  const scope = params.logScope ?? "evals";
  // Computer Use is OPT-IN (default off) and reserved for session simulation;
  // evals never opt in (they interact deterministically via Interact steps). No
  // opt-in OR no driver model ⇒ no Computer Use; skip the capability probe. The
  // harness still renders widgets and records observations either way.
  const computerUseVersion =
    params.enableComputerUse === true && params.model
      ? resolveComputerUseToolVersion(params.model)
      : null;
  // Capability gate, resolved ONCE at construction so the tool surface is
  // deterministic for the whole session/iteration: mapped Claude ids are
  // eligible offline; anything else needs vision + tool calling per the
  // OpenRouter catalog. Unknown/unreachable → no computer tools (the
  // pre-feature behavior for non-Claude drivers).
  const computerUseSupported =
    params.enableComputerUse === true &&
    params.model != null &&
    (computerUseVersion !== null ||
      (await modelSupportsComputerUse(params.model)));

  // Keep the decision document separate from every app iframe. Saved form
  // values and approval gestures belong to the iteration, not the widget.
  let controlHarness: McpAppBrowserHarness | undefined;
  let controlTail = Promise.resolve();
  let releaseWorkspaceSlot: (() => void) | undefined;
  let disposed = false;
  const widgetHarnessRef: { current: McpAppBrowserHarness | null } = {
    current: null,
  };
  const widgetRenderObservations: RunnerWidgetRenderObservation[] = [];
  const browserInteractionSteps: RunnerBrowserInteractionStep[] = [];
  // `ui/message` follow-ups emitted by widgets during scripted replay, in
  // capture order. Drained by the runner, which replays each as a new model
  // turn (the run-side analogue of chat's `onSendFollowUp -> sendMessage`).
  let readWorkspacePresentation = params.getWorkspacePresentation;
  let workspaceId: string | undefined;
  let runClient: ReturnType<typeof createRunClientSession> | undefined;
  let appParts: RunAppParts | undefined;
  let appCatalog: RunAppCatalog | undefined;
  let workspaceOptions: Parameters<BrowserSessionContext["startWorkspace"]>[0] | undefined;
  let launcherTail = Promise.resolve();
  const launcherInstances = new Map<string, string>();
  const launcherKey = (intent: RunAppOpenIntent) =>
    JSON.stringify([intent.entrypoint, intent.serverId, intent.toolName]);
  // The shown App's own entry would only show it again, and a persona offered
  // it clicks it again and again, so its controls leave that entry out. While
  // settings show in its place, the entry is the way back to it.
  const withoutShownEntry = (harness: McpAppBrowserHarness, shown: string) => ({
    visibleHostAppControl: () => harness.visibleHostAppControl(),
    captureSnapshot: (toolCallId?: string) => harness.captureSnapshot(toolCallId),
    workspaceEntries: () => harness.workspaceEntries().filter(({ intent }) => intent.kind !== "open-app" ||
      appParts?.showing() || launcherInstances.get(launcherKey(intent)) !== shown),
  });
  const retryingServers = new Set<string>();
  const sessionForPage = () => {
    if (!runClient) throw new Error("The run's client page has no session yet.");
    return runClient;
  };
  const presentation = (): HarnessPresentation => ({
    ...readWorkspacePresentation?.(),
    ...(workspaceId && { sharedWorkspace: { id: workspaceId }, appCatalog }),
  });
  /** A call the person makes from the page, under the run's App tool policy, as an App's own calls are. */
  const personCall = (serverId: string, name: string, args: Record<string, unknown>) => widgetToolCall
    ? widgetToolCall(serverId, name, args)
    : mcpClientManager.executeTool(serverId, name, args, {
        request: { signal: workspaceOptions?.signal }, retry: { retries: 0, retryDelayMs: 0 },
      });
  /**
   * On the client page, a call the person makes from its own controls (an App
   * entry, a quick action, settings, an @-mention search) asks no approval,
   * as a client asks none of its user; today's page keeps its path.
   */
  const pageCall = params.clientPage && params.callPersonTool ? params.callPersonTool : personCall;
  const onWorkspaceIntent = async (intent: RunWorkspaceIntent) => {
    const options = workspaceOptions;
    const server = options?.servers.find(({ id }) => id === intent.serverId);
    if (!options?.discoverApps || !server || !appCatalog || disposed) return;
    if (intent.kind === "quick-action" || intent.kind === "settings" || intent.kind === "mention") {
      const parts = appParts;
      if (!parts) throw new Error("This App is unavailable.");
      const run = launcherTail.then(() => {
        if (disposed) throw new Error("The browser session has ended.");
        return parts.run(intent);
      });
      launcherTail = run.then(() => undefined, () => undefined);
      return run;
    }
    if (intent.kind === "open-app") {
      const launch = launcherTail.then(async () => {
        if (disposed || !workspaceId) throw new Error("The browser session has ended.");
        options.signal?.throwIfAborted();
        const row = appCatalog?.servers.find(({ serverId }) => serverId === intent.serverId);
        if (!row?.entries.some((entry) => entry.kind === intent.entrypoint && entry.toolName === intent.toolName && !entry.unopenable)) {
          throw new Error("This App is unavailable.");
        }
        const harness = ensureWidgetHarness();
        const scopeKey = launcherKey(intent);
        const existing = launcherInstances.get(scopeKey);
        if (existing && await harness.showMountedApp(existing)) return;
        if (!harness.hasRetainedAppCapacity()) throw new Error("Close an App before opening another one.");
        const { params, validateResult } = await admitRunApp(mcpClientManager, options.host, workspaceId, intent, options.signal);
        if (disposed) throw new Error("The browser session has ended.");
        options.signal?.throwIfAborted();
        const result = await pageCall(server.id, params.name, params.arguments);
        validateResult(result);
        if (result && typeof result === "object" && "isError" in result && result.isError) {
          throw new Error("The App tool reported an error.");
        }
        options.signal?.throwIfAborted();
        if (disposed) throw new Error("The browser session has ended.");
        const toolCallId = randomUUID();
        await renderIfRenderable({ toolCallId, toolName: params.name, serverId: server.id, toolInput: params.arguments, output: result });
        if (!harness.isWidgetMounted(toolCallId)) throw new Error("This App could not be displayed.");
        launcherInstances.set(scopeKey, toolCallId);
      });
      launcherTail = launch.then(() => undefined, () => undefined);
      return launch;
    }
    if (retryingServers.has(server.id)) return;
    retryingServers.add(server.id);
    try {
      const fresh = await readRunAppCatalog(mcpClientManager, [server], options.host, options.signal, params.clientPage);
      const row = fresh?.servers[0];
      if (row && !disposed) {
        appCatalog.servers = appCatalog.servers.map((item) => item.serverId === server.id ? row : item);
      }
    } finally {
      retryingServers.delete(server.id);
    }
  };
  // Every decision is made here, the shared workspace's too, so nothing on the
  // model's page can decide one. The page shows the conversation, never Apps.
  const ensureControlHarness = () => controlHarness ??= new McpAppBrowserHarness({
    getWorkspacePresentation: () => readWorkspacePresentation?.() ?? {},
    callTool: async () => {
      throw new Error("The client decision page has no widget tools.");
    },
    readResource: async () => {
      throw new Error("The client decision page has no widget resources.");
    },
  });
  const capturedFollowUps: string[] = [];
  const stepIndexByToolCallId = new Map<string, number>();
  // Per-widget accumulator of widget→host tool calls, so a `widgetToolCalled`
  // assert in a LATER unified step sees calls an earlier `interact` step
  // triggered. `runWidgetCheckGroup` keeps this as a group-local `accumulated`;
  // the unified executor replays steps independently, so it persists here.
  const priorWidgetCallsByToolCallId = new Map<string, WidgetToolCall[]>();
  const inputByToolCallId = new Map<string, Record<string, unknown>>();
  let activePromptIndex = 0;
  // Authored `TestStep.id` of the step currently executing (unified step
  // executor stamps this); null on Computer Use / session-simulation paths.
  let activeAuthoredStepId: string | null = null;
  let drainedObservationCount = 0;
  let drainedStepCount = 0;
  // Per-widget interaction checks for the active turn + whether each ran. The
  // render hooks replay a group when its widget mounts; unrun groups flush to
  // `scriptedCheckFailures` (fail-closed). Accumulated across the iteration.
  let activeWidgetChecks: { group: ScriptedWidgetCheck; ran: boolean }[] = [];
  const scriptedCheckFailures: { toolName: string; reason: string }[] = [];
  // The tool + toolCallId that rendered the currently-mounted widget, or null.
  // Updated when a renderable widget mounts (kept mounted), cleared when the
  // carried widget is dismissed. The unified step executor reads this to target
  // `interact` / widget-`assert` steps and to fail closed on a missing or
  // mismatched widget. The harness keeps at most one widget mounted, so a
  // single { toolCallId, toolName } is sufficient (no ambiguity by construction).
  let mountedWidget: { toolCallId: string; toolName: string } | null = null;
  const retainedWidgets = new Map<string, string>();

  function widgetForTool(toolName: string): string | undefined {
    const harness = widgetHarnessRef.current;
    const activeId = harness?.getMountedWidgetId();
    if (!workspaceId) return mountedWidget?.toolName === toolName && activeId === mountedWidget.toolCallId ? activeId : undefined;
    if (!harness) return undefined;
    if (activeId && retainedWidgets.get(activeId) === toolName) return activeId;
    const matches = [...retainedWidgets].filter(([id, name]) => name === toolName && harness.isWidgetMounted(id));
    return matches.length === 1 ? matches[0][0] : undefined;
  }
  // The unified step executor sets this when the case contains `interact` /
  // widget-`assert` steps so a rendered widget is KEPT mounted (independent of
  // Computer Use / legacy widget-check groups) and a later step can drive it.
  let keepWidgetsMountedForSteps = false;

  const flushActiveWidgetChecks = (): void => {
    for (const entry of activeWidgetChecks) {
      if (!entry.ran) {
        scriptedCheckFailures.push({
          toolName: entry.group.toolName,
          reason: `no widget rendered for tool "${entry.group.toolName}"`,
        });
      }
    }
    activeWidgetChecks = [];
  };

  const ensureWidgetHarness = (): McpAppBrowserHarness => {
    if (!widgetHarnessRef.current) {
      widgetHarnessRef.current = new McpAppBrowserHarness({
        enableViewTools: params.enableViewTools,
        // The harness fills the record in when the call ends, so it is
        // scrubbed each time it is read rather than copied as it starts.
        onViewToolCall: (call) => viewToolCalls.push({ promptIndex: activePromptIndex, get call() { return secrets.scrub(call); } }),
        onFollowUp: async (text, signal) => {
          if (signal?.aborted) return;
          const safeText = secrets.scrub(text);
          capturedFollowUps.push(safeText);
        },
        getWorkspacePresentation: presentation,
        onWorkspaceIntent,
        canOpenWorkspaceApps: true,
        ...(params.clientPage && {
          clientPage: clientPageRun({ view: () => sessionForPage().pageView(), dispatch: (intent) => sessionForPage().session.dispatch(intent) }, presentation, params.presentedClient),
          onShowApp: () => appParts?.hide() ?? false,
        }),
        hostCapabilities: params.hostCapabilities,
        blockModelOnlyCalls: params.blockModelOnlyCalls,
        readResource: (sid, resource) => mcpClientManager.readResource(sid, resource),
        callTool: (sid, name, args, isCurrentView, widgetId) => {
          const call = () => widgetToolCall ? widgetToolCall(sid, name, args, isCurrentView, widgetId) : mcpClientManager.executeTool(sid, name, args);
          return appCallContext ? appCallContext(call) : call();
        },
        resolveToolVisibility: (sid, name) =>
          currentAppToolVisibility(mcpClientManager, sid, name),
        viewport: DEFAULT_VIEWPORT,
        // Honor a pinned turn's per-render budget override (mirrors the legacy
        // probe harness construction). Harness default applies when absent.
        ...(params.renderTimeoutMs
          ? { budgets: { renderTimeoutMs: params.renderTimeoutMs } }
          : {}),
      });
    }
    return widgetHarnessRef.current;
  };
  // Map an artifact `ts` to its offset (ms) into the replay video, using the
  // harness's recording-start origin. `undefined` when no recording is active
  // (no Chromium / no video dir) so the field stays absent for legacy runs.
  const videoOffsetFor = (ts: number): number | undefined => {
    const start = widgetHarnessRef.current?.getRecordingStartedAt?.() ?? null;
    return start != null ? Math.max(0, ts - start) : undefined;
  };
  // Eager (cheap) construction when Computer Use is supported so the computer
  // tools can reference the harness; Chromium still launches lazily on the
  // first widget render.
  if (computerUseSupported) ensureWidgetHarness();

  // --- Live view --------------------------------------------------------
  const onBrowserAction = params.onBrowserAction;
  let liveFrameSequence = 0;
  // At most one capture in flight, plus one "latest wanted" slot. See
  // `queueLiveFrame` for why this is a coalescing slot and not a queue.
  let liveFrameInFlight = false;
  let liveFrameNext: {
    step: RunnerBrowserInteractionStep;
    sequence: number;
  } | null = null;

  /**
   * Emit one live frame for a just-completed action. The step's own screenshot is
   * reused when it already fits the live cap (the common small-widget case, so
   * free); otherwise the harness shoots a low-quality JPEG.
   *
   * `sequence` is assigned SYNCHRONOUSLY by the caller below, before any await,
   * so it reflects the order the actions actually happened in rather than the
   * order their thumbnails finished encoding.
   *
   * Containment-only: a live view must never slow or break the action it
   * previews, so nothing here is awaited by the caller and nothing throws.
   */
  const emitLiveFrame = async (
    step: RunnerBrowserInteractionStep,
    sequence: number,
  ): Promise<void> => {
    if (!onBrowserAction) return;
    try {
      let thumbnailBase64: string | undefined;
      let thumbnailMediaType: LiveBrowserFrame["thumbnailMediaType"];
      const captured = step.screenshotBase64;
      // base64 inflates by 4/3, so compare decoded size against the cap.
      if (captured && (captured.length * 3) / 4 <= LIVE_FRAME_MAX_BYTES) {
        thumbnailBase64 = captured;
        thumbnailMediaType = captured.startsWith("/9j/")
          ? "image/jpeg"
          : "image/png";
      } else if (!secrets.typed) {
        // Re-shot from the live page. This CAN show state a later action has
        // already changed — the durable screenshot on the step is the accurate
        // record; a live frame trades exactness for immediacy by design.
        const thumbnail =
          (await widgetHarnessRef.current?.captureLiveThumbnail(
            LIVE_FRAME_MAX_BYTES,
          )) ?? null;
        // A secret can be typed while the capture runs, and its frame show it.
        if (thumbnail && !secrets.typed) {
          thumbnailBase64 = thumbnail;
          thumbnailMediaType = "image/jpeg";
        }
      }
      onBrowserAction({
        sequence,
        promptIndex: step.promptIndex,
        toolCallId: step.toolCallId,
        stepIndex: step.stepIndex,
        action: step.action,
        ...(step.coordinateX !== undefined
          ? { coordinateX: step.coordinateX }
          : {}),
        ...(step.coordinateY !== undefined
          ? { coordinateY: step.coordinateY }
          : {}),
        ...(thumbnailBase64 ? { thumbnailBase64, thumbnailMediaType } : {}),
        ts: step.ts,
      });
    } catch (err) {
      logger.debug(`[${scope}] live frame emit failed`, {
        toolCallId: step.toolCallId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  /**
   * Request a live frame for a just-completed action, COALESCING rather than
   * queueing: at most one capture runs at a time, and while it runs only the
   * newest waiting action is kept — earlier waiters are dropped.
   *
   * Dropping is the right call because the channel is latest-frame-wins end to
   * end (the hub retains one frame per session; the reducer keeps the highest
   * sequence). A queue would preserve every intermediate frame at the cost of
   * showing them late: under a burst of oversized actions, each re-encode would
   * wait for all its predecessors and the viewer would fall progressively
   * further behind the agent. A stale-but-ordered backlog is strictly worse than
   * a current frame, so newer work wins.
   *
   * `sequence` is still assigned synchronously here, so what does get emitted
   * carries its true action order and the reducer's monotonic guard can discard
   * a capture that finishes out of order.
   */
  const queueLiveFrame = (step: RunnerBrowserInteractionStep): void => {
    if (!onBrowserAction) return;
    const sequence = ++liveFrameSequence;
    if (liveFrameInFlight) {
      // Replace, don't append: the pending slot always holds the latest action.
      liveFrameNext = { step, sequence };
      return;
    }
    liveFrameInFlight = true;
    void (async () => {
      let pending: {
        step: RunnerBrowserInteractionStep;
        sequence: number;
      } | null = { step, sequence };
      try {
        while (pending) {
          await emitLiveFrame(pending.step, pending.sequence);
          pending = liveFrameNext;
          liveFrameNext = null;
        }
      } finally {
        liveFrameInFlight = false;
      }
    })();
  };

  const computerWidgetTools: ToolSet = computerUseSupported
    ? buildComputerUseTools({
        // Version only matters for the provider-native form; wire format is
        // version-independent, so non-Claude drivers simply omit it.
        ...(computerUseVersion ? { version: computerUseVersion } : {}),
        harness: ensureWidgetHarness(),
        // The harness keeps at most one widget mounted — it is the single
        // source of truth for the active widget across turns and dismissals.
        getActiveToolCallId: () =>
          widgetHarnessRef.current?.getMountedWidgetId() ?? null,
        viewport: DEFAULT_VIEWPORT,
        // Hosted paths serialize tool defs to flat JSON for the Convex
        // `/stream` request; the provider-native factory can't ride that wire.
        wireFormat: true,
        trackAppFollowUps: params.yieldNativeTurnOnAppMessage,
        // One browserInteractionStep per executeAction. The screenshot stays
        // base64 here; the persisters upload it (finalizeEvalIteration for
        // evals, the per-turn artifact write for synthetic sessions).
        onAction: (result, { toolCallId }) => {
          const stepIndex = (stepIndexByToolCallId.get(toolCallId) ?? -1) + 1;
          stepIndexByToolCallId.set(toolCallId, stepIndex);
          // The harness types `note` as an open string; the backend union is
          // closed and rejects the whole turn on an unknown literal. Narrow
          // through the guard — keep the step, drop an unrecognized note.
          let note: RunnerBrowserInteractionStep["note"];
          if (result.note !== undefined) {
            if (isEvalTraceBrowserStepNote(result.note)) {
              note = result.note;
            } else {
              logger.warn(`[${scope}] dropping unknown browser-step note`, {
                note: result.note,
                toolCallId,
              });
            }
          }
          // Same video-relative stamp the scripted path applies (see
          // `replayWidgetScriptedStep`). Computer Use is the SWARM mode, and
          // without this the replay filmstrip has no way to seek the `.webm`
          // to the frame a click produced.
          const ts = Date.now();
          const videoOffsetMs = videoOffsetFor(ts);
          const step = secrets.keep<RunnerBrowserInteractionStep>({
            ...(result.pluginWorkspace ? { pluginWorkspace: result.pluginWorkspace } : {}),
            toolCallId,
            stepIndex,
            promptIndex: activePromptIndex,
            ...(activeAuthoredStepId
              ? { authoredStepId: activeAuthoredStepId }
              : {}),
            ...(videoOffsetMs !== undefined ? { videoOffsetMs } : {}),
            action: result.action.action,
            actor: "model",
            coordinateX: result.action.coordinate?.[0],
            coordinateY: result.action.coordinate?.[1],
            text: result.action.text,
            scrollDirection: result.action.scrollDirection,
            scrollAmount: result.action.scrollAmount,
            duration: result.action.duration,
            screenshotBase64: result.screenshotBase64,
            widgetToolCalls: result.widgetToolCalls,
            elapsedMs: result.elapsedMs,
            ...(note ? { note } : {}),
            ts,
          });
          browserInteractionSteps.push(step);
          // Capture time, not persist time — the whole point of the live
          // channel. Not awaited: `onAction` is on the tool-call path. The
          // sequence number is taken here, synchronously, so it orders by action
          // rather than by whichever thumbnail finishes encoding first.
          queueLiveFrame(step);
        },
      })
    : {};

  // Gate Computer Use tools on the harness's live mount — the SAME source
  // `getActiveToolCallId` reads — so the model only sees `computer` /
  // `finish_widget` when an action can actually target a widget.
  const viewTools = params.enableViewTools
    ? secrets.scrubResults(buildWidgetToolVerbs(
        ensureWidgetHarness,
        params.yieldNativeTurnOnAppMessage,
      ))
    : {};
  const prepareAdvertisedTools: PrepareAdvertisedTools | undefined = params.enableViewTools
    ? async ({ defaultToolNames }) => {
        const harness = widgetHarnessRef.current;
        if (harness?.getMountedWidgetId()) await harness.viewTools.list();
        return defaultToolNames.filter(name => WIDGET_TOOL_VERBS.includes(name)
          ? Boolean(harness?.viewTools.available)
          : name === "computer" || name === "finish_widget"
            ? computerUseSupported && Boolean(harness?.getMountedWidgetId()) : true);
      }
    : computerUseSupported ? ({ defaultToolNames }) => widgetHarnessRef.current?.getMountedWidgetId()
      ? defaultToolNames : defaultToolNames.filter(name => name !== "computer" && name !== "finish_widget") : undefined;

  /**
   * Replay one widget-check group against the just-mounted widget. Pushes a
   * `browserInteractionStep` per step (source: "scripted"), accumulates
   * widget→host tool calls so a `widgetToolCalled` assertion sees earlier
   * steps' calls, stops at the first failure, and records a failure into
   * `scriptedCheckFailures` (the runner's verdict gate reads it).
   */
  const runWidgetCheckGroup = async (
    toolCallId: string,
    toolName: string,
    steps: ScriptedStep[],
  ): Promise<void> => {
    const harness = widgetHarnessRef.current;
    if (!harness) return;
    const accumulated: WidgetToolCall[] = [];
    for (const step of steps) {
      const res = await harness.runScriptedStep({
        toolCallId,
        step,
        priorWidgetToolCalls: accumulated,
        widgetCheck: true,
      });
      if (res.widgetToolCalls.length) accumulated.push(...res.widgetToolCalls);
      const followUps = secrets.scrub(res.followUps);
      const stepIndex = (stepIndexByToolCallId.get(toolCallId) ?? -1) + 1;
      stepIndexByToolCallId.set(toolCallId, stepIndex);
      let note: RunnerBrowserInteractionStep["note"];
      if (res.note !== undefined && isEvalTraceBrowserStepNote(res.note)) {
        note = res.note;
      }
      const locatorLabel = describeScriptedStep(step);
      browserInteractionSteps.push(secrets.keep<RunnerBrowserInteractionStep>({
        ...(res.pluginWorkspace ? { pluginWorkspace: res.pluginWorkspace } : {}),
        toolCallId,
        stepIndex,
        promptIndex: activePromptIndex,
        ...(activeAuthoredStepId
          ? { authoredStepId: activeAuthoredStepId }
          : {}),
        action: scriptedKindToAction(step),
        source: "scripted",
        actor: "scripted",
        ...(locatorLabel ? { locatorLabel } : {}),
        ...(step.kind === "type" ? { text: step.text } : {}),
        ...(step.kind === "assert"
          ? {
              assertion: {
                type: step.assertion.type,
                passed: res.ok,
                ...(res.reason ? { reason: res.reason } : {}),
              },
            }
          : {}),
        ok: res.ok,
        screenshotBase64: res.screenshotBase64,
        widgetToolCalls: res.widgetToolCalls,
        ...(followUps?.length
          ? { followUps: boundFollowUpsForArtifact(followUps) }
          : {}),
        elapsedMs: res.elapsedMs,
        ...(note ? { note } : {}),
        ts: Date.now(),
      }));
      // Stop at the first failure: later steps usually depend on it, so
      // cascading failures add noise. The first reason is the actionable one.
      if (!res.ok) {
        scriptedCheckFailures.push({
          toolName,
          reason: secrets.scrub(res.reason) ?? `scripted step "${step.kind}" failed`,
        });
        return;
      }
    }
  };

  /**
   * Replay ONE step (a unified-model `interact` action or widget `assert`)
   * against the live widget and return its outcome. Records a single
   * `browserInteractionStep` (source: "scripted") exactly like
   * `runWidgetCheckGroup` does per step, so the replay timeline / Browser tab
   * stays uniform. Unlike `runWidgetCheckGroup`, the verdict is RETURNED (not
   * pushed onto `scriptedCheckFailures`) — the unified executor owns the
   * per-step assertion record and the iteration verdict.
   */
  const replayWidgetScriptedStep = async (
    toolCallId: string,
    step: ScriptedStep,
    personaTarget?: RunnerBrowserInteractionStep["target"],
    shownText?: string,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<WidgetStepOutcome> => {
    const harness = widgetHarnessRef.current;
    if (!harness) {
      return { ok: false, reason: "no rendered widget" };
    }
    const priorWidgetToolCalls =
      priorWidgetCallsByToolCallId.get(toolCallId) ?? [];
    // Before the action: a live frame captured while the field fills could
    // show the value.
    if (step.kind === "type" && shownText !== undefined && shownText !== step.text) secrets.noteTyped();
    const res = await harness.runScriptedStep({
      toolCallId,
      step,
      priorWidgetToolCalls,
      ...(timeoutMs !== undefined && { timeoutMs }),
      ...(signal && { signal }),
    });
    if (res.widgetToolCalls.length) {
      priorWidgetCallsByToolCallId.set(toolCallId, [
        ...priorWidgetToolCalls,
        ...res.widgetToolCalls,
      ]);
    }
    const followUps = secrets.scrub(res.followUps);
    const widgetToolCalls = secrets.scrub(res.widgetToolCalls);
    const reason = secrets.scrub(res.reason);
    const traceNote = secrets.scrub(appCallNote(step, res));
    const stepIndex = (stepIndexByToolCallId.get(toolCallId) ?? -1) + 1;
    stepIndexByToolCallId.set(toolCallId, stepIndex);
    let note: RunnerBrowserInteractionStep["note"];
    if (res.note !== undefined && isEvalTraceBrowserStepNote(res.note)) {
      note = res.note;
    }
    const locatorLabel = describeScriptedStep(step);
    const ts = Date.now();
    const videoOffsetMs = videoOffsetFor(ts);
    // Scrubbed whole: a clicked control's name or a failed check's reason can
    // show a typed secret as well as a tool call can.
    const recorded = secrets.keep<RunnerBrowserInteractionStep>({
      ...(res.pluginWorkspace ? { pluginWorkspace: res.pluginWorkspace } : {}),
      toolCallId,
      stepIndex,
      promptIndex: activePromptIndex,
      ...(activeAuthoredStepId ? { authoredStepId: activeAuthoredStepId } : {}),
      ...(videoOffsetMs !== undefined ? { videoOffsetMs } : {}),
      action: scriptedKindToAction(step),
      source: "scripted",
      actor: personaTarget ? "persona" : "scripted",
      ...(personaTarget ? { target: personaTarget } : {}),
      ...(locatorLabel ? { locatorLabel } : {}),
      ...(step.kind === "type" ? { text: shownText ?? step.text } : {}),
      ...(step.kind === "assert"
        ? {
            assertion: {
              type: step.assertion.type,
              passed: res.ok,
              ...(reason ? { reason } : {}),
            },
          }
        : {}),
      ok: res.ok,
      screenshotBase64: res.screenshotBase64,
      widgetToolCalls,
      ...(followUps.length
        ? { followUps: boundFollowUpsForArtifact(followUps) }
        : {}),
      elapsedMs: res.elapsedMs,
      ...(note ? { note } : {}),
      ts,
    });
    browserInteractionSteps.push(recorded);
    if (personaTarget) queueLiveFrame(recorded);
    return {
      ok: res.ok,
      ...(reason ? { reason } : {}),
      ...(widgetToolCalls.length ? { widgetToolCalls } : {}),
      ...(traceNote ? { traceNote } : {}),
    };
  };

  /** Shared render path: read the widget resource, mount it in the harness,
   *  record the observation, then replay any matching widget-check group while
   *  the widget is mounted. Containment contract: never throws.
   *
   *  `recordNonRenderable` flips the behavior for a tool that declares no UI
   *  resource: the model path silently skips it (a model calling a non-UI tool
   *  shouldn't manufacture a render observation), but a pinned render check
   *  MUST record an explicit `no_ui_resource` observation so `widgetRendered`
   *  fails closed with a clear status instead of an empty scope. */
  const renderIfRenderable = async (args: {
    toolCallId: string;
    toolName: string;
    serverId: string;
    toolInput: Record<string, unknown> | undefined;
    output: unknown;
    recordNonRenderable?: boolean;
  }): Promise<void> => {
    const meta = mcpClientManager.getAllToolsMetadata(args.serverId)?.[
      args.toolName
    ];
    // A widget-check group targeting this tool: run it after the render, and
    // keep the widget mounted (independent of Computer Use) so the steps can
    // drive it. Marks the group as run for unrun-group fail-closed tracking.
    const checkEntry = activeWidgetChecks.find(
      (e) => e.group.toolName === args.toolName,
    );
    if (!isRenderableMcpAppTool(meta)) {
      if (args.recordNonRenderable) {
        widgetRenderObservations.push({
          toolCallId: args.toolCallId,
          toolName: args.toolName,
          serverId: args.serverId,
          status: "no_ui_resource",
          elapsedMs: 0,
          ts: Date.now(),
          promptIndex: activePromptIndex,
          ...(activeAuthoredStepId
            ? { authoredStepId: activeAuthoredStepId }
            : {}),
        });
      }
      return;
    }
    try {
      const obs = await renderMcpAppToolResult({
        toolCallId: args.toolCallId,
        toolName: args.toolName,
        serverId: args.serverId,
        toolMetadata: meta,
        toolInput: args.toolInput,
        output: args.output,
        mcpClientManager,
        injectOpenAiCompat,
        harness: ensureWidgetHarness(),
        // Retain when the driver model can drive it (Computer Use), when a
        // widget-check group needs to run against it, OR when the unified step
        // executor has pending `interact`/`assert` steps for this case.
        keepMounted:
          !!workspaceId || params.enableViewTools || computerUseSupported || !!checkEntry || keepWidgetsMountedForSteps,
      });
      // Keep render-time follow-ups out of the observation; the host binding
      // has already admitted them to the session queue.
      const renderObs = { ...obs };
      delete renderObs.followUps;
      widgetRenderObservations.push(secrets.keep({
        ...renderObs,
        promptIndex: activePromptIndex,
        ...(activeAuthoredStepId
          ? { authoredStepId: activeAuthoredStepId }
          : {}),
      }));
      // Track the live widget for unified `interact`/`assert` targeting. Only a
      // successfully-rendered, kept-mounted widget is drivable; otherwise leave
      // `mountedWidget` so a later interact/assert fails closed.
      if (workspaceId && obs.status === "rendered") {
        for (const id of retainedWidgets.keys()) {
          if (!widgetHarnessRef.current?.isWidgetMounted(id)) retainedWidgets.delete(id);
        }
        if (widgetHarnessRef.current?.isWidgetMounted(args.toolCallId)) retainedWidgets.set(args.toolCallId, args.toolName);
      } else if (
        obs.status === "rendered" &&
        (computerUseSupported || !!checkEntry || keepWidgetsMountedForSteps)
      ) {
        mountedWidget = {
          toolCallId: args.toolCallId,
          toolName: args.toolName,
        };
      }
      logger.debug(`[${scope}] widget render observation`, {
        toolName: args.toolName,
        status: obs.status,
      });
      if (checkEntry) {
        if (checkEntry.ran) {
          // v1 invariant: a tool renders at most one widget per turn. A second
          // matching render can't be targeted by the toolName key, so fail
          // closed rather than silently re-run against the first render.
          scriptedCheckFailures.push({
            toolName: args.toolName,
            reason: `multiple widgets for tool "${args.toolName}" in one turn are not supported yet`,
          });
        } else {
          checkEntry.ran = true;
          if (obs.status === "rendered") {
            await runWidgetCheckGroup(
              args.toolCallId,
              args.toolName,
              checkEntry.group.steps,
            );
          } else {
            scriptedCheckFailures.push({
              toolName: args.toolName,
              reason: `widget for "${args.toolName}" did not render (${obs.status})`,
            });
          }
        }
      }
    } catch (err) {
      // The run stops rather than show its Apps another way.
      if (err instanceof ClientPageSetupError) throw err;
      logger.warn(`[${scope}] widget render failed`, {
        toolName: args.toolName,
        error: err instanceof Error ? err.message : String(err),
      });
      if (checkEntry && !checkEntry.ran) {
        checkEntry.ran = true;
        scriptedCheckFailures.push({
          toolName: args.toolName,
          reason: `widget render failed for "${args.toolName}"`,
        });
      }
    }
  };

  // A server that asks the person to sign in gets the client's sign-in card on the run's page.
  const noteSignIn = async (call: RunToolResult) => {
    const signIn = params.clientPage && workspaceOptions && await runSignIn(call, mcpClientManager, workspaceOptions);
    if (signIn) runClient?.askSignIn(signIn);
  };

  const handleEngineToolResult = async (
    event: MCPJamToolResultEvent,
  ): Promise<void> => {
    const { toolCallId, toolName, serverId } = event;
    // Feed the real tool-call args to the widget shim so the engine-path
    // render matches what the local runners (and post-turn snapshot
    // capture) inject. The entry is consumed here — once the call's result
    // has arrived nothing reads it again, so release it on every exit path
    // to keep the cache bounded over long sessions (CodeRabbit, PR 2610).
    const toolInput = inputByToolCallId.get(toolCallId);
    inputByToolCallId.delete(toolCallId);
    if (!serverId || !toolName) return;
    await noteSignIn({ toolCallId, toolName, serverId, result: event.rawResult ?? event.output });
    if (event.isError) return;
    await renderIfRenderable({
      toolCallId,
      toolName,
      serverId,
      toolInput,
      // `rawResult` is the unscrubbed implementation result; `output` on the
      // event is the LLM-facing view with `_meta` / `structuredContent`
      // scrubbed, which would starve the widget shim of its data.
      output: event.rawResult ?? event.output,
    });
  };

  const handleDirectToolResultChunk = async (
    chunk: Pick<
      DirectChatTurnToolResultChunk,
      "toolCallId" | "toolName" | "input" | "output" | "serverId"
    >,
  ): Promise<void> => {
    if (!chunk.serverId) return;
    await noteSignIn({ toolCallId: chunk.toolCallId, toolName: chunk.toolName, serverId: chunk.serverId, result: chunk.output });
    await renderIfRenderable({
      toolCallId: chunk.toolCallId,
      toolName: chunk.toolName,
      serverId: chunk.serverId,
      // The chunk carries the already-normalized tool input inline.
      toolInput: chunk.input,
      output: chunk.output,
    });
  };

  return {
    setWorkspacePresentation(read) {
      readWorkspacePresentation = read;
    },
    computerUseSupported,
    computerUseVersion,
    computerWidgetTools,
    viewTools,
    viewToolCalls,
    setWidgetToolCallPolicy(call) { widgetToolCall = call; },
    widgetRenderObservations,
    browserInteractionSteps,
    prepareAdvertisedTools,
    scriptedCheckFailures,
    getModelContext() {
      if (params.contextDelivery === false) return undefined;
      return secrets.scrub(pluginModelContextMessage(
        widgetHarnessRef.current?.getModelContexts() ?? [],
      ));
    },
    async drainFollowUps(signal?: AbortSignal): Promise<string[]> {
      const receiptsCompleted = await widgetHarnessRef.current?.waitForFollowUpReceipts(signal);
      if (receiptsCompleted === false) {
        capturedFollowUps.splice(0);
        return [];
      }
      // Truncate each message before it drives a model turn. The driven COUNT
      // is bounded downstream by MAX_WIDGET_FOLLOWUP_TURNS; this caps a single
      // oversized `ui/message` from bloating the next LLM request.
      return capturedFollowUps.splice(0).map(truncateFollowUpText);
    },
    setActivePromptIndex(promptIndex: number): void {
      activePromptIndex = promptIndex;
    },
    setActiveAuthoredStepId(stepId: string | null): void {
      activeAuthoredStepId = stepId;
    },
    setActiveWidgetChecks(checks: ScriptedWidgetCheck[]): void {
      // Flush the previous turn's groups first (unrun ⇒ failure), then arm
      // this turn's.
      flushActiveWidgetChecks();
      activeWidgetChecks = checks.map((group) => ({ group, ran: false }));
    },
    flushActiveWidgetChecks,
    noteToolCallInput(event: { toolCallId: string; input: unknown }): void {
      if (
        event.input &&
        typeof event.input === "object" &&
        !Array.isArray(event.input)
      ) {
        inputByToolCallId.set(
          event.toolCallId,
          event.input as Record<string, unknown>,
        );
      }
    },
    handleEngineToolResult,
    handleDirectToolResultChunk,
    renderPinnedToolResult(args) {
      return renderIfRenderable({ ...args, recordNonRenderable: true });
    },
    setKeepWidgetsMountedForSteps(keep: boolean): void {
      keepWidgetsMountedForSteps = keep;
    },
    get mountedWidgetToolName(): string | null {
      // Only report the live widget when the harness still has it mounted —
      // guards against a stale `mountedWidget` after an external dismiss.
      const liveId = widgetHarnessRef.current?.getMountedWidgetId() ?? null;
      if (workspaceId) return liveId ? retainedWidgets.get(liveId) ?? null : null;
      if (!mountedWidget) return null;
      return liveId === mountedWidget.toolCallId
        ? mountedWidget.toolName
        : null;
    },
    async listPersonaAppControls(): Promise<PersonaAppControl[]> {
      const harness = widgetHarnessRef.current;
      const toolCallId = harness?.getMountedWidgetId();
      if (harness && toolCallId) return readAppControls(withoutShownEntry(harness, toolCallId), toolCallId);
      // With no App showing, the persona can still open one from the sidebar.
      return harness && workspaceId ? entryControls(harness, workspaceId) : [];
    },
    async listAppControls(toolName) {
      const harness = widgetHarnessRef.current;
      const toolCallId = toolName ? widgetForTool(toolName) : harness?.getMountedWidgetId();
      if (harness && toolCallId) return readAppControls(withoutShownEntry(harness, toolCallId), toolCallId, true);
      // An agent step that names no App can open one from the sidebar.
      const entries = harness && workspaceId && !toolName ? entryControls(harness, workspaceId) : [];
      return entries.length ? entries : null;
    },
    async readAppText(toolName) {
      const harness = widgetHarnessRef.current;
      const toolCallId = toolName ? widgetForTool(toolName) : harness?.getMountedWidgetId();
      return harness && toolCallId ? readAppScreenText(harness, toolCallId, secrets.scrub) : null;
    },
    typeInAppControl({ toolCallId, role, name }, text, shownText, signal) {
      const step: ScriptedStep = { kind: "type", target: { role: { role, name, exact: true } }, text };
      return replayWidgetScriptedStep(toolCallId, step, { role, name }, shownText, undefined, signal);
    },
    protectSecrets(values, sent) {
      secrets.protect(values);
      if (sent) secrets.noteTyped();
    },
    scrubSecrets: (text) => secrets.scrub(text),
    secrets,
    runAppToolCallsIn(context) {
      appCallContext = context;
    },
    async clickPersonaAppControl({ toolCallId, role, name, scope }: PersonaAppControl, signal) {
      const hostTarget = scope ? { scope } : {};
      return replayWidgetScriptedStep(
        toolCallId,
        { kind: "click", target: { ...hostTarget, role: { role, name, exact: true } } },
        { ...hostTarget, role, name },
        undefined,
        undefined,
        signal,
      );
    },
    async replayInteractStep(
      toolName: string,
      action: InteractAction,
      shownText?: string,
    ): Promise<WidgetStepOutcome> {
      const harness = widgetHarnessRef.current;
      const step = interactActionToScriptedStep(action);
      // A host step on a sidebar entry opens an App, so it waits for none.
      const { app: toolCallId, waitedMs } = harness && workspaceId && workspaceEntryFor(harness.workspaceEntries(), step)
        ? { app: harness.getMountedWidgetId() ?? workspaceId, waitedMs: 0 }
        : await waitForApp(() => widgetForTool(toolName));
      if (!toolCallId) {
        return {
          ok: false,
          reason: !workspaceId && mountedWidget
            ? `no mounted widget for tool "${toolName}" (live widget is "${mountedWidget.toolName}")`
            : `no mounted widget for tool "${toolName}"`,
        };
      }
      return replayWidgetScriptedStep(
        toolCallId,
        step,
        undefined,
        shownText,
        targetWaitMs(waitedMs),
      );
    },
    async evaluateWidgetAssertion(
      toolName: string,
      assertion: WidgetAssertion,
    ): Promise<WidgetStepOutcome> {
      const toolCallId = widgetForTool(toolName);
      if (!toolCallId) {
        return {
          ok: false,
          reason: !workspaceId && mountedWidget
            ? `no mounted widget for tool "${toolName}" (live widget is "${mountedWidget.toolName}")`
            : `no mounted widget for tool "${toolName}"`,
        };
      }
      return replayWidgetScriptedStep(toolCallId, {
        kind: "assert",
        assertion: widgetAssertionToStepAssertion(assertion),
      });
    },
    drainNewArtifacts() {
      const observations = widgetRenderObservations.slice(
        drainedObservationCount,
      );
      const steps = browserInteractionSteps.slice(drainedStepCount);
      drainedObservationCount = widgetRenderObservations.length;
      drainedStepCount = browserInteractionSteps.length;
      return { observations, steps };
    },
    async dismissCarriedWidget(): Promise<void> {
      if (workspaceId) return;
      const carriedWidgetId =
        widgetHarnessRef.current?.getMountedWidgetId() ?? null;
      if (carriedWidgetId && params.enableViewTools) {
        try {
          if ((await widgetHarnessRef.current!.viewTools.list())?.tools.length)
            return;
        } catch (error) {
          if (!(error instanceof ViewReplacedError)) throw error;
          logger.debug(
            `[${scope}] deferred carried widget cleanup after view replacement`,
          );
          return;
        }
      }
      if (carriedWidgetId) {
        await widgetHarnessRef.current!.dismissWidget(carriedWidgetId);
      }
      mountedWidget = null;
    },
    async collectVideo(): Promise<Buffer | null> {
      const video = (await widgetHarnessRef.current?.collectVideo()) ?? null;
      // The video may show a typed secret, so it is closed and dropped.
      return secrets.typed ? null : video;
    },
    async startWorkspace(options) {
      options.signal?.throwIfAborted();
      if (disposed) throw new Error("The browser session has ended.");
      workspaceOptions = options;
      workspaceId ??= randomUUID();
      if (params.clientPage) appParts ??= createRunAppParts({
        manager: mcpClientManager, host: options.host, catalog: () => appCatalog, call: pageCall, signal: options.signal,
        // A quick action whose tool has an App shows it, as opening one does.
        show: (serverId, toolName) => {
          const meta = mcpClientManager.getAllToolsMetadata(serverId)?.[toolName];
          if (isRenderableMcpAppTool(meta) && !ensureWidgetHarness().hasRetainedAppCapacity()) {
            throw new Error("Close an App before opening another one.");
          }
          return (toolInput, output) => renderIfRenderable({ toolCallId: randomUUID(), toolName, serverId, toolInput, output });
        },
      });
      if (!runClient) {
        runClient = createRunClientSession({
          sessionId: workspaceId,
          host: options.host,
          surface: scope === "sessionSimulation" ? "swarms" : "evals",
          presentation,
          openApps: () => {
            const apps = widgetHarnessRef.current?.openApps() ?? [];
            return appParts ? appParts.tabs(apps) : apps;
          },
          // The client page's sidebar, side panel and tabs act through the run's own launcher.
          ...(params.clientPage && { workspace: {
            open: async (intent) => { await onWorkspaceIntent(intent); await ensureWidgetHarness().showWorkspace(); },
            select: async (id) => {
              if (appParts?.select(id)) await ensureWidgetHarness().showWorkspace();
              else await ensureWidgetHarness().showMountedApp(id);
            },
            close: async (id) => {
              if (appParts?.close(id)) await ensureWidgetHarness().showWorkspace();
              else await ensureWidgetHarness().dismissWidget(id);
            },
          } }),
          perform: (action, signal) => ensureControlHarness().performClientAction(action, signal),
          ended: () => disposed,
        });
        // A pending decision shows, drawn inert, on the model's page.
        if (params.clientPage) runClient.session.subscribe(() => {
          void widgetHarnessRef.current?.showClientPage().catch((error: unknown) =>
            logger.warn(`[${scope}] client page update failed`, { errorName: error instanceof Error ? error.name : typeof error }));
        });
      }
      if (options.discoverApps && mcpClientManager) {
        appCatalog = await readRunAppCatalog(mcpClientManager, options.servers, options.host, options.signal, params.clientPage);
      }
      const hasApps = appCatalog?.servers.some((server) => server.entries.length > 0 || server.failed);
      if (!hasApps && !options.hasClientDecisions) return;
      releaseWorkspaceSlot ??= await acquireRunWorkspaceSlot(options.signal);
      try {
        options.signal?.throwIfAborted();
        if (disposed) {
          releaseWorkspaceSlot();
          throw new Error("The browser session has ended.");
        }
        await ensureWidgetHarness().showWorkspace();
      } catch (error) {
        options.signal?.throwIfAborted();
        if (!(error instanceof ChromiumNotInstalledError)) throw error;
        // A workspace preview is optional. A later decision still has to
        // render successfully before its tool or answer can be released.
      }
    },
    performClientAction(action, signal) {
      const pending = controlTail.then(async () => {
        signal?.throwIfAborted();
        if (disposed) throw new Error("The browser session has ended.");
        if (runClient) await runClient.drive(action, signal);
        else await ensureControlHarness().performClientAction(action, signal);
      });
      // A failed decision must not prevent the next queued request from running.
      controlTail = pending.then(() => undefined, () => undefined);
      return pending;
    },
    async dispose(): Promise<void> {
      disposed = true;
      try {
        const results = await Promise.allSettled([
          widgetHarnessRef.current?.dispose(),
          controlHarness?.dispose(),
        ]);
        const failure = results.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
      } finally {
        releaseWorkspaceSlot?.();
      }
      if (widgetRenderObservations.length > 0) {
        logger.debug(`[${scope}] widget render observations`, {
          count: widgetRenderObservations.length,
          statuses: widgetRenderObservations.map((o) => o.status),
        });
      }
    },
  };
}
