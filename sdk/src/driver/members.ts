/**
 * Python coverage of every public member of the classes that `exports.list`
 * classifies `python`. The `satisfies` clauses fail typecheck when one of
 * these classes gains a public member that isn't listed here, or loses one
 * that is; `npm run exports:check` checks that each `python` class has a
 * table. Values use the same vocabulary as `exports.list`.
 */
import type { EvalReportingError } from "../errors.js";
import type { SuiteFileRunError } from "../suite-file-run/errors.js";
import type { EvalSuite } from "../EvalSuite.js";
import type { EvalTest } from "../EvalTest.js";
import type { HostRunner } from "../HostRunner.js";
import type { MCPClientManager } from "../mcp-client-manager/MCPClientManager.js";
import type { PromptResult } from "../PromptResult.js";
import type { MCPConformanceTest } from "../mcp-conformance/runner.js";
import type { MCPConformanceSuite } from "../mcp-conformance/suite.js";
import type { OAuthConformanceTest } from "../oauth-conformance/runner.js";
import type { OAuthConformanceSuite } from "../oauth-conformance/suite.js";
import type { MCPAppsConformanceTest } from "../apps-conformance/runner.js";
import type { MCPAppsConformanceSuite } from "../apps-conformance/suite.js";
import type { MCPTasksConformanceTest } from "../tasks-conformance/runner.js";
import type { EventsCoordinator } from "../events/coordinator.js";
import type { MemoryEventInbox } from "../events/memory-inbox.js";
import type { EventsPushRuntime } from "../events/push.js";
import type { MCPEventsWireError } from "../mcp-client-manager/events-ext-guards.js";

export type Classification =
  "python" | "app-internal" | `deferred ${string}` | `not-applicable ${string}`;

type Classified<T> = { readonly [K in keyof T]-?: Classification };
type Statics<C> = Classified<Omit<C, "prototype">>;

const PYTHON = "python";
const DEFERRED = "deferred PS-1";
const UNDOCUMENTED = "not-applicable undocumented";
const AI_SDK = "not-applicable Vercel AI SDK tool objects";

const JS_ERROR = "not-applicable JavaScript Error internals";
const ENGINE_CODE =
  "not-applicable shadowed by DriverError.code; read engine_code";

