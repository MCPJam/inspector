import { namesTasksExtension, errorCode } from "./metadata.js";
import { isTasksToolCheck, taskCheckUsesInput } from "./types.js";
import { canDeclareTasksExtension } from "../mcp-client-manager/task-input-driver.js";

import type { RpcLogEvent, RpcLogger } from "../mcp-client-manager/index.js";
import { createDefaultRpcLogger } from "../mcp-client-manager/transport-utils.js";

import { MCP_TASKS_EXTENSION_ID } from "../mcp-client-manager/tasks-dispatch.js";

import { withTasksClient } from "./client-lifecycle.js";
import {
  AUTHORIZATION_REQUIRED_MESSAGE,
  isAuthorizationRefusal,
} from "../conformance-authorization.js";
import {
  extractAuthChallenge,
  getNumericStatus,
} from "../mcp-client-manager/errors.js";
import {
  credentialsFromServerConfig,
  loginRequiredDetails,
} from "../conformance-login.js";
import { needsSetupDetails, noTaskCreatedCopy } from "../conformance-input.js";
import { badToolArgsMessage, checkToolArgs } from "../conformance-tool-args.js";

import {
  buildConformanceProfileStamp,
  conformanceProfile,
  partitionByProfile,
} from "../conformance-profile.js";
import {
  MCP_TASKS_CHECK_IDS,
  type MCPTasksCheckId,
  type MCPTasksCheckResult,
  type MCPTasksConformanceResult,
  type MCPTasksPassedAdvice,
  type MCPTasksReadinessWarning,
  type MCPTasksUncheckedAdvice,
} from "./types.js";

