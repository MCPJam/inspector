import { modelApps } from "./model-apps.js";
import { isCallToolResult } from "@modelcontextprotocol/client";
import { pluginBindingDigest } from "./bindings.js";
import { createHash } from "node:crypto";
import type { Context } from "hono";
import type { UIMessageChunk } from "ai";
import { OPENAI_ELICITATION_EXTENSION, type MrtrInputCollector } from "@mcpjam/sdk";
import { ownedPluginFormSchema } from "./owned-mrtr.js";
import { buildMrtrToolResultMessage } from "../../utils/mrtr-hosted-chat.js";
import type { ModelToolExecutor } from "../../utils/model-tool-executor.js";
import { MrtrSuspendedSignal } from "../../utils/mrtr-hosted-collector.js";
import {
  HOSTED_MRTR_DATA_PART_TYPE,
  type MrtrOwnedModelOperation,
} from "../../../shared/mrtr-continuation.js";
import type { PluginWorkspaceAdmission } from "./admission.js";
import {
  pluginInstances,
  type PluginInstanceIdentity,
  type PluginFormOwner,
} from "./instances.js";
import { createPluginRequestRuntime } from "./request-runtime.js";
import { createModelFormDispatch } from "./model-forms.js";
import { createPluginInvocationReceiptPort } from "./receipt-store.js";
import {
  PluginInvocationError,
  PluginInvocationSuspension,
  sanitizePluginToolParams,
  type PluginContinuationSubmission,
  type PluginInvocationPorts,
} from "./invocation.js";
import { pluginModelForms, type ModelForm } from "./model-form-control.js";
import { cancelContinuation } from "../../utils/mrtr-continuation-state.js";

// Calls this process began, by anchor, so a repeated callback for the same
// call reuses its invoker. Only data survives a turn; a form's stored row
// (`model-form-control.ts`) is what lets another replica take the answer.
// A dispatched call is never rerun: its receipt replays or reports unknown.
const begun = new Map<string, ModelForm>();
const identityKey = (value: PluginInstanceIdentity) =>
  JSON.stringify([value.actorId, value.projectId, value.workspaceId, value.subject]);
const denied = () => new PluginInvocationError("MODEL_FORM_UNAVAILABLE");

