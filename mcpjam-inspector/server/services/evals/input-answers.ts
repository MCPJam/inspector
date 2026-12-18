import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { HostedElicitationRequestEvent } from "@/shared/hosted-elicitation";
import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  inputAnswerResult,
  matchInputAnswer,
  UNNAMED_SECRET,
  type InputAnswer,
} from "@mcpjam/sdk/contract";
import type {
  ElicitationCallback,
  ElicitationCallbackRequest,
  MrtrInputCollector,
  TaskInputHandlers,
} from "@mcpjam/sdk";
import type { InputExchange } from "../../../shared/eval-input-exchange.js";
import {
  createConvexEvidenceTransport,
  type HarnessEvidenceTransport,
} from "../../utils/harness/harness-evidence-client.js";
import { ErrorCode, WebRouteError } from "../../routes/web/errors.js";
import { createSecretScrubber, type SecretScrubber } from "@/shared/secret-scrubber";
import { substituteSecrets } from "../../utils/secrets/secret-placeholders.js";
import { activeAgentStepDecider, type AgentStepDecider } from "./agent-step/decisions.js";
import { currentClientDecisionLog, type ClientDecisionLog } from "./client-decisions.js";
import type {
  AnsweredPluginForms,
  answeredPluginForms,
  PluginFormAnswerer,
  PluginFormQuestion,
} from "../plugin-host/form-setup.js";
import { pluginFormReplyRefusal, SavedReplyRefusedError } from "./plugin-form-reply.js";

/**
 * What an eval answers when a server asks a question: one pure resolver over a
 * case's `inputAnswers`, registered as the elicitation callback (revisions
 * before 2026-07-28), as the multi-round-trip collector (2026-07-28) and as
 * the task input handler, so the three agree. A question no reply fits is
 * declined and the exchange says no reply was set.
 */

/** The tool call a question belongs to, and where to record the exchange. */
export interface ToolCallScope {
  tool: string;
  serverId?: string;
  orderedAnswers?: boolean;
  record?: (exchange: InputExchange) => void;
  /** Its result as returned, for a pinned call, which grades it and scrubs what it shows. */
  raw?: true;
  /** A reply that couldn't answer its OpenAI form, which was not sent. */
  onReplyRefused?: (message: string) => void;
}

const toolCallScope = new AsyncLocalStorage<ToolCallScope>();
type PresentQuestion = (request: HostedElicitationRequestEvent, reply: Reply) => Promise<void>;

const questionPresenterScope = new AsyncLocalStorage<PresentQuestion | undefined>();

export function withQuestionPresenter<T>(present: PresentQuestion | undefined, run: () => T): T {
  return questionPresenterScope.run(present, run);
}

const resolverScope = new AsyncLocalStorage<InputAnswerResolver | undefined>();

type SecretValues = ReadonlyMap<string, string>;
const replySecretsScope = new AsyncLocalStorage<SecretValues | undefined>();

/** The project secrets a case's replies name, read before it ran, for the questions asked while `run` runs. */
export function withReplySecrets<T>(values: SecretValues | undefined, run: () => T): T {
  return replySecretsScope.run(values, run);
}

const scrubbers = new WeakMap<SecretValues, SecretScrubber | null>();

/** `value` with `values` in `{{secret:NAME}}` form, as a run records them. */
function scrubSecretValues<T>(values: SecretValues | undefined, value: T): T {
  if (!values?.size) return value;
  let scrubber = scrubbers.get(values);
  if (scrubber === undefined) {
    scrubber = createSecretScrubber(
      [...values].map(([name, secret]) => ({ name, value: secret })),
      { replacement: (name) => `{{secret:${name}}}` },
    );
    scrubbers.set(values, scrubber);
  }
  return scrubber ? scrubber.scrubDeep(value) : value;
}

/**
 * `value` as the run shows and records it, without the values of the
 * project secrets the case's replies and typing name: a server sent one can
 * echo it in what it returns.
 */