import {
  isRecord,
  errorMessage,
  passed,
  failed,
  notApplicable,
  couldNotRun,
  summarizeChecks,
  buildSummary,
  decideOutcome,
  toolTaskSupport,
  resolveProbeTool,
  type ProbeToolResolution,
} from "./metadata.js";
import { validateCreateTaskShape } from "./shapes.js";
import {
  MISSING_REQUIRED_CLIENT_CAPABILITY,
  OBSOLETE_MISSING_REQUIRED_CLIENT_CAPABILITY,
  RawTaskResponse,
  readRawTaskResponse,
  findToolCallResult,
  isDeclaredNonTaskResult,
  describeUndiscriminatedTask,
  rejectedOnWrongStatus,
  InputRequiredLeg,
} from "./evidence.js";
import { TaskOperations } from "./task-operations.js";
import {
  InputRequiredResultLeg,
  answersNeedPin,
  serverConfigForAnswers,
  taskInputAnswersFor,
} from "./input-required-result.js";
import {
  serverConfigForToolCallAnswers,
  toolCallAnswersFor,
  toolCallAnswersGap,
} from "./tool-call-answers.js";
import { notApplicableOnPinnedVersion } from "./extension-only-checks.js";
import { runReadChecks } from "./read-checks.js";
import { runMutationChecks } from "./mutation-checks.js";
import { listenCheckApplies } from "./listen-stream-check.js";
import {
  CREATED_TASK_READABLE_ID,
  createdTaskReadableResult,
  readCreatedTask,
} from "./created-task-readable.js";
import {
  runInputRequestKeyChecks,
  sameInputRequest,
} from "./input-request-keys.js";
export class TaskGroupRunner extends TaskOperations {
  async run(): Promise<MCPTasksConformanceResult> {
    const startedAt = Date.now();
    const selected = new Set<MCPTasksCheckId>(
      this.config.checkIds ?? MCP_TASKS_CHECK_IDS
    );
    const resumed = this.step?.resume;
    if (resumed) {
      // These observations belong to creation. Keep the first verdict.
      selected.delete("tasks-result-type-discipline");
      selected.delete(CREATED_TASK_READABLE_ID);
    }
    const checks: MCPTasksCheckResult[] = [];
    // The extension's SHOULDs, reported beside the verdict rather than as a
    // check's warnings.
    const readiness: MCPTasksReadinessWarning[] = [];
    const uncheckedAdvice: MCPTasksUncheckedAdvice[] = [];
    const passedAdvice: MCPTasksPassedAdvice[] = [];
    const sent: unknown[] = [];
    // The RAW inbound bytes. Every task check that has to judge the
    // discriminator reads this, because by the time a result reaches the
    // manager the decoder has already made up its mind — see
    // {@link readRawTaskResponse}. Captured once, used by both creation checks.
    const received: unknown[] = [];

    // The host's own logger, found the way `MCPClientManager` finds it, so a
    // caller that only set `logJsonRpc` still gets its console log.
    const hostRpcLogger: RpcLogger | undefined =
      this.config.serverConfig.rpcLogger ??
      (this.config.serverConfig.logJsonRpc
        ? createDefaultRpcLogger()
        : undefined);
    const captureRpc = (event: RpcLogEvent) => {
      if (event.direction === "send") sent.push(event.message);
      else received.push(event.message);
      hostRpcLogger?.(event);
    };

    // Hoisted above the `try` so the connection-failure path can stamp it too.
    // A report that omits its profile is unusable for the one thing the stamp
    // exists for: a reader comparing two runs must be able to tell whether they
    // asked the same questions, and "failed to connect" is still a run.
    const profile = conformanceProfile("mcp-tasks");
    // 2025-11-25: the answers to the questions a server sends over
    // `tasks/result`. Decided here because a client that answers has to say
    // so in `initialize`. Only tasks-inline-result reads what the call brings,
    // so a group without it does not answer: answering would drive a second
    // real task to its side effect for a check that cannot use it. Every
    // group still makes the call itself when the task asks for input, as a
    // requestor SHOULD (tasks.mdx:449).
    const legacyAnswersUsed = selected.has("tasks-inline-result");
    const inputAnswers = legacyAnswersUsed
      ? taskInputAnswersFor(
          resumed?.wire === "legacy"
            ? {
                ...this.config,
                inputResponses: Object.fromEntries(
                  Object.entries(this.config.inputResponses ?? {}).filter(
                    ([key]) => !resumed.answered.includes(key)
                  )
                ),
              }
            : this.config
        )
      : undefined;
    const resultLeg = new InputRequiredResultLeg(
      inputAnswers,
      legacyAnswersUsed && answersNeedPin(this.config)
    );
    // 2026-07-28: a run that answers MUST declare `elicitation` on every
    // request, and then the server may also ask at the tool call itself.
    const answerToolCall = toolCallAnswersFor(this.config);
    // `captureRpc` must be the connection's logger. The client uses a logger
    // on the config instead of its default one (CLI `--rpc` sets one), and
    // then the checks would see no frame. `captureRpc` passes each frame on
    // to the host's logger, so the host still gets every one.
    const serverConfig = {
      ...(answerToolCall
        ? serverConfigForToolCallAnswers(this.config.serverConfig)
        : serverConfigForAnswers(this.config.serverConfig, inputAnswers)),
      rpcLogger: captureRpc,
    };
    try {
      return await withTasksClient(
        serverConfig,
        async (manager, serverId) => {
          this.config.signal?.throwIfAborted();
          const support = manager.getTasksSupport(serverId);
          const wire = support.wire;
          // A run with answers makes the call, as it always did: it is how
          // those answers reach the server. A run without them makes it only
          // when the server cannot ask for something nobody here answers.
          // That is judged on what `initialize` advertised (an exact set
          // loses `elicitation` with no handler), because a server may only
          // ask for that (2025-11-25 `basic/lifecycle.mdx`). Asked and
          // refused, a server may end the task.
          const refusesQuestions = () =>
            !inputAnswers &&
            !canDeclareTasksExtension(
              manager.getAdvertisedClientCapabilities(serverId),
              {}
            ).ok;
          const protocolVersion =
            manager.getNegotiatedProtocolVersion(serverId);

          const needsTool = [...selected].some(isTasksToolCheck);
          const tools = needsTool
            ? ((await manager.listTools(serverId)).tools ?? [])
            : [];
          this.config.signal?.throwIfAborted();
          const taskCapableTools = tools.filter(
            (tool) => toolTaskSupport(tool) !== undefined
          );
          // A 2025-11-25 server reaches the legacy wire by declaring ANY of
          // `tasks.list`/`cancel`/`requests`, so the wire alone does not mean
          // it accepts tools called as tasks. Without
          // `tasks.requests.tools.call` a client MUST NOT call any of its
          // tools as a task, whatever the tool's own `taskSupport` says
          // (2025-11-25 tasks.mdx:113). The CLI and the Tools tab apply the
          // same gate before their task calls.
          const probe: ProbeToolResolution =
            wire === "legacy" && !support.toolCalls
              ? {
                  reason:
                    "This server supports tasks but did not declare `tasks.requests.tools.call`, so its tools can't be called as tasks. Nothing to check.",
                  blocking: false,
                }
              : resolveProbeTool(wire, tools, this.config.toolName);
          const probeTool = probe.tool;
          /**
           * The check verdict for "there is no probe tool", per resolution. A
           * missing or unlisted tool is the caller's setup to fix, so it costs
           * no point either way.
           */
          const missingProbeTool = (id: MCPTasksCheckId) =>
            probe.blocking
              ? couldNotRun(
                  id,
                  probe.reason ?? "no probe tool resolved",
                  needsSetupDetails(
                    "tasksProbe",
                    probe.setupMessage ??
                      (this.config.toolName
                        ? `This server doesn't list the tool ${JSON.stringify(
                            this.config.toolName
                          )}, so there was no task to check. Select a listed tool in setup, then run again.`
                        : undefined)
                  )
                )
              : notApplicable(id, probe.reason ?? "no probe tool resolved");
          /**
           * Arguments the picked tool's own schema rejects are the caller's
           * setup to fix, not a server fault. `undefined` when they fit, or
           * when we cannot tell, so the server-side verdict stands.
           */
          const argsVerdict = probeTool
            ? checkToolArgs(
                probeTool.inputSchema,
                this.config.toolArguments ?? {}
              )
            : undefined;
          const badArgs = (
            id: MCPTasksCheckId,
            message?: string
          ): MCPTasksCheckResult | undefined => {
            if (!probeTool || argsVerdict?.verdict !== "invalid")
              return undefined;
            // A 401 is the login to report, and a task that came back without
            // its discriminator is the server's violation: neither is about
            // the caller's arguments, whatever they look like.
            if (
              creationResult instanceof Error &&
              (isAuthorizationRefusal(creationResult) ||
                getNumericStatus(creationResult) === 401)
            )
              return undefined;
            if (rawCreation && !rawCreation.discriminated) return undefined;
            const text =
              message ??
              badToolArgsMessage(probeTool.name, argsVerdict.message);
            return couldNotRun(id, text, {
              tool: probeTool.name,
              argsProblem: argsVerdict.message,
              ...needsSetupDetails("tasksProbe", text),
            });
          };

          /**
           * A 401 on the task call is the login to fix, not a server fault:
           * the checks it stopped are "Not run" at no cost.
           */
          const loginGap = (
            id: MCPTasksCheckId
          ): MCPTasksCheckResult | undefined =>
            creationResult instanceof Error &&
            (isAuthorizationRefusal(creationResult) ||
              getNumericStatus(creationResult) === 401 ||
              // An auth-provider 401 can arrive as a bare UnauthorizedError;
              // its recorded challenge, not its name, says it was a 401 and
              // not a 403 insufficient-scope.
              extractAuthChallenge(creationResult)?.source === "http_401")
              ? couldNotRun(
                  id,
                  AUTHORIZATION_REQUIRED_MESSAGE,
                  loginRequiredDetails(
                    creationResult,
                    credentialsFromServerConfig(this.config.serverConfig)
                  )
                )
              : undefined;

          /** Likewise when the saved answers did not get the call through. */
          const answersGap = (
            id: MCPTasksCheckId
          ): MCPTasksCheckResult | undefined => {
            const gap = toolCallAnswersGap(creationResult);
            return gap
              ? couldNotRun(id, gap, needsSetupDetails("tasksProbe", gap))
              : undefined;
          };

          if (resumed && wire !== resumed.wire)
            throw new Error("Task protocol changed while polling.");
          let createdTaskId = resumed?.taskId;
          let creationResult: unknown;
          /** The creation response as it arrived, before decoding. */
          let rawCreation: RawTaskResponse | undefined;

          const needsTask = [...selected].some(
            (id) =>
              isTasksToolCheck(id) &&
              id !== "tasks-undeclared-creation-refused" &&
              (id !== "tasks-listen-no-progress-or-log" ||
                listenCheckApplies(wire))
          );
          if (!resumed && needsTask && wire !== "none" && probeTool) {
            const sentBefore = sent.length;
            const receivedBefore = received.length;
            try {
              creationResult =
                wire === "extension"
                  ? await manager.executeTool(
                      serverId,
                      probeTool.name,
                      this.config.toolArguments ?? {},
                      { allowTaskResult: true }
                    )
                  : await manager.executeTool(
                      serverId,
                      probeTool.name,
                      this.config.toolArguments ?? {},
                      undefined,
                      {}
                    );
              createdTaskId = this.extractTaskId(wire, creationResult);
            } catch (error) {
              creationResult = error;
            }
            // Read the wire regardless of how decoding went: an
            // undiscriminated task both LOOKS like a plain result and can make
            // result decoding fail, and neither may be scored as conformance.
            const rawResult = findToolCallResult(
              sent.slice(sentBefore),
              received.slice(receivedBefore)
            );
            rawCreation = readRawTaskResponse(rawResult);
            // A result labelled "complete" is the tool's standard result even
            // if it carries a taskId member (tasks.md, Polymorphic Results).
            if (wire === "extension" && isDeclaredNonTaskResult(rawResult)) {
              createdTaskId = undefined;
            }
            // The client refuses a malformed CreateTaskResult (a status
            // outside the five, a ttlMs that is not a number), but the server
            // made the task, and the wire names it. Those frames are what the
            // payload checks grade (T6.F1, T10.F2), so the run keeps the task.
            if (
              wire === "extension" &&
              createdTaskId === undefined &&
              creationResult instanceof Error &&
              rawCreation?.discriminated
            ) {
              createdTaskId = rawCreation.taskId;
            }
          }

          // tasks.md:300: the first tasks/get for a new task, sent before
          // any other request can give the server time to store it.
          const createdTaskRead =
            selected.has(CREATED_TASK_READABLE_ID) &&
            wire === "extension" &&
            createdTaskId
              ? await readCreatedTask(
                  manager,
                  serverId,
                  createdTaskId,
                  sent,
                  received
                )
              : undefined;
          this.config.signal?.throwIfAborted();
          if (createdTaskRead?.outcome === "resolved" && this.step)
            this.firstObservation = createdTaskRead.task;
          if (selected.has("tasks-result-type-discipline")) {
            const stepStartedAt = Date.now();
            if (!probeTool) {
              checks.push(missingProbeTool("tasks-result-type-discipline"));
            } else if (
              wire === "extension" &&
              rawCreation &&
              !rawCreation.discriminated
            ) {
              // BEFORE the decoded-result branches, and deliberately so: this
              // is the one violation the decoded result cannot show, because
              // an undiscriminated task arrives as an ordinary result (or
              // fails decoding). Judged on the wire, it is unambiguous.
              checks.push(
                failed(
                  "tasks-result-type-discipline",
                  Date.now() - stepStartedAt,
                  describeUndiscriminatedTask(rawCreation),
                  {
                    tool: probeTool.name,
                    taskId: rawCreation.taskId,
                    resultType: rawCreation.resultType ?? null,
                  }
                )
              );
            } else if (creationResult instanceof Error) {
              checks.push(
                loginGap("tasks-result-type-discipline") ??
                  answersGap("tasks-result-type-discipline") ??
                  badArgs("tasks-result-type-discipline") ??
                  failed(
                    "tasks-result-type-discipline",
                    Date.now() - stepStartedAt,
                    `task-eligible tools/call failed: ${errorMessage(
                      creationResult
                    )}`,
                    { tool: probeTool.name },
                    creationResult
                  )
              );
            } else if (createdTaskId === undefined) {
              // Server-decided: declining to produce a task is conformant, as
              // long as what comes back is a normal tool result.
              //
              // This branch used to be a blind spot: a `CreateTaskResult` with
              // no `resultType` lands here too, since task detection is keyed
              // on `resultType === "task"` at the transport seam
              // (`rewriteTaskResultMessage`), so it arrives as an ordinary
              // result. It no longer reaches this branch — the raw-wire check
              // above judges the discriminator on the bytes, so "the server
              // declined a task" now means the wire carried no task at all.
              checks.push(
                isRecord(creationResult)
                  ? passed(
                      "tasks-result-type-discipline",
                      Date.now() - stepStartedAt,
                      {
                        tool: probeTool.name,
                        outcome: "non-task result (server declined the task)",
                      }
                    )
                  : failed(
                      "tasks-result-type-discipline",
                      Date.now() - stepStartedAt,
                      "tools/call returned neither a tool result object nor a task"
                    )
              );
            } else {
              const verdict =
                wire === "extension"
                  ? validateCreateTaskShape(creationResult)
                  : { violations: [], warnings: [] };
              checks.push(
                verdict.violations.length === 0
                  ? passed(
                      "tasks-result-type-discipline",
                      Date.now() - stepStartedAt,
                      { tool: probeTool.name, taskId: createdTaskId },
                      verdict.warnings
                    )
                  : failed(
                      "tasks-result-type-discipline",
                      Date.now() - stepStartedAt,
                      `${verdict.violations.length} task creation shape violation(s)`,
                      { violations: verdict.violations }
                    )
              );
            }
          }

          if (selected.has("tasks-undeclared-creation-refused")) {
            const stepStartedAt = Date.now();
            if (wire !== "extension") {
              checks.push(
                notApplicable(
                  "tasks-undeclared-creation-refused",
                  "check applies to the extension wire only"
                )
              );
            } else if (!probeTool) {
              checks.push(
                missingProbeTool("tasks-undeclared-creation-refused")
              );
            } else {
              // tasks.md:61 — a server MUST NOT return `CreateTaskResult` to a
              // client that did not include the extension capability ON THAT
              // REQUEST, regardless of prior declarations.
              const creation = await this.probeUndeclaredCreation(
                manager,
                serverId,
                probeTool.name,
                sent,
                received
              );
              // A bad tool input must not be mistaken for a capability refusal.
              if (
                creation.outcome === "refused" &&
                creation.code !== MISSING_REQUIRED_CLIENT_CAPABILITY
              ) {
                try {
                  creationResult = await manager.executeTool(
                    serverId,
                    probeTool.name,
                    this.config.toolArguments ?? {},
                    { allowTaskResult: true }
                  );
                } catch (error) {
                  creationResult = error;
                }
              }
              const stepDurationMs = Date.now() - stepStartedAt;
              let declaredProbe:
                | Awaited<
                    ReturnType<TaskOperations["toolMakesTaskWhenDeclared"]>
                  >
                | undefined;
              if (creation.outcome === "created") {
                checks.push(
                  failed(
                    "tasks-undeclared-creation-refused",
                    stepDurationMs,
                    `an undeclared tools/call returned a CreateTaskResult; a server must not create a task for a client that never declared the tasks capability (it must answer normally or reject with -32021)${
                      creation.discriminated
                        ? ""
                        : '. The payload also carries no resultType "task" discriminator, so it was only visible on the raw wire — a client cannot discriminate it and the task is unreachable (tasks.md:102)'
                    }`,
                    {
                      tool: probeTool.name,
                      taskId: creation.taskId,
                      discriminated: creation.discriminated,
                    }
                  )
                );
              } else if (creation.outcome === "errored") {
                // Not a pass: the probe never obtained a server response, so
                // tasks.md:61 was not exercised at all.
                checks.push(
                  failed(
                    "tasks-undeclared-creation-refused",
                    stepDurationMs,
                    `the undeclared tools/call produced no JSON-RPC response (${creation.message}), so the server was never tested; re-run against a reachable server`,
                    { tool: probeTool.name, outcome: creation.outcome }
                  )
                );
              } else if (
                creation.outcome === "refused" &&
                creation.code !== MISSING_REQUIRED_CLIENT_CAPABILITY &&
                creationResult instanceof Error &&
                errorCode(creationResult) === creation.code
              ) {
                // The DECLARED call failed with the same code, so the refusal
                // is about the tool name or arguments, not the missing
                // capability. Blaming -32021 here would point the developer
                // at a problem they do not have.
                checks.push(
                  badArgs(
                    "tasks-undeclared-creation-refused",
                    "Your tool failed even with tasks turned on, so there was nothing to check. Check the tool and args in setup."
                  ) ??
                    couldNotRun(
                      "tasks-undeclared-creation-refused",
                      `the tools/call fails with ${creation.code} even with the tasks extension declared, so the undeclared refusal cannot be tied to the missing capability; check --tool-name and --tool-args`,
                      {
                        tool: probeTool.name,
                        outcome: creation.outcome,
                        undeclaredCreationCode: creation.code,
                      }
                    )
                );
              } else if (
                creation.outcome === "refused" &&
                creation.code !== MISSING_REQUIRED_CLIENT_CAPABILITY
              ) {
                // tasks.md:63 — a server that cannot serve the request without
                // a `CreateTaskResult` "MUST return an error with the code
                // `-32021`". A refusal with any other code breaks that MUST.
                checks.push(
                  failed(
                    "tasks-undeclared-creation-refused",
                    stepDurationMs,
                    creation.code ===
                      OBSOLETE_MISSING_REQUIRED_CLIENT_CAPABILITY
                      ? "the undeclared tools/call was rejected with -32003, the code the tasks extension carried before it was corrected to -32021; a refusal must use -32021 (tasks.md:63)"
                      : `the undeclared tools/call was rejected with ${creation.code}; a refusal must use -32021 (Missing Required Client Capability) (tasks.md:63)`,
                    {
                      tool: probeTool.name,
                      outcome: creation.outcome,
                      undeclaredCreationCode: creation.code,
                    }
                  )
                );
              } else if (
                creation.outcome === "refused" &&
                !namesTasksExtension(creation.requiredCapabilities)
              ) {
                // tasks.md:63 — the `-32021` is returned "indicating the
                // required extension in the error response".
                checks.push(
                  failed(
                    "tasks-undeclared-creation-refused",
                    stepDurationMs,
                    `the undeclared tools/call was rejected with -32021, but its error.data.requiredCapabilities does not name ${MCP_TASKS_EXTENSION_ID} under \`extensions\`; the refusal must indicate the required extension (tasks.md:63)${
                      // Both are wrong at once: say so, or the status would
                      // only surface after this is fixed.
                      rejectedOnWrongStatus(creation)
                        ? `. It also came on HTTP ${creation.httpStatus}; on HTTP it must come with 400 Bad Request`
                        : ""
                    }`,
                    {
                      tool: probeTool.name,
                      outcome: creation.outcome,
                      undeclaredCreationCode: creation.code,
                      requiredCapabilities: creation.requiredCapabilities,
                      ...(creation.httpStatus !== undefined
                        ? { httpStatus: creation.httpStatus }
                        : {}),
                    }
                  )
                );
              } else if (
                creation.outcome === "refused" &&
                rejectedOnWrongStatus(creation)
              ) {
                // 2026-07-28 basic/index.mdx:393: a -32021 on HTTP MUST be 400.
                checks.push(
                  failed(
                    "tasks-undeclared-creation-refused",
                    stepDurationMs,
                    `the undeclared tools/call was rejected with -32021 on HTTP ${creation.httpStatus}; on HTTP it must come with 400 Bad Request`,
                    {
                      tool: probeTool.name,
                      outcome: creation.outcome,
                      httpStatus: creation.httpStatus,
                    }
                  )
                );
              } else if (
                creation.outcome === "answered" &&
                (declaredProbe ??= await this.toolMakesTaskWhenDeclared(
                  manager,
                  serverId,
                  probeTool.name,
                  createdTaskId !== undefined,
                  sent,
                  received
                )).outcome !== "task"
              ) {
                // A plain answer only shows the server kept a task back if the
                // tool makes one when the extension IS declared (catalog T4.W1).
                // Arguments that do not fit the tool come first: that is the
                // setup to fix, not the tool to change.
                checks.push(
                  badArgs("tasks-undeclared-creation-refused") ??
                    couldNotRun(
                      "tasks-undeclared-creation-refused",
                      declaredProbe.outcome === "errored"
                        ? `the declared tools/call that checks whether ${JSON.stringify(probeTool.name)} makes a task did not complete (${declaredProbe.message}), so it is unknown whether the server kept a task back`
                        : `${JSON.stringify(probeTool.name)} never makes a task, even with the tasks extension declared, so there was no task for the server to keep from an undeclared client; pass --tool-name (SDK: toolName) with a tool that creates a task`,
                      { tool: probeTool.name, outcome: creation.outcome }
                    )
                );
              } else {
                checks.push(
                  passed("tasks-undeclared-creation-refused", stepDurationMs, {
                    tool: probeTool.name,
                    outcome: creation.outcome,
                    ...(creation.outcome === "refused"
                      ? {
                          undeclaredCreationCode: creation.code,
                          ...(creation.httpStatus !== undefined
                            ? { httpStatus: creation.httpStatus }
                            : {}),
                        }
                      : {}),
                  })
                );
              }
            }
          }

          // FIRST poll stops at `input_required` as well as at a terminal
          // status: an input-gated task cannot advance without a client answer,
          // so continuing would only spend `pollTimeoutMs` to reach the state
          // already in hand. `pollToTerminal` requires the gate to be OBSERVED
          // as parked before it stops — see the note there on why one frame is
          // not enough.
          this.config.signal?.throwIfAborted();
          // `tasks-partial-update-keeps-unanswered` grades the first read after
          // its partial answer shows, so its poll waits while the task still
          // lists any key this run answered.
          const partialUpdate = selected.has(
            "tasks-partial-update-keeps-unanswered"
          );
          let inputRequiredTask: Record<string, unknown> | undefined =
            resumed?.inputKeys
              ? {
                  inputRequests: Object.fromEntries(
                    resumed.inputKeys.map((key) => [key, true])
                  ),
                }
              : undefined;
          let inputLeg: InputRequiredLeg | undefined;
          const answered = new Set<string>(resumed?.answered);
          if (resumed?.inputKeys && answered.size)
            inputLeg = {
              outcome: "updated",
              requested: resumed.inputKeys,
              answered: [...answered],
            };
          /** Each answered key, with the request it held when the answer went in. */
          const answeredRequests = new Map<string, unknown>();
          let changedInputKeys: string[] | undefined;
          let rejectedInputLeg: InputRequiredLeg | undefined;
          const inputSnapshots: Record<string, unknown>[] = [];
          const polled =
            createdTaskId && [...selected].some(taskCheckUsesInput)
              ? await this.pollToTerminal(
                  manager,
                  serverId,
                  wire,
                  createdTaskId,
                  {
                    stopOnInputRequired: true,
                    continueAfterInput: async (task, remainingMs) => {
                      inputRequiredTask ??= task;
                      // 2025-11-25 answers over `tasks/result`, not `tasks/update`.
                      if (wire !== "extension") {
                        if (wire !== "legacy" || refusesQuestions())
                          return false;
                        const next = await resultLeg.run(
                          manager,
                          serverId,
                          createdTaskId,
                          remainingMs
                        );
                        // Polling goes on past this frame: keep it, so the
                        // checks that grade every frame still see it.
                        if (next) inputSnapshots.push(task);
                        return next;
                      }
                      const leg = await this.runInputRequiredLeg(
                        manager,
                        serverId,
                        createdTaskId,
                        task,
                        received,
                        answered
                      );
                      if (
                        leg.outcome === "no-responses-configured" ||
                        leg.outcome === "no-matching-responses"
                      ) {
                        inputLeg ??= leg;
                        // An answered key that now holds another request has
                        // broken the key rule for good, and this run never
                        // answers a key twice: waiting on would only spend the
                        // poll budget before the same verdict.
                        const shown = isRecord(task.inputRequests)
                          ? task.inputRequests
                          : {};
                        const changed = leg.requested.filter(
                          (key) =>
                            answeredRequests.has(key) &&
                            !sameInputRequest(
                              answeredRequests.get(key),
                              shown[key]
                            )
                        );
                        if (changed.length > 0) {
                          changedInputKeys = changed;
                          return false;
                        }
                        // The server can repeat acknowledged keys until the update takes effect.
                        return (
                          leg.requested.length > 0 &&
                          (partialUpdate
                            ? leg.requested.some((key) => answered.has(key))
                            : leg.requested.every((key) => answered.has(key)))
                        );
                      }
                      // T12 grades actual acknowledgments. A later rejection cannot erase one.
                      if (
                        inputLeg?.outcome !== "updated" ||
                        leg.ackVerdict?.violations.length
                      )
                        inputLeg = leg;
                      // The key checks still need to know why the run stopped.
                      if (inputLeg !== leg && leg.outcome === "update-rejected")
                        rejectedInputLeg = leg;
                      if (leg.outcome !== "updated") return false;
                      inputSnapshots.push(task);
                      for (const key of leg.answered ?? []) {
                        answered.add(key);
                        answeredRequests.set(
                          key,
                          isRecord(task.inputRequests)
                            ? task.inputRequests[key]
                            : undefined
                        );
                      }
                      return true;
                    },
                  }
                )
              : {};

          const finalTask = polled.task;
          const pendingKeys =
            polled.timedOut &&
            finalTask?.status === "input_required" &&
            finalTask !== inputSnapshots.at(-1) &&
            isRecord(finalTask.inputRequests)
              ? Object.keys(finalTask.inputRequests)
              : [];
          const repeatedInputKeys =
            pendingKeys.length && pendingKeys.every((key) => answered.has(key))
              ? pendingKeys
              : undefined;
          // Distinguishes "there was never a task" from "polling the task
          // failed", so no dependent check skips under a message that hides a
          // broken read. Every branch here leaves the check UNEXERCISED, so the
          // verdict is `could-not-run` — except when no probe tool resolved at
          // all, where the resolution already decided whether that is a gap or
          // an inapplicability (no tasks wire).
          const noTask = (id: MCPTasksCheckId): MCPTasksCheckResult => {
            if (!probeTool) return missingProbeTool(id);
            // A thrown call is not "a normal result": say the call failed, so
            // the app's setup advice does not hide the real error.
            if (!createdTaskId && creationResult instanceof Error) {
              return (
                loginGap(id) ??
                answersGap(id) ??
                badArgs(id) ??
                couldNotRun(
                  id,
                  `calling ${JSON.stringify(
                    probeTool.name
                  )} failed, so there was no task to check: ${errorMessage(
                    creationResult
                  )}`
                )
              );
            }
            if (!createdTaskId) {
              // A tool error is not "no task": with arguments that fit, the
              // tool itself failed, which is the server's to answer for.
              if (isRecord(creationResult) && creationResult.isError === true) {
                return (
                  badArgs(id) ??
                  couldNotRun(
                    id,
                    `${JSON.stringify(
                      probeTool.name
                    )} returned a tool error instead of a task, so there was nothing to check`,
                    { tool: probeTool.name, toolError: true }
                  )
                );
              }
              // The server may decline to make a task; picking a tool that
              // makes one is the caller's setup, so this costs no point.
              return couldNotRun(
                id,
                `${JSON.stringify(
                  probeTool.name
                )} returned a normal result instead of a task, so there was nothing to check; pass --tool-name (SDK: toolName) with a tool that creates a task, or --tool-args (SDK: toolArguments) that make this one create a task`,
                {
                  tool: probeTool.name,
                  ...needsSetupDetails(
                    "tasksProbe",
                    noTaskCreatedCopy(probeTool.name)
                  ),
                }
              );
            }
            return couldNotRun(
              id,
              polled.error === undefined
                ? `task ${createdTaskId} was never readable within ${this.config.pollTimeoutMs}ms`
                : `polling task ${createdTaskId} failed: ${errorMessage(
                    polled.error
                  )}`
            );
          };

          if (selected.has(CREATED_TASK_READABLE_ID)) {
            checks.push(
              createdTaskReadableResult({
                wire,
                toolName: probeTool?.name,
                creationResult,
                createdTaskId,
                read: createdTaskRead,
                serverConfig: this.config.serverConfig,
                noTask,
              })
            );
          }

          const context = {
            operations: this,
            legacyCreatedTask:
              wire === "legacy" &&
              isRecord(creationResult) &&
              isRecord(creationResult.task)
                ? creationResult.task
                : undefined,
            wire,
            finalTask,
            inputSnapshots,
            repeatedInputKeys,
            changedInputKeys,
            createdTaskId,
            creationResult,
            noTask,
            selected,
            checks,
            manager,
            serverId,
            inputRequiredTask,
            inputLeg,
            rejectedInputLeg,
            answeredInputKeys: [...answered],
            resultLeg,
            pollError: polled.error,
            received,
            sent,
            rawCreation,
            readiness,
            uncheckedAdvice,
            passedAdvice,
          };
          this.config.signal?.throwIfAborted();
          await runReadChecks(context);
          this.config.signal?.throwIfAborted();
          // Before the mutation checks: `tasks-cancel-ack-shape` cancels the
          // task, and a cancelled task no longer shows its input requests.
          await runInputRequestKeyChecks(context);
          this.config.signal?.throwIfAborted();
          if (this.step?.next) {
            for (const entry of inputAnswers?.log ?? [])
              if (entry.key) answered.add(entry.key);
            this.step.next.answered = [...answered];
            if (isRecord(inputRequiredTask?.inputRequests))
              this.step.next.inputKeys = Object.keys(
                inputRequiredTask.inputRequests
              );
          } else {
            await runMutationChecks(context);
          }
          this.config.signal?.throwIfAborted();

          // Which of these the `mcp-tasks` profile scores. A check outside the
          // frozen manifest still ran and still shows its verdict in `checks`,
          // but it is excluded from the verdict and the score — a scenario
          // added this week must not retroactively fail a server that was green
          // last week. Same mechanism as the protocol suite, separate manifest.
          const { scored, pending } = partitionByProfile(checks, profile);
          // An empty SCORED set is not the same fact as an empty CHECK set.
          // `decideOutcome([])` says "no checks were selected", which is the
          // exact opposite of what happened when every selected check ran and
          // all of them are pending (`--check-id tasks-cancel-ack-shape`).
          // Same reasoning, and same shape, as the protocol runner.
          const verdict =
            scored.length === 0 && pending.length > 0
              ? {
                  outcome: "incomplete" as const,
                  incompleteReason: `all ${pending.length} selected check(s) ran but are unscored by profile ${profile.id}@${profile.version}, so this run establishes no conformance verdict`,
                }
              : decideOutcome(scored);
          // Advice the caller left out is not reported.
          const pickedAdvice = this.config.readinessIds;
          const pickedReadiness = readiness.filter(
            (warning) => !pickedAdvice || pickedAdvice.includes(warning.id)
          );
          const pickedUnchecked = uncheckedAdvice.filter(
            (entry) => !pickedAdvice || pickedAdvice.includes(entry.id)
          );
          const pickedPassed = passedAdvice.filter(
            (entry) => !pickedAdvice || pickedAdvice.includes(entry.id)
          );

          for (const check of checks) {
            if (isTasksToolCheck(check.id))
              check.details = {
                ...check.details,
                ...(probeTool || this.config.toolName
                  ? { toolName: probeTool?.name ?? this.config.toolName }
                  : {}),
                ...(createdTaskId ? { taskId: createdTaskId } : {}),
              };
          }
          return {
            passed: verdict.outcome === "passed",
            ...(this.step?.next ? { nextPoll: this.step.next } : {}),
            outcome: verdict.outcome,
            ...(verdict.incompleteReason
              ? { incompleteReason: verdict.incompleteReason }
              : {}),
            target: this.config.target,
            checks,
            ...(pickedReadiness.length > 0
              ? { readiness: pickedReadiness }
              : {}),
            ...(pickedUnchecked.length > 0
              ? { uncheckedAdvice: pickedUnchecked }
              : {}),
            ...(pickedPassed.length > 0 ? { passedAdvice: pickedPassed } : {}),
            summary:
              pending.length > 0
                ? `${buildSummary(scored)}, ${pending.length} pending (unscored by profile ${profile.id}@${profile.version})`
                : buildSummary(scored),
            durationMs: Date.now() - startedAt,
            // The tally reports EVERYTHING that ran, pending included: a report
            // that hid them would misstate what the run did.
            categorySummary: summarizeChecks(checks),
            profile: buildConformanceProfileStamp({
              profile,
              checks,
              ...(protocolVersion ? { protocolVersion } : {}),
            }),
            discovery: {
              protocolVersion,
              wire,
              toolCount: tools.length,
              taskCapableToolCount: taskCapableTools.length,
              ...(probeTool ? { probedTool: probeTool.name } : {}),
              ...(createdTaskId ? { createdTaskId } : {}),
            },
          };
        },
        {
          serverId: "__tasks_conformance__",
          clientName: "mcpjam-sdk-tasks-conformance",
          timeout: this.config.timeout,
          rpcLogger: captureRpc,
          signal: this.config.signal,
          onRequest: this.requestHeaders.observe,
          onResponse: this.responseStatuses.observe,
          beforeConnect: (manager, serverId) => {
            if (inputAnswers)
              manager.setElicitationHandler(serverId, inputAnswers.handler);
            if (answerToolCall)
              manager.setMrtrInputCollector(serverId, answerToolCall);
          },
        }
      );
    } catch (error) {
      this.config.signal?.throwIfAborted();
      // Refused for credentials: nothing was reached, so every selected check
      // could not run — `incomplete`, not `failed`. Each one is reported, so
      // the run names what it was asked rather than one stand-in check.
      const results: MCPTasksCheckResult[] = isAuthorizationRefusal(error)
        ? [...selected].map(
            (id) =>
              notApplicableOnPinnedVersion(
                id,
                this.config.serverConfig,
                error
              ) ??
              couldNotRun(
                id,
                AUTHORIZATION_REQUIRED_MESSAGE,
                loginRequiredDetails(
                  error,
                  credentialsFromServerConfig(this.config.serverConfig)
                )
              )
          )
        : [...selected].map((id) =>
            failed(
              id,
              Date.now() - startedAt,
              `Failed to connect to ${this.config.target}: ${errorMessage(error)}`,
              undefined,
              error
            )
          );
      for (const check of results) {
        if (isTasksToolCheck(check.id) && this.config.toolName)
          check.details = { ...check.details, toolName: this.config.toolName };
      }
      const verdict = decideOutcome(results);
      return {
        passed: verdict.outcome === "passed",
        outcome: verdict.outcome,
        ...(verdict.incompleteReason
          ? { incompleteReason: verdict.incompleteReason }
          : {}),
        target: this.config.target,
        checks: results,
        summary: buildSummary(results),
        durationMs: Date.now() - startedAt,
        categorySummary: summarizeChecks(results),
        profile: buildConformanceProfileStamp({ profile, checks: results }),
        discovery: {
          wire: "none",
          toolCount: 0,
          taskCapableToolCount: 0,
          ...(this.config.toolName ? { probedTool: this.config.toolName } : {}),
        },
      };
    }
  }
}