export const memberClassifications = {
  MCPConformanceTest: {
    instance: { run: PYTHON } satisfies Classified<MCPConformanceTest>,
    static: {} satisfies Statics<typeof MCPConformanceTest>,
  },
  MCPConformanceSuite: {
    instance: { run: PYTHON } satisfies Classified<MCPConformanceSuite>,
    static: {} satisfies Statics<typeof MCPConformanceSuite>,
  },
  OAuthConformanceTest: {
    instance: { run: PYTHON } satisfies Classified<OAuthConformanceTest>,
    static: {} satisfies Statics<typeof OAuthConformanceTest>,
  },
  OAuthConformanceSuite: {
    instance: { run: PYTHON } satisfies Classified<OAuthConformanceSuite>,
    static: {} satisfies Statics<typeof OAuthConformanceSuite>,
  },
  MCPAppsConformanceTest: {
    instance: { run: PYTHON } satisfies Classified<MCPAppsConformanceTest>,
    static: {} satisfies Statics<typeof MCPAppsConformanceTest>,
  },
  MCPAppsConformanceSuite: {
    instance: { run: PYTHON } satisfies Classified<MCPAppsConformanceSuite>,
    static: {} satisfies Statics<typeof MCPAppsConformanceSuite>,
  },
  MCPTasksConformanceTest: {
    instance: {
      run: PYTHON,
      runStep: "app-internal",
    } satisfies Classified<MCPTasksConformanceTest>,
    static: {} satisfies Statics<typeof MCPTasksConformanceTest>,
  },
  EventsCoordinator: {
    instance: { step: PYTHON } satisfies Classified<EventsCoordinator>,
    static: {} satisfies Statics<typeof EventsCoordinator>,
  },
  EventsPushRuntime: {
    instance: {
      close: PYTHON,
      openStreamCount: PYTHON,
      start: PYTHON,
    } satisfies Classified<EventsPushRuntime>,
    static: {} satisfies Statics<typeof EventsPushRuntime>,
  },
  // The docs show `read`; the rest is the coordinator's and receiver's port.
  MemoryEventInbox: {
    instance: {
      ackDispatch: UNDOCUMENTED,
      allocateSlot: UNDOCUMENTED,
      append: UNDOCUMENTED,
      callbackUrlFor: UNDOCUMENTED,
      findAllocation: UNDOCUMENTED,
      getSecret: UNDOCUMENTED,
      inboxId: UNDOCUMENTED,
      pendingDispatch: UNDOCUMENTED,
      read: PYTHON,
      receive: UNDOCUMENTED,
      reconcile: UNDOCUMENTED,
      rejections: UNDOCUMENTED,
      remove: UNDOCUMENTED,
      retirePrevious: UNDOCUMENTED,
      rotate: UNDOCUMENTED,
      slotState: UNDOCUMENTED,
      subscribe: UNDOCUMENTED,
      unbind: UNDOCUMENTED,
    } satisfies Classified<MemoryEventInbox>,
    static: {} satisfies Statics<typeof MemoryEventInbox>,
  },
  MCPEventsWireError: {
    instance: {
      cause: JS_ERROR,
      handshakeObserved: PYTHON,
      message: PYTHON,
      method: PYTHON,
      name: PYTHON,
      serverId: PYTHON,
      stack: JS_ERROR,
    } satisfies Classified<MCPEventsWireError>,
    static: {
      captureStackTrace: JS_ERROR,
      prepareStackTrace: JS_ERROR,
      stackTraceLimit: JS_ERROR,
    } satisfies Statics<typeof MCPEventsWireError>,
  },
  SuiteFileRunError: {
    instance: {
      category: PYTHON,
      cause: JS_ERROR,
      code: ENGINE_CODE,
      details: PYTHON,
      message: PYTHON,
      name: PYTHON,
      partialResult: PYTHON,
      phase: PYTHON,
      stack: JS_ERROR,
    } satisfies Classified<SuiteFileRunError>,
    static: {
      captureStackTrace: JS_ERROR,
      prepareStackTrace: JS_ERROR,
      stackTraceLimit: JS_ERROR,
    } satisfies Statics<typeof SuiteFileRunError>,
  },
  EvalReportingError: {
    instance: {
      attemptCount: PYTHON,
      cause: JS_ERROR,
      // Python's DriverError.code is the driver protocol's code; the engine's
      // code arrives in `.data["code"]`.
      code: ENGINE_CODE,
      endpoint: PYTHON,
      isBillingLimitReached: PYTHON,
      isReportingBackendIncompatible: PYTHON,
      message: PYTHON,
      name: PYTHON,
      stack: JS_ERROR,
      statusCode: PYTHON,
    } satisfies Classified<EvalReportingError>,
    static: {
      captureStackTrace: JS_ERROR,
      prepareStackTrace: JS_ERROR,
      stackTraceLimit: JS_ERROR,
    } satisfies Statics<typeof EvalReportingError>,
  },
  EvalSuite: {
    instance: {
      accuracy: PYTHON,
      add: PYTHON,
      averageTokenUse: PYTHON,
      falsePositiveRate: PYTHON,
      get: PYTHON,
      getAll: PYTHON,
      getLastReport: UNDOCUMENTED,
      getName: PYTHON,
      getReportingReceipt: UNDOCUMENTED,
      getResults: PYTHON,
      getSelectionManifest: UNDOCUMENTED,
      precision: PYTHON,
      recall: PYTHON,
      run: PYTHON,
      runWithClient: PYTHON,
      size: PYTHON,
      subset: UNDOCUMENTED,
      truePositiveRate: PYTHON,
      unexpectedToolCallRate: PYTHON,
    } satisfies Classified<EvalSuite>,
    static: {} satisfies Statics<typeof EvalSuite>,
  },
  EvalTest: {
    instance: {
      accuracy: PYTHON,
      averageTokenUse: PYTHON,
      clone: UNDOCUMENTED,
      falsePositiveRate: PYTHON,
      getAllIterations: PYTHON,
      getConfig: PYTHON,
      getEvaluationConfigSnapshot: UNDOCUMENTED,
      getFailedIterations: PYTHON,
      getFailureReport: PYTHON,
      getId: UNDOCUMENTED,
      getLastReport: UNDOCUMENTED,
      getName: PYTHON,
      getReportingReceipt: UNDOCUMENTED,
      getResults: PYTHON,
      getSuccessfulIterations: PYTHON,
      precision: PYTHON,
      recall: PYTHON,
      run: PYTHON,
      setDefaultEvaluators: UNDOCUMENTED,
      setDefaultMatchOptions: UNDOCUMENTED,
      truePositiveRate: PYTHON,
      unexpectedToolCallRate: PYTHON,
    } satisfies Classified<EvalTest>,
    static: {} satisfies Statics<typeof EvalTest>,
  },
  HostRunner: {
    instance: {
      getApiKey: UNDOCUMENTED,
      getHostPolicy: UNDOCUMENTED,
      // A driver-built runner has no `host` until Host crosses the driver.
      getHostSnapshot: DEFERRED,
      getLastResult: UNDOCUMENTED,
      getMaxSteps: UNDOCUMENTED,
      getModel: UNDOCUMENTED,
      getParsedModel: UNDOCUMENTED,
      getParsedProvider: UNDOCUMENTED,
      getPromptHistory: UNDOCUMENTED,
      getReasoningEffort: PYTHON,
      getServerReplayConfigs: PYTHON,
      getSystemPrompt: UNDOCUMENTED,
      getTemperature: UNDOCUMENTED,
      getTools: UNDOCUMENTED,
      resetPromptHistory: UNDOCUMENTED,
      run: PYTHON,
      setSystemPrompt: UNDOCUMENTED,
      setTemperature: UNDOCUMENTED,
      toolsCalled: UNDOCUMENTED,
      withOptions: PYTHON,
    } satisfies Classified<HostRunner>,
    static: {
      mock: UNDOCUMENTED,
    } satisfies Statics<typeof HostRunner>,
  },
  MCPClientManager: {
    instance: {
      addNotificationHandler: UNDOCUMENTED,
      assertMrtrToolOutputSchema: UNDOCUMENTED,
      cancelTask: UNDOCUMENTED,
      cancelTaskExt: UNDOCUMENTED,
      clearElicitationCallback: UNDOCUMENTED,
      clearElicitationHandler: UNDOCUMENTED,
      clearMrtrInputCollector: PYTHON,
      connectToServer: PYTHON,
      describeMcpCallTarget: "app-internal",
      disconnectAllServers: PYTHON,
      disconnectServer: PYTHON,
      ensureEventsSupport: PYTHON,
      ensureManagedClient: UNDOCUMENTED,
      ensureSkillsSupport: UNDOCUMENTED,
      ensureTasksSupport: UNDOCUMENTED,
      executeTool: PYTHON,
      getAdvertisedClientCapabilities: UNDOCUMENTED,
      getAllToolAnnotations: UNDOCUMENTED,
      getAllToolsMetadata: UNDOCUMENTED,
      getCapturedEventsCapability: UNDOCUMENTED,
      getCapturedToolDeclarations: UNDOCUMENTED,
      getClient: UNDOCUMENTED,
      getConnectionStatus: UNDOCUMENTED,
      getEventsSupport: UNDOCUMENTED,
      getInitializationInfo: UNDOCUMENTED,
      getLoggingMechanism: UNDOCUMENTED,
      getManagedClient: UNDOCUMENTED,
      getNegotiatedProtocolVersion: UNDOCUMENTED,
      getPendingElicitations: UNDOCUMENTED,
      getPrompt: PYTHON,
      getServerCapabilities: UNDOCUMENTED,
      getServerConfig: UNDOCUMENTED,
      getServerReplayConfigs: PYTHON,
      getServerSkill: UNDOCUMENTED,
      getServerSkillResult: UNDOCUMENTED,
      getServerSummaries: UNDOCUMENTED,
      getSessionIdByServer: UNDOCUMENTED,
      getSkillsSupport: UNDOCUMENTED,
      getTask: UNDOCUMENTED,
      getTaskExt: UNDOCUMENTED,
      getTaskResult: UNDOCUMENTED,
      getTasksSupport: UNDOCUMENTED,
      getTasksWire: UNDOCUMENTED,
      getToolMetadata: UNDOCUMENTED,
      getToolSecuritySchemes: UNDOCUMENTED,
      getTools: PYTHON,
      getToolsForAiSdk: AI_SDK,
      getToolsForAiSdkByServer: AI_SDK,
      hasCachedToolAnnotations: UNDOCUMENTED,
      hasServer: UNDOCUMENTED,
      listPrompts: PYTHON,
      listResourceTemplates: UNDOCUMENTED,
      listResources: PYTHON,
      listServerEvents: PYTHON,
      listServerSkills: UNDOCUMENTED,
      listServers: PYTHON,
      listTasks: UNDOCUMENTED,
      listTools: PYTHON,
      listenWithTasksDeclaration: UNDOCUMENTED,
      mrtrToolParamHeaders: UNDOCUMENTED,
      mrtrToolParamHeadersAfterMismatch: UNDOCUMENTED,
      onLogMessage: UNDOCUMENTED,
      onPromptListChanged: UNDOCUMENTED,
      onResourceListChanged: UNDOCUMENTED,
      onResourceUpdated: UNDOCUMENTED,
      onTaskStatusChanged: UNDOCUMENTED,
      openEventsStream: UNDOCUMENTED,
      pingServer: PYTHON,
      pollServerEvents: PYTHON,
      probeServerEvents: UNDOCUMENTED,
      readResource: PYTHON,
      readServerResourceDirectory: UNDOCUMENTED,
      removeNotificationHandler: UNDOCUMENTED,
      removeServer: UNDOCUMENTED,
      respondToElicitation: UNDOCUMENTED,
      restrictToolCalls: UNDOCUMENTED,
      setElicitationCallback: UNDOCUMENTED,
      setElicitationHandler: UNDOCUMENTED,
      setLoggingLevel: UNDOCUMENTED,
      setMrtrInputCollector: PYTHON,
      setPerRequestLogLevel: UNDOCUMENTED,
      subscribeResource: UNDOCUMENTED,
      subscribeServerEvents: PYTHON,
      supportsTaskDeclaredListen: UNDOCUMENTED,
      supportsTasksCancel: UNDOCUMENTED,
      supportsTasksForToolCalls: UNDOCUMENTED,
      supportsTasksList: UNDOCUMENTED,
      unsubscribeResource: UNDOCUMENTED,
      unsubscribeServerEvents: PYTHON,
      updateTask: UNDOCUMENTED,
      watchEventsCatalog: UNDOCUMENTED,
    } satisfies Classified<MCPClientManager>,
    static: {} satisfies Statics<typeof MCPClientManager>,
  },
  PromptResult: {
    instance: {
      e2eLatencyMs: PYTHON,
      formatTrace: UNDOCUMENTED,
      getAssistantMessages: PYTHON,
      getError: PYTHON,
      getLatency: PYTHON,
      getMalformedToolCalls: UNDOCUMENTED,
      getMessages: PYTHON,
      getModel: UNDOCUMENTED,
      getPrompt: PYTHON,
      getProvider: UNDOCUMENTED,
      getSpans: UNDOCUMENTED,
      getToolArguments: PYTHON,
      getToolCalls: PYTHON,
      getToolMessages: PYTHON,
      getUsage: PYTHON,
      getUserMessages: PYTHON,
      getWidgetSnapshots: PYTHON,
      hasError: PYTHON,
      hasToolCall: PYTHON,
      inputTokens: PYTHON,
      llmLatencyMs: PYTHON,
      mcpLatencyMs: PYTHON,
      outputTokens: PYTHON,
      prompt: PYTHON,
      recordedContext: UNDOCUMENTED,
      text: PYTHON,
      toEvalResult: PYTHON,
      toolsCalled: PYTHON,
      totalTokens: PYTHON,
    } satisfies Classified<PromptResult>,
    static: {
      error: PYTHON,
      from: UNDOCUMENTED,
    } satisfies Statics<typeof PromptResult>,
  },
};