export function scrubCaseSecrets<T>(value: T): T {
  return scrubSecretValues(replySecretsScope.getStore(), value);
}

export function withInputAnswerResolverScope<T>(
  resolver: InputAnswerResolver | undefined,
  run: () => T,
): T {
  return resolverScope.run(resolver, run);
}

export function withToolCallScope<T>(scope: ToolCallScope, run: () => T | Promise<T>): Promise<T> {
  const resolver = resolverScope.getStore();
  // A server sent a saved reply's secret can echo it, so the model and the trace get its placeholder.
  return toolCallScope.run(scope, async () => {
    const result = await (resolver ? resolver.withToolCall(scope, run) : run());
    return scope.raw ? result : scrubCaseSecrets(result);
  });
}

export interface InputAnswerResolver {
  /** The replies, in the order the case lists them. */
  readonly answers: readonly InputAnswer[];
  /** Every exchange so far, in order. */
  readonly exchanges: readonly InputExchange[];
  /** Revisions before 2026-07-28: the callback the connection registers. */
  readonly elicitationCallback: ElicitationCallback;
  /** 2026-07-28: the collector for one server's `input_required` results,
   *  reading OpenAI forms through `forms` when the connection takes them. */
  collectorFor(
    serverId: string,
    forms?: Pick<AnsweredPluginForms, "formOf">,
  ): MrtrInputCollector;
  /** OpenAI forms on the legacy wire (`openai/elicitation/create`). */
  readonly answerPluginForm: PluginFormAnswerer;
  /** Tasks: the same answers, for the task driver's input slot. */
  readonly taskHandlers: TaskInputHandlers;
  /** Names the connection's servers once they are authorized, so a reply can fit on `server`. */
  useServerNames(names: Record<string, string>): void;
  withToolCall<T>(scope: ToolCallScope, run: () => T | Promise<T>): Promise<T>;
}

export interface InputAnswerResolverOptions {
  answers: readonly InputAnswer[];
  /** The server's name as the suite names it, from the connection's server id. */
  serverName?: (serverId: string) => string | undefined;
}

type Reply = ReturnType<typeof inputAnswerResult>;

/**
 * A saved reply with its `{{secret:NAME}}` values filled in, or `undefined`
 * when one can't be: unnamed, or not read for this run. A reply that names
 * none is returned as it is.
 */
function withReplySecretValues(reply: Reply, values: SecretValues | undefined): Reply | undefined {
  const content = reply.content;
  if (!content || !JSON.stringify(content).includes("{{secret:")) return reply;
  let unfilled = false;
  const fill = (text: string) => {
    const filled = text.includes(UNNAMED_SECRET) ? null : substituteSecrets(text, values ?? new Map());
    if (filled === null) unfilled = true;
    return filled ?? text;
  };
  const filled = Object.fromEntries(Object.entries(content).map(([field, value]) =>
    [field, typeof value === "string" ? fill(value) : Array.isArray(value) ? value.map(fill) : value]));
  return unfilled ? undefined : { ...reply, content: filled };
}

