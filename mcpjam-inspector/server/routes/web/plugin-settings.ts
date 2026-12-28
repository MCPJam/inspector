import { activationOpen } from "../../services/plugin-host/activation-replacement.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import { isAbortError } from "../../../shared/abort-errors.js";
import { sandboxSourceReceipt } from "../../services/sandbox-view-source.js";
import {
  settingsOperationIntent,
  settingsContinuation,
} from "../../../shared/plugin-settings-operation.js";
import {
  pluginOperationAuthorization,
  pluginOperationRequest,
} from "../../../shared/plugin-operation-authorization.js";
import { settingsOperation } from "../../services/plugin-host/settings-operation.js";
import {
  closePluginSettingsChild,
  issuePluginSettingsChild,
  newPluginSettingsChildToken,
  readPluginSettingsChild,
  readPluginSettingsState,
  storePluginSettingsDocument,
} from "../../services/plugin-host/settings-state.js";
import {
  preparePluginOperation,
  bindPluginOperation,
  cancelPluginOperation,
  receiptOnlyPorts,
} from "../../services/plugin-host/operation-authorization.js";
import { isWidgetToolBlocked } from "@mcpjam/sdk/widget-runtime";
import { PLUGIN_APP_UI_MAX_BYTES } from "../../../shared/plugin-app-ui-limits.js";
import { pluginResourceUri } from "../../services/plugin-host/bindings.js";
import { widgetResourceContent } from "../../utils/widget-resource-content.js";
import {
  canSkipListingLookup,
  findListingMetaForUri,
} from "../../utils/ui-resource-meta.js";
import { pluginToolCallValidation } from "../../services/plugin-host/tool-call-validation.js";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { mcpAppToolResultSchema } from "@mcpjam/sdk/widget-runtime";
import {
  admitPluginWorkspace,
  resolvePluginCleanupActor,
  PluginWorkspaceAdmissionError,
} from "../../services/plugin-host/admission.js";
import {
  type PluginInstanceAdmissionRead,
  pluginInstances,
} from "../../services/plugin-host/instances.js";
import {
  createPluginRequestRuntime,
  resolvePluginCatalogTool,
  assertPluginInstanceBindingCurrent,
} from "../../services/plugin-host/request-runtime.js";
import { invokePluginRequest } from "../../services/plugin-host/request-invocation.js";
import {
  resolvePluginSettingsCatalog,
  settingsActionBindings,
  settingsActionToolValidation,
  settingsResultValidation,
  settingsToolValidation,
} from "../../services/plugin-host/settings-catalog.js";
import {
  parsePluginSettingsDocument,
  parsePluginSettingsUpdate,
  parsePluginSettingsSet,
  PluginSettingsError,
  type PluginSettingsDocument,
} from "../../../shared/plugin-settings.js";
import { PluginInvocationError } from "../../services/plugin-host/invocation.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { toolApprovalSubjectFromAuthHeader } from "../../utils/tool-approval-token.js";
import {
  describePluginError,
  pluginErrorDiagnostic,
} from "../../../shared/plugin-diagnostics.js";
const scope = z.strictObject({
  projectId: z.string().min(1),
  pluginWorkspace: z.strictObject({
    version: z.literal(1),
    workspaceId: z.string().min(1),
  }),
});
const server = scope.extend({
  hostId: z.string().min(1),
  serverId: z.string().min(1),
});
const handle = scope.extend({ instanceToken: z.string().min(1) });
const invocation = handle.extend({
  operationId: z.string().uuid(),
  authorization: pluginOperationAuthorization.optional(),
  resume: settingsContinuation.optional(),
  set: z.record(z.string(), z.unknown()).optional(),
  toolName: z.string().optional(),
  approval: z.object({ id: z.string(), approved: z.boolean() }).optional(),
});
const childHandle = handle.extend({ childToken: z.string().min(1) });
const denied = () => new PluginInvocationError("INSTANCE_DENIED");
async function identity(c: Context, body: z.infer<typeof scope>) {
  const bearer = await getConvexBearerForRequest(c);
  const subject = toolApprovalSubjectFromAuthHeader(
    c.req.header("authorization"),
  );
  if (subject === "anonymous") throw denied();
  const admission = await admitPluginWorkspace({
    projectId: body.projectId,
    descriptor: body.pluginWorkspace,
    bearer,
    getAuthorization: () => getConvexBearerForRequest(c),
    signal: c.req.raw.signal,
  });
  return {
    bearer,
    admission,
    actor: {
      actorId: admission.actorId,
      projectId: body.projectId,
      workspaceId: body.pluginWorkspace.workspaceId,
      subject,
    },
  };
}
/** Errors carry a plain-English description; server-author mistakes in the
 * settings declaration also carry a Logs diagnostic. */