type Options = {
  c: Context;
  admission: PluginWorkspaceAdmission;
  identity: PluginInstanceIdentity;
  bearer: string;
  hostId: string;
  hostRevision: string;
  serverIds: readonly string[];
  modelVisibleMcpToolResults?: import("@mcpjam/sdk").ModelVisibleMcpToolResults;
};
export function createModelMrtrAdapter(options: Options) {
  let writer: { write(chunk: UIMessageChunk): void } | undefined;
  const active = new Map<string, MrtrInputCollector>();
  const queue = createModelFormDispatch([]);
  const getRuntime = (record: ModelForm) =>
    createPluginRequestRuntime(
      options.c,
      options.admission,
      options.bearer,
      { hostId: options.hostId, serverId: record.instance.owner.serverId },
      record.instance,
      {
        ownerRef: { kind: "model-form", token: record.token },
        fenceOwner: record.stored,
      },
    );
  const publishCompleted = async (
    record: ModelForm,
    runtime: ReturnType<typeof getRuntime>,
    result: unknown,
    signal: AbortSignal,
    validateOutput = false,
  ) => {
    if (result instanceof PluginInvocationSuspension) return result;
    if (validateOutput) {
      const manager = runtime.manager();
      if (!manager) throw denied();
      if (!isCallToolResult(result)) return result;
      try {
        await manager.assertMrtrToolOutputSchema(
          record.instance.owner.serverId, record.params.name, result,
        );
      } catch {
        // Keep the invalid result in the receipt for the existing recovery
        // response, without issuing any App capability for it.
        return result;
      }
    }
    const completed = await runtime.resolve(record.params.name, signal);
    if (completed.revision !== record.revision) throw denied();
    return modelApps.publish(
      result, record.instance, record.params.name, record.revision, completed.tool._meta,
      signal,
    );
  };
  /** This turn's checks on the copy this process holds. A stored form's row
   * is read by `restore` and by every authorization's fence. */
  const current = (record: ModelForm) => {
    if (
      record.abort.signal.aborted ||
      record.expiresAt <= Date.now() ||
      identityKey(record.identity) !== identityKey(options.identity) ||
      record.instance.hostId !== options.hostId ||
      record.instance.hostRevision !== options.hostRevision ||
      !options.serverIds.includes(record.instance.owner.serverId)
    )
      throw denied();
    if (record.stored) pluginModelForms.get(record.token, options.identity);
    pluginInstances.getFormOwner(record.instance.owner, options.identity);
  };
  const emitPending = (
    record: ModelForm,
    pending: PluginInvocationSuspension,
  ) => {
    current(record);
    if (!writer)
      throw new PluginInvocationError("CONTINUATION_STREAM_UNAVAILABLE");
    writer.write({
      type: HOSTED_MRTR_DATA_PART_TYPE,
      transient: true,
      data: {
        ...pending.pending,
        kind: "input_required",
        pluginModelOperation: {
          instanceToken: record.token,
          toolCallId: record.toolCallId,
          toolName: record.params.name,
        },
        pluginFormServiceScope: {
          projectId: options.identity.projectId,
          workspaceId: options.identity.workspaceId,
        },
      },
    } as unknown as UIMessageChunk);
  };
  const ports = (
    record: ModelForm,
    runtime: ReturnType<typeof getRuntime>,
    execute: PluginInvocationPorts["execute"],
  ): PluginInvocationPorts => ({
    receipts: createPluginInvocationReceiptPort(
      record.instance.owner,
      options.identity.subject,
    ),
    authorize: async (owner, origin, params, signal) => {
      current(record);
      if (
        origin !== "model" ||
        owner.instanceId !== record.instance.owner.instanceId ||
        params.name !== record.params.name
      )
        throw denied();
      // A stored form re-reads its row after the admission wait, so an
      // expiry anywhere refuses what follows.
      const result = await runtime.resolve(
        params.name,
        signal,
        record.stored
          ? pluginModelForms.fence(record.token, options.identity, signal)
          : undefined,
      );
      if (result.revision !== record.revision) throw denied();
      return {
        owner,
        revision: result.revision,
        enabled: true,
        tool: result.tool,
        allowedOrigins: ["model"],
        requiresApproval: false,
      };
    },
    // Only reachable inside the already gated normal model executor. Resume
    // continues the same receipt; it cannot authorize a new operation.
    approve: async () => false,
    admit: (_auth, _id, signal) => options.admission.revalidate({ signal }),
    execute,
    classifyFailure: () => "unknown",
  });
  const execute: ModelToolExecutor = async (execution, run) => {
    if (!options.serverIds.includes(execution.serverKey)) return run();
    if (!execution.toolCallId || execution.toolCallId.length > 128)
      throw denied();
    const signal = AbortSignal.any([
      options.c.req.raw.signal,
      ...(execution.signal ? [execution.signal] : []),
    ]);
    const anchor = createHash("sha256")
      .update(
        JSON.stringify([
          options.identity,
          options.hostId,
          execution.serverKey,
          execution.toolName,
          execution.toolCallId,
        ]),
      )
      .digest("hex");
    let record = begun.get(anchor);
    if (
      record &&
      (record.abort.signal.aborted || record.expiresAt <= Date.now())
    ) {
      begun.delete(anchor);
      record = undefined;
    }
    if (!record) {
      if (begun.size >= 512) throw new PluginInvocationError("INSTANCE_LIMIT");
      const discovery = createPluginRequestRuntime(
        options.c,
        options.admission,
        options.bearer,
        { hostId: options.hostId, serverId: execution.serverKey },
        undefined,
        { ownedForms: false },
      );
      let initial;
      try {
        initial = await discovery.resolve(execution.toolName, signal);
      } finally {
        await discovery.release();
      }
      if (initial.hostRevision !== options.hostRevision) throw denied();
      const instance: PluginFormOwner = {
        owner: {
          actorId: options.identity.actorId,
          projectId: options.identity.projectId,
          workspaceId: options.identity.workspaceId,
          instanceId: anchor,
          generation: 1,
          serverId: execution.serverKey,
          bindingId: initial.bindingId,
          placement: "interactive",
        },
        subject: options.identity.subject,
        hostId: options.hostId,
        hostRevision: initial.hostRevision,
        serverIdentity: initial.serverIdentity,
      };
      const begin = pluginModelForms.begin({
        instance,
        identity: options.identity,
        params: sanitizePluginToolParams({
          name: execution.toolName,
          arguments: execution.input as never,
        }),
        toolCallId: execution.toolCallId,
        revision: initial.revision,
      });
      record = begin;
      begun.set(anchor, begin);
      // An unstored call is this process's alone; a stored one is released
      // by the shared cache when its lease ends.
      setTimeout(
        () => {
          if (begun.get(anchor) === begin) begun.delete(anchor);
          if (!begin.stored) begin.release();
        },
        Math.max(0, begin.expiresAt - Date.now()),
      ).unref();
    }
    const original = record;
    if (
      pluginBindingDigest(original.params) !==
      pluginBindingDigest(
        sanitizePluginToolParams({
          name: execution.toolName,
          arguments: execution.input as never,
        }),
      )
    )
      throw denied();
    current(original);
    const runtime = getRuntime(original);
    try {
      const result = await original.invoker.invoke(
        ports(original, runtime, (auth, params, currentSignal) =>
          queue.run(
            execution.serverKey,
            async () => {
              throw denied();
            },
            currentSignal,
            async () => {
              active.set(execution.serverKey, runtime.collectOwnedMrtr);
              try {
                const result = await runtime.runOwnedModern(
                  auth,
                  original.toolCallId,
                  params,
                  currentSignal,
                  run,
                );
                return await publishCompleted(original, runtime, result, currentSignal);
              } finally {
                active.delete(execution.serverKey);
              }
            },
          ),
        ),
        "model",
        original.toolCallId,
        original.params,
        signal,
      );
      if (result instanceof PluginInvocationSuspension) {
        await storeForm(original, result, signal);
        emitPending(original, result);
        throw new MrtrSuspendedSignal(
          result.pending.continuationId as string,
          result.pending.round as number,
        );
      }
      return result;
    } finally {
      await runtime.release();
    }
  };
  /** The row goes in before the form reaches the browser. If it can't, no
   * replica could take the answer, so the form is withdrawn upstream. */
  const storeForm = async (
    record: ModelForm,
    pending: PluginInvocationSuspension,
    signal: AbortSignal,
  ) => {
    try {
      await pluginModelForms.store(record, signal);
    } catch (error) {
      await cancelContinuation(options.bearer, {
        continuationId: pending.pending.continuationId,
        reason: "plugin_form_not_saved",
      });
      throw error;
    }
  };
  return {
    execute,
    attachStreamWriter(next: { write(chunk: UIMessageChunk): void }) {
      writer = next;
    },
    collectorOptionsForServer(serverId: string) {
      if (!options.serverIds.includes(serverId)) return undefined;
      return {
        extensionClaims: [OPENAI_ELICITATION_EXTENSION],
        selectFormSchema: (params: Parameters<typeof ownedPluginFormSchema>[0]) =>
          ownedPluginFormSchema(params, serverId),
      };
    },
    collectorForServer(serverId: string): MrtrInputCollector | undefined {
      if (!options.serverIds.includes(serverId)) return undefined;
      return (args) => {
        const collector = active.get(serverId);
        if (!collector) throw denied();
        return collector(args);
      };
    },
    async resume(
      owned: MrtrOwnedModelOperation,
      submission: PluginContinuationSubmission,
      serverId: string,
    ) {
      // Any replica: the stored row, restored for this caller. The round
      // itself is checked against the call's receipt by the invoker.
      const record = await pluginModelForms.restore(
        owned.instanceToken,
        options.identity,
        options.c.req.raw.signal,
      );
      current(record);
      if (
        owned.toolCallId !== record.toolCallId ||
        owned.toolName !== record.params.name ||
        serverId !== record.instance.owner.serverId ||
        submission.round < 1
      )
        throw denied();
      const runtime = getRuntime(record);
      try {
        const invokePorts = ports(record, runtime, async () => {
          throw denied();
        });
        invokePorts.continuation = {
          submission,
          resume: async (auth, params, signal, pending) =>
            publishCompleted(record, runtime, await runtime.resumeMrtr(
              auth,
              record.toolCallId,
              params,
              submission,
              signal,
              pending,
            ), signal, true),
        };
        const result = await record.invoker
          .invoke(
            invokePorts,
            "model",
            record.toolCallId,
            record.params,
            options.c.req.raw.signal,
          )
          .catch((error: unknown) => {
            // A refusal from the store drops this copy, which aborts the
            // call it was authorizing: report the refusal, not the abort.
            if (
              record.abort.signal.aborted &&
              !(error instanceof PluginInvocationError)
            )
              throw denied();
            throw error;
          });
        if (result instanceof PluginInvocationSuspension) {
          emitPending(record, result);
          return {
            kind: "suspended" as const,
            round: result.pending.round as number,
          };
        }
        const manager = runtime.manager();
        if (!manager) throw denied();
        try {
          await manager.assertMrtrToolOutputSchema(
            serverId,
            record.params.name,
            result as never,
          );
        } catch {
          writer?.write({
            type: HOSTED_MRTR_DATA_PART_TYPE,
            transient: true,
            data: {
              kind: "resolved",
              version: 1,
              continuationId: submission.continuationId,
              outcome: "completed",
              toolError: true,
              pluginModelOperation: owned,
            },
          } as unknown as UIMessageChunk);
          return {
            kind: "recover" as const,
            reason: "Tool result did not satisfy its declared schema",
            toolResultMessage: {
              role: "tool",
              content: [
                {
                  type: "tool-result",
                  toolCallId: record.toolCallId,
                  toolName: record.params.name,
                  output: {
                    type: "error-text",
                    value: "Tool result did not satisfy its declared schema",
                  },
                },
              ],
            } as import("ai").ModelMessage,
          };
        }
        const completed = await runtime.resolve(
          record.params.name,
          options.c.req.raw.signal,
        );
        if (completed.revision !== record.revision) throw denied();
        const toolResultMessage = await buildMrtrToolResultMessage(
          record.toolCallId,
          record.params.name,
          serverId,
          result as never,
          options.modelVisibleMcpToolResults,
          manager,
        );
        writer?.write({
          type: HOSTED_MRTR_DATA_PART_TYPE,
          transient: true,
          data: {
            kind: "resolved",
            version: 1,
            continuationId: submission.continuationId,
            outcome: "completed",
            ...((result as { isError?: unknown }).isError === true
              ? { toolError: true }
              : {}),
            pluginModelOperation: owned,
          },
        } as unknown as UIMessageChunk);
        return { kind: "complete" as const, toolResultMessage };
      } finally {
        await runtime.release();
      }
    },
  };
}