export function createInputAnswerResolver(
  options: InputAnswerResolverOptions,
): InputAnswerResolver {
  const exchanges: InputExchange[] = [];
  let names: Record<string, string> = {};
  const activeCalls = new Map<
    ToolCallScope,
    {
      present?: PresentQuestion;
      decisions?: ClientDecisionLog;
      secrets?: SecretValues;
      agent?: AgentStepDecider;
    }
  >();
  const nextAnswerIndex = new WeakMap<ToolCallScope, number>();
  const seenSecrets = new Set<SecretValues | undefined>();

  function activeCallFor(serverId: string | undefined): ToolCallScope | undefined {
    // A persistent transport can deliver a legacy request outside the call's
    // async chain. Only attribute it if the connection identifies one caller.
    const matching = [...activeCalls.keys()].filter((call) => call.serverId === serverId);
    return matching.length === 1 ? matching[0] : undefined;
  }

  async function answer(question: {
    serverId?: string;
    message: string;
    mode?: "form" | "url";
    tool?: string;
    schema?: unknown;
    /** An OpenAI form: the reply must fit it before it is sent. */
    pluginForm?: Pick<PluginFormQuestion, "plan">;
  }): Promise<Reply> {
    const scope = toolCallScope.getStore() ?? activeCallFor(question.serverId);
    // Held with the call when the question arrived outside its async chain.
    const call = scope ? activeCalls.get(scope) : undefined;
    const secrets = call?.secrets ?? replySecretsScope.getStore();
    // A server can echo a value a saved reply sent it in its next question,
    // so what is shown, decided on or recorded is scrubbed, of every call's
    // secrets, as the question may be tied to none; matching reads it as asked.
    const shown = [...seenSecrets, replySecretsScope.getStore()].reduce((seen, values) => scrubSecretValues(values, seen),
      { message: question.message, schema: question.schema });
    const server =
      question.serverId !== undefined
        ? (names[question.serverId] ??
          options.serverName?.(question.serverId) ??
          question.serverId)
        : undefined;
    const tool = question.tool ?? scope?.tool;
    const start = scope?.orderedAnswers ? nextAnswerIndex.get(scope) ?? 0 : 0;
    const match = question.mode === "url" ? undefined : matchInputAnswer(options.answers.slice(start), {
      ...(server !== undefined && { server }),
      ...(tool !== undefined && { tool }),
      message: question.message,
    });
    const matched = match && { answer: match.answer, index: start + match.index };
    if (matched && scope?.orderedAnswers) nextAnswerIndex.set(scope, matched.index + 1);
    // A question no saved reply fits goes to the agent step running now, if any.
    const agent = matched || question.mode === "url" ? undefined : activeAgentStepDecider() ?? call?.agent;
    const askedAt = Date.now();
    // What the run records and shows keeps a secret's placeholder; only the
    // server is sent its value, and never a placeholder in its place.
    const saved = inputAnswerResult(matched?.answer);
    const filled = agent ? undefined : withReplySecretValues(saved, secrets);
    const unfilled = !agent && !filled;
    const shownReply = agent
      ? await agent.answer({
          ...(question.serverId !== undefined && { serverId: question.serverId }),
          ...(tool !== undefined && { toolName: tool }),
          message: shown.message,
          schema: shown.schema,
        })
      : unfilled ? inputAnswerResult(undefined) : saved;
    const reply = filled ?? shownReply;
    const present = scope ? call?.present : questionPresenterScope.getStore();
    if (present && question.mode !== "url" && question.serverId) {
      await present({
        kind: "request",
        rendezvousId: randomUUID(),
        serverId: question.serverId,
        serverName: server,
        mode: "form",
        message: shown.message,
        requestedSchema: shown.schema,
        expiresAt: Date.now() + 30_000,
      }, shownReply);
    }
    // Checked as sent, so a filled secret counts; named as saved.
    const refused = question.pluginForm
      ? pluginFormReplyRefusal(
          { message: shown.message, plan: question.pluginForm.plan },
          reply,
        )
      : undefined;
    const exchange: InputExchange = {
      kind: "question",
      ...(server !== undefined && { server }),
      ...(tool !== undefined && { tool }),
      message: shown.message,
      mode: question.mode ?? "form",
      action: shownReply.action,
      ...(shownReply.content !== undefined && { content: shownReply.content }),
      ...(matched && { replyIndex: matched.index }),
      ...(agent && { byAgent: true }),
      ...(unfilled && { note: "declined, its saved reply has a secret this run can't fill in" }),
      ...(refused && { note: "not sent, the reply doesn't fit the form" }),
      ...(!matched && {
        note: question.mode === "url"
          ? "declined, URL questions are unsupported in evals"
          : agent
            ? "no reply was set, so the agent step decided"
            : "declined, no reply was set for this question",
      }),
    };
    exchanges.push(exchange);
    scope?.record?.(exchange);
    // The iteration's decisions channel.
    (call?.decisions ?? currentClientDecisionLog())?.question(exchange, Date.now() - askedAt);
    if (refused) {
      scope?.onReplyRefused?.(refused);
      throw new SavedReplyRefusedError(refused);
    }
    return reply;
  }

  const elicitationCallback: ElicitationCallback = (
    request: ElicitationCallbackRequest,
  ) =>
    answer({
      serverId: request.serverId,
      message: request.message,
      mode: request.mode ?? "form",
      schema: request.schema,
    });

  return {
    answers: options.answers,
    exchanges,
    elicitationCallback,
    async withToolCall(scope, run) {
      seenSecrets.add(replySecretsScope.getStore());
      activeCalls.set(scope, {
        present: questionPresenterScope.getStore(),
        decisions: currentClientDecisionLog(),
        secrets: replySecretsScope.getStore(),
        agent: activeAgentStepDecider(),
      });
      try {
        return await run();
      } finally {
        activeCalls.delete(scope);
      }
    },
    answerPluginForm: (question) =>
      answer({
        serverId: question.serverId,
        message: question.message,
        mode: "form",
        schema: question.schema,
        pluginForm: question,
      }),
    collectorFor:
      (serverId, forms) =>
      async ({ state, inputRequests }) => {
        const tool =
          state.method === "tools/call" &&
          typeof state.originalParams.name === "string"
            ? state.originalParams.name
            : undefined;
        const responses: Record<string, Reply> = {};
        for (const [key, request] of Object.entries(inputRequests)) {
          const params = (request.params ?? {}) as Record<string, unknown>;
          const pluginForm = params.mode === "url" ? undefined : forms?.formOf(serverId, params);
          responses[key] = await answer({
            serverId,
            message: typeof params.message === "string" ? params.message : "",
            mode: params.mode === "url" ? "url" : "form",
            schema: pluginForm ? pluginForm.schema : params.requestedSchema,
            tool,
            ...(pluginForm && { pluginForm }),
          });
        }
        return responses;
      },
    useServerNames: (next) => {
      names = { ...names, ...next };
    },
    taskHandlers: {
      elicitation: async (params, ctx) =>
        answer({
          serverId: ctx.serverId,
          message: typeof params.message === "string" ? params.message : "",
          mode: params.mode === "url" ? "url" : "form",
          schema: params.requestedSchema,
        }),
    },
  };
}