const failure = (code: string, serverId?: string, outcomeUnknown = false) => {
  const description = describePluginError(code);
  return {
    code,
    ...(outcomeUnknown ? { outcomeUnknown: true } : {}),
    ...(description ? { description } : {}),
    ...(code.startsWith("PLUGIN_SETTINGS_") && serverId
      ? {
          diagnostics: [
            {
              ...pluginErrorDiagnostic(code, "Settings unavailable"),
              serverId,
            },
          ],
        }
      : {}),
  };
};
async function route(c: Context, run: () => Promise<Response>) {
  let serverId: string | undefined;
  try {
    // Hosted request budgeting can consume the body first; Hono caches its JSON.
    serverId = await c.req
      .json()
      .then((value: { serverId?: unknown }) =>
        typeof value?.serverId === "string" ? value.serverId : undefined,
      )
      .catch(() => undefined);
    return await run();
  } catch (error) {
    // Only the client's own cancellation is quiet; an abort MCPJam raises
    // itself (a server disconnected mid-connect) still reports below.
    if (c.req.raw.signal.aborted && isAbortError(error))
      return c.json(failure("PLUGIN_INSTANCE_CANCELLED"), 408);
    if (error instanceof z.ZodError)
      return c.json(failure("SETTINGS_REQUEST_INVALID"), 400);
    if (error instanceof PluginWorkspaceAdmissionError)
      return c.json(failure("SETTINGS_UNAVAILABLE"), 403);
    if (
      error instanceof PluginInvocationError ||
      error instanceof PluginSettingsError
    )
      return c.json(
        failure(
          error.code,
          serverId,
          error instanceof PluginInvocationError && error.outcomeUnknown,
        ),
        403,
      );
    reportRouteFailure("Plugin Settings request failed", error, {
      source: "web.pluginSettings",
      hop: "mcpjam_internal",
      requestSignal: c.req.raw.signal,
    });
    return c.json(failure("SETTINGS_UNAVAILABLE"), 503);
  }
}
const routes = new Hono();
routes.post("/renew", (c) =>
  route(c, async () => {
    const body = handle
      .extend({
        operation: pluginOperationRequest.optional(),
        cancelAuthorization: pluginOperationAuthorization.optional(),
      })
      .parse(await c.req.json());
    const { bearer, admission, actor } = await identity(c, body);
    const { instance, document } = await readPluginSettingsState(
      body.instanceToken,
      actor,
      c.req.raw.signal,
    );
    if (!instance.activation.settings) throw denied();
    if (body.cancelAuthorization) {
      await cancelPluginOperation(c, body.cancelAuthorization, instance);
      return c.json({ status: "released" });
    }
    if (!body.operation || body.operation.kind !== "call") throw denied();
    const intent = settingsOperationIntent.parse({
      method: body.operation.params?.name,
      ...body.operation.params?.arguments,
    });
    if (intent.method === "app/call")
      await readPluginSettingsChild(
        intent.childToken,
        actor,
        instance,
        c.req.raw.signal,
      );
    await assertPluginInstanceBindingCurrent({
      admission,
      bearer,
      instance,
      signal: c.req.raw.signal,
    });
    const lifetime = pluginInstances.signal(body.instanceToken, actor);
    const operationAuthorization = await preparePluginOperation(
      c,
      instance,
      settingsOperation(
        instance,
        intent,
        body.operation.invocationId,
        document,
      ),
      body.operation.requestId,
      lifetime,
    );
    return c.json({
      status: "prepared",
      ...(operationAuthorization ? { operationAuthorization } : {}),
    });
  }),
);
routes.post("/discover", (c) =>
  route(c, async () => {
    const body = server.parse(await c.req.json());
    const { bearer, admission } = await identity(c, body);
    const runtime = createPluginRequestRuntime(c, admission, bearer, body);
    try {
      const catalog = await runtime.catalog(c.req.raw.signal);
      // The client's settings extension off: no settings for this server.
      const resolved =
        catalog.extensions?.capabilities.settings === false
          ? undefined
          : resolvePluginSettingsCatalog(catalog);
      return c.json({
        settings: resolved?.settings ?? null,
        ...(resolved?.diagnostics.length
          ? {
              diagnostics: resolved.diagnostics.map((diagnostic) => ({
                ...diagnostic,
                serverId: body.serverId,
              })),
            }
          : {}),
      });
    } finally {
      await runtime.release();
    }
  }),
);
routes.post("/open", (c) =>
  route(c, activationOpen(async (attempt) => {
    const body = server.parse(await c.req.json());
    const { bearer, admission, actor } = await identity(c, body);
    const runtime = createPluginRequestRuntime(c, admission, bearer, body);
    try {
      const catalog = await runtime.catalog(c.req.raw.signal);
      if (catalog.extensions?.capabilities.settings === false)
        throw new PluginInvocationError("PLUGIN_EXTENSION_DISABLED");
      const binding = resolvePluginSettingsCatalog(catalog);
      if (!binding) throw denied();
      const read = resolvePluginCatalogTool(catalog, binding.settings.readTool);
      if (attempt.mode === "replace")
        await runtime.verifyCurrent(c.req.raw.signal);
      const opened = await pluginInstances.openActivationPersistent(
        actor,
        {
          runtime: catalog.runtime,
          hostId: body.hostId,
          hostRevision: catalog.hostRevision,
          serverId: body.serverId,
          bindingId: catalog.bindingId,
          serverIdentity: catalog.serverIdentity,
          resourceUri: "ui://mcpjam/structured-settings",
          activation: {
            selector: { kind: "settings" },
            toolName: binding.settings.readTool,
            revision: read.revision,
            settings: {
              readTool: binding.settings.readTool,
              updateTool: binding.settings.updateTool,
              revision: binding.revision,
            },
          },
        },
        c.req.raw.signal,
        undefined,
        attempt,
      );
      if (attempt.mode !== "open") await runtime.verifyCurrent(c.req.raw.signal);
      return c.json({
        ...(opened.replacedInstanceId ? { replacedInstanceId: opened.replacedInstanceId } : {}),
        instanceToken: opened.token,
        instanceId: opened.instance.owner.instanceId,
        generation: opened.instance.owner.generation,
        ...binding.settings,
      });
    } finally {
      await runtime.release();
    }
  })),
);
for (const method of ["read", "update", "action"] as const)
  routes.post(`/${method}`, (c) =>
    route(c, async () => {
      const body = invocation.parse(await c.req.json());
      const { bearer, admission, actor } = await identity(c, body);
      const state = await readPluginSettingsState(
        body.instanceToken,
        actor,
        c.req.raw.signal,
      );
      const { instance } = state;
      const settings = instance.activation.settings;
      if (!settings) throw denied();
      let document = state.document;
      // Set only when this request ran the read itself: a replayed receipt
      // never validates, so it never overwrites a newer stored document.
      let fresh: { content: unknown; document: PluginSettingsDocument } | undefined;
      const name =
        method === "read"
          ? settings.readTool
          : method === "update"
          ? settings.updateTool
          : body.toolName!;
      if (!name || (method !== "read" && !document)) throw denied();
      const args =
        method === "update"
          ? parsePluginSettingsSet(document!.fields, { set: body.set })
          : {};
      const intent = settingsOperationIntent.parse({
        method,
        ...(method === "update"
          ? { set: body.set }
          : method === "action"
            ? { toolName: name }
            : {}),
      });
      const authorization = await bindPluginOperation(
        c,
        instance,
        settingsOperation(instance, intent, body.operationId, document),
        body.authorization,
        c.req.raw.signal,
      );
      try {
        const runtime = createPluginRequestRuntime(
          c,
          admission,
          bearer,
          { hostId: instance.hostId, serverId: instance.owner.serverId },
          instance,
        );
        let catalog: Awaited<ReturnType<typeof runtime.catalog>> | undefined;
        const resolve = async (
          toolName: string,
          signal: AbortSignal,
          read?: PluginInstanceAdmissionRead,
        ) => {
          catalog = await runtime.catalog(signal, read);
          const current = resolvePluginSettingsCatalog(catalog);
          if (!current || current.revision !== settings.revision)
            throw denied();
          if (
            method === "action" &&
            !settingsActionBindings(document!, catalog).some(
              (action) => action.name === name && action.kind !== "unavailable",
            )
          )
            throw denied();
          return resolvePluginCatalogTool(catalog, toolName);
        };
        const response = await invokePluginRequest(c, {
          receiptOnly: authorization.receiptOnly,
          actor,
          owner: instance.owner,
          admission,
          runtime,
          resolve,
          origin: "settings",
          invocationId: body.operationId,
          params: { name, arguments: args },
          approval: body.approval,
          resume: body.resume,
          assertLive: () => {
            pluginInstances.get(body.instanceToken, actor);
          },
          assertOrigin: () => {},
          validate: (resolved) => {
            const validate =
              method === "action"
                ? settingsActionToolValidation(resolved.tool)
                : settingsToolValidation(resolved.tool, args);
            return settingsResultValidation((result) => {
              validate(result);
              const content =
                mcpAppToolResultSchema.parse(result).structuredContent;
              if (method === "read") {
                document = parsePluginSettingsDocument(content);
                fresh = { content, document };
              } else if (method === "update") {
                parsePluginSettingsUpdate(document!.fields, content);
              }
            });
          },
          invoke: (ports, params) =>
            pluginInstances.invoke(
              body.instanceToken,
              actor,
              receiptOnlyPorts(ports, authorization.receiptOnly),
              body.operationId,
              params,
              c.req.raw.signal,
              "settings",
            ),
        });
        if (fresh && catalog)
          await storePluginSettingsDocument(
            body.instanceToken,
            actor,
            state.version,
            fresh.content,
            settingsActionBindings(fresh.document, catalog),
            c.req.raw.signal,
          );
        return response;
      } finally {
        authorization.dispose();
      }
    }),
  );