const resolvers = new WeakMap<object, InputAnswerResolver>();

/** Remembers which resolver a connection was built with, for the runner's task seam. */
export function registerInputAnswerResolver(
  manager: MCPClientManager,
  resolver: InputAnswerResolver,
): void {
  resolvers.set(manager, resolver);
}

export function inputAnswerResolverOf(
  manager: MCPClientManager,
): InputAnswerResolver | undefined {
  return resolvers.get(manager);
}

const getCase = makeFunctionReference<
  "query",
  { testCaseId: string },
  { inputAnswers?: InputAnswer[]; steps?: unknown } | null
>("testSuites:getTestCase");

async function loadCase(
  convex: Pick<ConvexHttpClient, "query">,
  target: { suiteId?: unknown; testCaseId?: unknown },
): Promise<{ inputAnswers?: InputAnswer[]; steps?: unknown } | null> {
  if (typeof target.testCaseId !== "string" || !target.testCaseId) return null;
  try {
    return await convex.query(getCase, { testCaseId: target.testCaseId });
  } catch (error) {
    if (/Could not find public function/i.test(String(error))) return null;
    throw new WebRouteError(
      503,
      ErrorCode.INTERNAL_ERROR,
      "MCPJam couldn't load the replies saved on this case. Try the run again.",
    );
  }
}