routes.post("/actions", (c) =>
  route(c, async () => {
    const body = handle.parse(await c.req.json());
    const { bearer, admission, actor } = await identity(c, body);
    const { instance, document } = await readPluginSettingsState(
      body.instanceToken,
      actor,
      c.req.raw.signal,
    );
    const settings = instance.activation.settings;
    if (!settings || !document) throw denied();
    const runtime = createPluginRequestRuntime(
      c,
      admission,
      bearer,
      { hostId: instance.hostId, serverId: instance.owner.serverId },
      instance,
    );
    try {
      const catalog = await runtime.catalog(c.req.raw.signal);
      if (resolvePluginSettingsCatalog(catalog)?.revision !== settings.revision)
        throw denied();
      return c.json({
        actions: settingsActionBindings(document, catalog).map(
          ({ name, title, kind }) => ({ name, title, kind }),
        ),
      });
    } finally {
      await runtime.release();
    }
  }),
);
routes.post("/close", (c) =>
  route(c, async () => {
    const body = handle.parse(await c.req.json());
    const bearer = await getConvexBearerForRequest(c);
    const subject = toolApprovalSubjectFromAuthHeader(
      c.req.header("authorization"),
    );
    if (subject === "anonymous") throw denied();
    const actorId = await resolvePluginCleanupActor({
      bearer,
      signal: c.req.raw.signal,
    });
    await pluginInstances.closePersistent(
      body.instanceToken,
      {
        actorId,
        projectId: body.projectId,
        workspaceId: body.pluginWorkspace.workspaceId,
        subject,
      },
      c.req.raw.signal,
    );
    return c.json({ ok: true });
  }),
);
routes.post("/app/open", (c) =>
  route(c, async () => {
    const body = handle
      .extend({ toolName: z.string().min(1) })
      .parse(await c.req.json());
    const { bearer, admission, actor } = await identity(c, body);
    const { instance, document } = await readPluginSettingsState(
      body.instanceToken,
      actor,
      c.req.raw.signal,
    );
    if (!document || !instance.activation.settings) throw denied();
    const runtime = createPluginRequestRuntime(
      c,
      admission,
      bearer,
      { hostId: instance.hostId, serverId: instance.owner.serverId },
      instance,
    );
    try {
      const catalog = await runtime.catalog(c.req.raw.signal);
      if (
        resolvePluginSettingsCatalog(catalog)?.revision !==
        instance.activation.settings.revision
      )
        throw denied();
      const action = settingsActionBindings(document, catalog).find(
        (item) => item.name === body.toolName && item.kind === "app",
      );
      if (!action) throw denied();
      const tool = resolvePluginCatalogTool(catalog, body.toolName).tool;
      const uri = pluginResourceUri(tool._meta);
      const resource = await catalog.manager.readResource(
        instance.owner.serverId,
        { uri },
        { signal: c.req.raw.signal },
      );
      const content = resource.contents.find((item) => item.uri === uri);
      const meta = canSkipListingLookup(content?._meta)
        ? undefined
        : await findListingMetaForUri(
            catalog.manager,
            instance.owner.serverId,
            uri,
          );
      const widgetContent = widgetResourceContent(content, meta);
      if (
        !widgetContent.mimeTypeValid ||
        Buffer.byteLength(widgetContent.html, "utf8") > PLUGIN_APP_UI_MAX_BYTES
      )
        throw denied();
      const fresh = await runtime.catalog(c.req.raw.signal);
      if (
        resolvePluginSettingsCatalog(fresh)?.revision !==
          instance.activation.settings.revision ||
        !settingsActionBindings(document, fresh).some(
          (item) =>
            item.name === body.toolName && item.revision === action.revision,
        )
      )
        throw denied();
      // The view's receipt comes before the child's row, so an App whose
      // view is refused leaves no row behind to count against its quota.
      const childToken = newPluginSettingsChildToken();
      const sourceReceipt = await sandboxSourceReceipt(
        c,
        {
          serverId: instance.owner.serverId,
          resourceUri: uri,
          toolCallId: childToken,
        },
        widgetContent.html,
        widgetContent.csp,
        body.projectId,
      );
      await issuePluginSettingsChild(
        body.instanceToken,
        actor,
        await readPluginSettingsState(body.instanceToken, actor, c.req.raw.signal),
        childToken,
        { action: body.toolName, revision: action.revision, resourceUri: uri },
        c.req.raw.signal,
      );
      return c.json({
        childToken,
        resourceUri: uri,
        widgetContent: { ...widgetContent, sourceReceipt },
        toolMetadata: tool._meta,
        appToolsEnabled: fresh.appToolsEnabled,
      });
    } finally {
      await runtime.release();
    }
  }),
);
routes.post("/app/call", (c) =>
  route(c, async () => {
    const body = childHandle
      .extend({
        operationId: z.string().uuid(),
        authorization: pluginOperationAuthorization.optional(),
        resume: settingsContinuation.optional(),
        params: z.object({
          name: z.string().min(1),
          arguments: z.record(z.string(), z.unknown()),
        }),
        approval: z
          .object({ id: z.string(), approved: z.boolean() })
          .optional(),
      })
      .parse(await c.req.json());
    const { bearer, admission, actor } = await identity(c, body);
    const { instance, document } = await readPluginSettingsState(
      body.instanceToken,
      actor,
      c.req.raw.signal,
    );
    if (!document || !instance.activation.settings) throw denied();
    // The action it was opened for. Its Settings App can close it from any
    // replica, so each authorization below reads its row again.
    const child = await readPluginSettingsChild(
      body.childToken,
      actor,
      instance,
      c.req.raw.signal,
    );
    const active = c.req.raw.signal;
    const authorization = await bindPluginOperation(
      c,
      instance,
      settingsOperation(
        instance,
        {
          method: "app/call",
          childToken: body.childToken,
          params: body.params,
        },
        body.operationId,
        document,
      ),
      body.authorization,
      active,
    );
    try {
      const runtime = createPluginRequestRuntime(
        c,
        admission,
        bearer,
        { hostId: instance.hostId, serverId: instance.owner.serverId },
        instance,
      );
      const live = () => {
        active.throwIfAborted();
        pluginInstances.get(body.instanceToken, actor);
      };
      return await invokePluginRequest(c, {
        receiptOnly: authorization.receiptOnly,
        actor,
        owner: instance.owner,
        admission,
        runtime,
        origin: "app",
        invocationId: body.operationId,
        params: body.params,
        approval: body.approval,
        resume: body.resume,
        resolve: async (name, signal, read) => {
          live();
          const catalog = await runtime.catalog(
            AbortSignal.any([signal, active]),
            read,
          );
          await readPluginSettingsChild(
            body.childToken,
            actor,
            instance,
            AbortSignal.any([signal, active]),
          );
          live();
          if (
            resolvePluginSettingsCatalog(catalog)?.revision !==
              instance.activation.settings!.revision ||
            !settingsActionBindings(document, catalog).some(
              (item) =>
                item.name === child.action &&
                item.revision === child.revision &&
                item.kind === "app",
            )
          )
            throw denied();
          return resolvePluginCatalogTool(catalog, name);
        },
        assertLive: live,
        assertOrigin: (resolved) => {
          if (
            !resolved.appToolsEnabled ||
            isWidgetToolBlocked(resolved.tool._meta, resolved.blockModelOnlyCalls)
          )
            throw denied();
        },
        validate: (resolved) =>
          pluginToolCallValidation(
            resolved.tool,
            body.params.arguments,
            () => denied(),
            "app",
          ),
        invoke: (ports, params) =>
          pluginInstances.invoke(
            body.instanceToken,
            actor,
            receiptOnlyPorts(ports, authorization.receiptOnly),
            body.operationId,
            params,
            active,
            "app",
          ),
      });
    } finally {
      authorization.dispose();
    }
  }),
);
routes.post("/app/close", (c) =>
  route(c, async () => {
    const body = childHandle.parse(await c.req.json());
    const bearer = await getConvexBearerForRequest(c);
    const subject = toolApprovalSubjectFromAuthHeader(
      c.req.header("authorization"),
    );
    if (subject === "anonymous") throw denied();
    const actorId = await resolvePluginCleanupActor({
      bearer,
      signal: c.req.raw.signal,
    });
    const cleanup = {
      actorId,
      projectId: body.projectId,
      workspaceId: body.pluginWorkspace.workspaceId,
      subject,
    };
    const parent = await pluginInstances.getPersistent(
      body.instanceToken,
      cleanup,
      c.req.raw.signal,
    );
    await closePluginSettingsChild(
      body.childToken,
      cleanup,
      parent,
      c.req.raw.signal,
    );
    return c.json({ ok: true });
  }),
);
export default routes;