export async function loadInputAnswers(
  convex: Pick<ConvexHttpClient, "query">,
  target: { suiteId?: unknown; testCaseId?: unknown },
): Promise<readonly InputAnswer[]> {
  return (await loadCase(convex, target))?.inputAnswers ?? [];
}

const stepsOf = (value: unknown): unknown[] | undefined =>
  value && typeof value === "object" && "steps" in value && Array.isArray(value.steps) && value.steps.length
    ? value.steps
    : undefined;

/**
 * The resolver a directly launched case connects with: one for its saved
 * replies, and one with none for a case with an agent step, which answers
 * the questions no reply fits, as a suite run does. A quick run's unsaved
 * steps (`testCaseOverrides`) are read in place of the saved case's.
 */
export async function inputAnswerResolverFor(
  convex: Pick<ConvexHttpClient, "query">,
  target: { suiteId?: unknown; testCaseId?: unknown; testCaseOverrides?: unknown },
): Promise<InputAnswerResolver | undefined> {
  const saved = await loadCase(convex, target);
  const answers = saved?.inputAnswers ?? [];
  const steps = stepsOf(target.testCaseOverrides) ?? stepsOf(saved);
  const agentStep = steps?.some((step) => step && typeof step === "object" && "kind" in step && step.kind === "agent");
  return answers.length || agentStep ? createInputAnswerResolver({ answers }) : undefined;
}

/** The OpenAI form setup a reply connection takes, when its run allows it. */
type ReplyPluginForms = { host: Parameters<typeof answeredPluginForms>[0]["host"] };
type ReopenConnection = (
  resolver: InputAnswerResolver,
  serverIds: readonly string[],
  pluginForms?: ReplyPluginForms,
) => Promise<MCPClientManager>;

const caseConnections = new WeakMap<MCPClientManager, ReopenConnection>();

export function registerInputAnswerConnection(
  manager: MCPClientManager,
  reopen: ReopenConnection,
): void {
  caseConnections.set(manager, reopen);
}

export async function openInputAnswerConnection(
  base: MCPClientManager,
  answers: readonly InputAnswer[],
  serverIds: readonly string[] = base.listServers(),
  pluginForms?: ReplyPluginForms,
): Promise<MCPClientManager> {
  const reopen = caseConnections.get(base);
  if (!reopen) throw new Error("This eval connection cannot answer the case's saved questions.");
  return reopen(createInputAnswerResolver({ answers }), serverIds, pluginForms);
}

const PINNED_TTL_MS = 60_000;
const PINNED_MAX_ENTRIES = 200;
const pinned = new Map<string, { at: number; answers: InputAnswer[] }>();

/**
 * The replies pinned on one harness iteration, for the proxy, which builds its
 * connection on every request and must declare the capability each time. The
 * token stays as it was; the replies are read from the backend by the run and
 * iteration the token names, and kept a minute because they never change once
 * an iteration exists.
 */
export async function loadPinnedInputAnswers(
  scope: { runId: string; iterationId: string; proxyToken?: string; serverId?: string },
  transport: HarnessEvidenceTransport = createConvexEvidenceTransport(),
  now: () => number = Date.now,
): Promise<InputAnswer[]> {
  const key = `${scope.runId}:${scope.iterationId}`;
  const hit = pinned.get(key);
  if (hit && now() - hit.at < PINNED_TTL_MS) return hit.answers;
  const response = await transport("input-answers", scope, {});
  if (response.status === 404) return [];
  const answers = (response.body as { inputAnswers?: unknown } | null)
    ?.inputAnswers;
  if (response.status !== 200 || !Array.isArray(answers)) {
    throw new Error(
      "MCPJam couldn't load the replies saved on this case, so the tool call didn't run. Try the run again.",
    );
  }
  if (pinned.size >= PINNED_MAX_ENTRIES) {
    pinned.delete(pinned.keys().next().value as string);
  }
  pinned.set(key, { at: now(), answers: answers as InputAnswer[] });
  return answers as InputAnswer[];
}
