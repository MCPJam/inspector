import { pinClaudeEvidence } from "../../utils/harness/claude-evidence.js";
import { managedTurnFailureResponse } from "./managed-turn-error.js";
import { prepareTurnAuthorization } from "./turn-authorization.js";
import { TurnResources } from "./resources.js";
import { stripForwardingRequestBody } from "@/shared/forwarding-approval";
import { preparePluginMessageTurn } from "../plugin-host/message.js";
import {
  readOwnedTurnContext,
  pluginContextReferencesSchema,
} from "../plugin-host/turn-context.js";
import {
  globalOwnerAdmission,
  withGlobalOwnerFallback,
} from "../../routes/web/chat-v2-global-owner.js";
import { pluginModelContextPolicy } from "../plugin-host/context-profile.js";
import { shouldDeliverModelContext } from "@/shared/context-delivery";
import { pluginModelContextMessage } from "../../../shared/plugin-model-context.js";
import { toResumeExecutionTarget } from "@/shared/execution-target";
import { capturesModelDispatch } from "@/shared/harness-descriptors";
import { toMintedPageToolRecords } from "@/shared/declared-tools";
import { type Context } from "hono";
import { HOSTED_MODE } from "../../config.js";
import { advertisedPageToolsOnly } from "../../utils/chat-v2-orchestration.js";
import { eventToolsFromBody } from "./event-tools-body.js";
import { eventAtTurnFromBody } from "./event-at-turn-body.js";
import { appMessageAtTurnFromBody } from "./app-message-at-turn-body.js";
import { buildDirectHostConfig } from "../../utils/chat-ingestion.js";
import { resolveHostTraceContext } from "@mcpjam/sdk";
import { streamWebChatTurn } from "../../utils/web-chat-turn.js";
import { captureServerEvent } from "../../utils/analytics.js";
import {
  assertBearerToken,
  readJsonBody,
} from "../../routes/web/auth.js";
import { createHostedRpcLogCollector } from "../../routes/web/hosted-rpc-logs.js";
import { getSpendClientIp } from "../../utils/client-ip.js";
import {
  authChallengeFromMcpProfile,
  toolCallCancellationFromMcpProfile,
} from "../../utils/effective-auth.js";
import { modelResourcesPolicyFromMcpProfile } from "@/shared/mcp-resource-tools";
import { harnessSupportsSkills } from "../../utils/harness/registry.js";
import { runtimeServersAreOverridden } from "../environments/runtime.js";
import { logger } from "../../utils/logger.js";
import { resolveManagedTurnSetup } from "./managed-setup.js";
import { prepareManagedConnections } from "./managed-connections.js";
import { prepareManagedTools } from "./managed-tools.js";
import { playgroundBoxPlan } from "./playground-box-plan.js";
import { startPlaygroundBoxEarly } from "./owned-playground-box.js";
import { TurnTiming } from "../../utils/turn-timing.js";
import { harnessTurnEventSink } from "../../utils/harness/harness-turn-event.js";
import {
  conversationExecutionArgs,
  startBoundConversationExecutionCheck,
} from "../../utils/harness/conversation-execution.js";

export async function handleManagedChatTurn(
  c: Context,
  ingress: "web" | "local" = "web",
  normalizedBody?: Record<string, unknown>,
): Promise<Response> {
  const localIngress = ingress === "local" && !HOSTED_MODE;
  // A harness turn on a local runtime reports the `local` surface itself.
  const timing = new TurnTiming({
    harnessTurnEvent: harnessTurnEventSink(c, "web"),
  });
  // NOTE: This route does NOT use handleRoute() because handleMCPJamFreeChatModel
  // returns a streaming Response. Wrapping it in handleRoute → c.json() would
  // serialize the Response object as '{}' instead of forwarding the stream.
  // Track OAuth server URLs so we can enrich auth errors with redirect info
  let oauthServerUrls: Record<string, string> = {};
  let rpcCollector: ReturnType<typeof createHostedRpcLogCollector> | undefined;
  // The scenario conversation's disposable box, held for this turn: its
  // heartbeat runs until the turn's stream completes, or until a throw below.
  // Releasing it never tears the box down — the next turn reattaches to it.
  const resources = new TurnResources((error) => {
    logger.warn("[chat-v2] turn resource cleanup failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  let streamOwnsResources = false;
  try {
    const bearerToken = assertBearerToken(c);
    const retrySubject = c.get("workosUserId");
    const rawBody = JSON.parse(
      stripForwardingRequestBody(
        JSON.stringify(
          normalizedBody ?? (await readJsonBody<Record<string, unknown>>(c)),
        ),
      ),
    ) as Record<string, unknown>;
    if (
      !localIngress &&
      (rawBody.browserEngine === "local" ||
        c.req.header("x-mcpjam-browser-consent"))
    ) {
      return c.json(
        {
          error: "Local Browser must use the local Inspector chat route",
          code: "browser_location_mismatch",
        },
        409,
      );
    }
    rpcCollector = createHostedRpcLogCollector(rawBody);

    // ── Convex authorization path: guest and signed-in actors ─────
    const setup = await resolveManagedTurnSetup({
      c,
      rawBody,
      bearerToken,
      localIngress,
      rpcCollector,
    });
    if (!setup.value) return setup.response;
    timing.mark("setup");
    let {
      hostedBody,
      initializePins,
      mcpProtocolVersionsByServerId,
      body,
      messages,
      bodyTemperature,
      scenarioId,
      accessVersion,
      surface,
      hostId,
      executionTarget,
      modelDefinition,
      turnMode,
      hostRuntimeConfig,
      harnessHostCapabilities,
      environmentSpec,
      scenarioEnvironment,
      authoritativeConnectionPolicy,
      pinsEnvironment,
      effectiveCapabilities,
      effectiveServerIds,
      effectiveServerNames,
      xaaPolicy,
      resolvedExecution,
      turnSkills,
      clientTurn,
      externalAccountHarnessTurn,
      selected,
      routingSelection,
      temperature,
      turnRail,
      systemPrompt,
      bodyEffort,
      reasoningEffort,
      requireToolApproval,
      respectToolVisibility,
      resolvedProgressiveToolDiscovery,
      modelVisibleMcpToolResults,
      mcpToolResultImageRendering,
      harnessExecutionTarget,
      executionScope,
      scenarioParticipant,
      harnessComputerWorkdir,
      executionBound,
    } = setup.value;
    // The box is the turn's longest wait before the stream: it is booked now,
    // by the same plan the tools stage books it by, and boots while the turn
    // is authorized and its connections are made. The turn's resources own
    // it, so a turn that fails before the tools stage still releases it.
    const boxPlan = playgroundBoxPlan({ c, bearerToken, timing, setup: setup.value });
    const earlyPlaygroundBox = startPlaygroundBoxEarly(
      resources,
      boxPlan.reason,
      boxPlan.args,
      Boolean(c.get("guestId")),
    );

    const turnAuthorization = await prepareTurnAuthorization(c, {
      projectId: hostedBody.projectId, chatSessionId: body.chatSessionId, executionTarget,
      requestId: hostedBody.harnessStartupRequestId,
      harness: resolvedExecution.harness,
    }, resources);
    timing.mark("turnAuthorization");
    const connections = await prepareManagedConnections({
      c,
      localIngress,
      rawBody,
      bearerToken,
      rpcCollector,
      resources,
      setup: setup.value,
      onOAuthServerUrls: (urls) => {
        oauthServerUrls = urls;
      },
    });
    let {
      tasksSeam,
      harnessOwnedInput,
      playgroundProxyForms,
      scopeStepUpResumeRequest,
      scopeStepUpCancelRequest,
      scopeStepUpEnabled,
      convexBearer,
      mrtrAuthPrincipal,
      elicitationBridge,
      localElicitationBridge,
      mrtrBridge,
      taskCreatedBridge,
      modelPluginAdmission,
      modelPluginBearer,
      modelPluginSubject,
      modelToolExecutor,
      modelMrtr,
      isolatedServerIds,
      manager,
      authenticatedUserId,
      refusedServers,
      mrtrEngineResume,
      validatedAppTools,
      validatedPageTools,
      validatedWidgetModelContext,
      presentation,
    } = connections;
    timing.mark("connections");
    // What the turn persists under, and so what its binding check validates.
    // One object feeds both the check below and `persist`, so they agree.
    const executionScopeFields = {
      projectId: hostedBody.projectId,
      chatSessionId: body.chatSessionId,
      scenarioId,
      executionBindingVersion: resolvedExecution.executionBindingVersion,
      ...(executionScope ? { executionScope } : {}),
      ...(resolvedExecution.harness
        ? { harness: resolvedExecution.harness, agentLoop: resolvedExecution.agentLoop }
        : {}),
    };
    // Started now, and awaited where the stream is prepared, only when the
    // backend says the row `bind` would check is already bound (see the helper).
    const executionBinding = startBoundConversationExecutionCheck(
      executionBound,
      conversationExecutionArgs({
        manager,
        scope: executionScopeFields,
        authHeader: c.req.header("authorization"),
        signal: c.req.raw.signal as AbortSignal | undefined,
      }),
    );
    const tools = await prepareManagedTools({
      ...(earlyPlaygroundBox ? { earlyPlaygroundBox } : {}),
      c,
      rawBody,
      bearerToken,
      localIngress,
      resources,
      timing,
      setup: setup.value,
      connections,
    });
    let {
      scenarioBox,
      runtimeSecrets,
      secretsUnavailable,
      markSecretsDelivered,
      sandboxNotices,
      ackSandboxNotices,
      localMachine,
      pageToolsSnapshot,
      builtInTools,
      effectiveSystemPrompt,
    } = tools;
    timing.mark("tools");
    try {
      const sourceType = turnMode === "recorded" ? "scenario" : "direct";
      // Mirrors the sourceType branch — scenario surface stays "scenario", the
      // non-scenario case is the inspector playground. The docs agent has its
      // own route (mcpjam-agent.ts) and never lands here.
      const origin = turnMode === "recorded" ? "scenario" : "playground";
      const isDirectChat = turnMode === "interactive";
      // The Playground's own conversation only, like `eventTools`.
      const eventAtTurn = isDirectChat ? eventAtTurnFromBody(body.eventAtTurn) : undefined;
      const appMessageAtTurn = isDirectChat ? appMessageAtTurnFromBody(body.appMessageAtTurn) : undefined;
      // The turn's servers minus the ones a plugin contributed, for the
      // trace's host config (see where it is built below).
      const pluginServerIdSet = new Set(
        effectiveCapabilities?.pluginServerIds ?? [],
      );
      const hostConfigServerIds = effectiveServerIds.filter(
        (serverId) => !pluginServerIdSet.has(serverId),
      );

      // Server twin of the client's `send_message` — fires even when the
      // browser can't reach PostHog. Identity: guests always resolve (the
      // bearer-auth middleware sets c.get("guestId") before this handler,
      // independent of the authorize exchange); signed-in identity comes from
      // the authorize exchange above. One slice is intentionally not twinned:
      // a signed-in user chatting with ZERO MCP servers selected, where
      // createAuthorizedManager short-circuits before the exchange so no
      // client-matching WorkOS id is available — capturing with the Convex
      // internal id would split the person from their client events. That
      // slice is small (model-only chats are dominated by guests, who are
      // covered) and captureServerEvent drops it rather than mis-attribute;
      // the client `send_message` still fires, so the block-rate ratio stays
      // directionally correct.
      // Environment-target telemetry rides the same event. Recorded here rather
      // than at resolve time so it describes a turn that actually STARTED, and
      // so `skill_delivery` can name the engine that will carry the skills:
      // `harness_unsupported` is the honest answer for a skills-incapable
      // adapter (Codex today) — the skills resolved, and nothing delivered them.
      const skillDelivery = environmentSpec
        ? resolvedExecution.harness
          ? harnessSupportsSkills(resolvedExecution.harness)
            ? "harness"
            : "harness_unsupported"
          : "emulated"
        : undefined;
      captureServerEvent(c, "send_message_server", {
        origin,
        source_type: sourceType,
        ...(environmentSpec
          ? {
              environment_id: environmentSpec.environmentRef.environmentId,
              environment_name: environmentSpec.environmentRef.name,
              environment_revision: environmentSpec.environmentRef.revision,
              environment_host_id: environmentSpec.host.hostId,
              environment_host_config_id:
                environmentSpec.host.hostConfigId ?? null,
              environment_overridden:
                runtimeServersAreOverridden(environmentSpec),
              environment_base_server_count:
                environmentSpec.servers.baseEffectiveServerIds?.length ??
                environmentSpec.servers.effectiveServerIds.length,
              environment_effective_server_count: effectiveServerIds.length,
              environment_skill_count: turnSkills.environmentSkillCount,
              environment_skill_delivery: skillDelivery,
              environment_plugin_version_ids: (
                environmentSpec.pluginVersions ?? []
              ).map((plugin) => plugin.pluginVersionId),
              // INS-3 provenance. Bundle hashes are content addresses, not
              // user data, and are what makes a run attributable to an exact
              // revision. Plugin NAMES are deliberately not emitted (telemetry
              // must carry no user-authored strings).
              environment_plugin_bundle_hashes: (
                environmentSpec.pluginVersions ?? []
              ).map((plugin) => plugin.bundleHash ?? null),
              environment_plugin_server_count:
                effectiveCapabilities?.pluginServerIds.length ?? 0,
              environment_plugin_skill_count:
                effectiveCapabilities?.pluginSkills.length ?? 0,
              environment_capability_problems: (
                effectiveCapabilities?.problems ?? []
              ).map((problem) => problem.code),
              // The Playground's hidden environment (a client's turn), not
              // one a member chose.
              ...(clientTurn ? { environment_hidden: true } : {}),
            }
          : {}),
        // Environment-BACKED SCENARIO turn (live-follow). A deliberately
        // smaller slice than the environment-target block above: the payload
        // carries no host/plugin provenance (the backend already re-gated
        // plugins before serving it), and `environment_name` is user-authored
        // so it is not emitted from a share-link-reachable turn.
        ...(scenarioEnvironment
          ? {
              scenario_environment_backed: true,
              environment_id: scenarioEnvironment.environmentRef.environmentId,
              environment_revision: scenarioEnvironment.environmentRef.revision,
              environment_effective_server_count: effectiveServerIds.length,
              environment_skill_count: turnSkills.environmentSkillCount,
            }
          : {}),
      });

      const deliverContext = shouldDeliverModelContext(hostRuntimeConfig?.mcpProfile);
      const contextReferences = pluginContextReferencesSchema.parse(
        deliverContext ? body.pluginContextReferences ?? [] : [],
      );
      const globalContextReferences = pluginContextReferencesSchema.parse(
        deliverContext ? body.pluginGlobalContextReferences ?? [] : [],
      );
      // Global Apps live in their own workspace and bind to this chat's turn.
      const globalPluginAdmission = globalOwnerAdmission(
        modelPluginAdmission,
        body.pluginGlobalWorkspace,
      );
      if (
        (contextReferences.length || globalContextReferences.length) &&
        (!modelPluginAdmission || !modelPluginBearer || !modelPluginSubject)
      )
        throw new Error("App context unavailable for this chat");
      const readTurnContext = async (
        references: string[],
        admission: NonNullable<typeof modelPluginAdmission>,
      ) =>
        readOwnedTurnContext({
          c,
          references,
          admission,
          bearer: admission.getAuthorization ? await admission.getAuthorization() : modelPluginBearer!,
          actor: {
            actorId: admission.actorId,
            projectId: admission.projectId,
            workspaceId: admission.workspaceId,
            subject: modelPluginSubject!,
          },
        });
      // One budget over both owners: the chat client's, read for this turn.
      const pluginContext = pluginModelContextMessage(
        [
          ...(contextReferences.length
            ? await readTurnContext(contextReferences, modelPluginAdmission!)
            : []),
          ...(globalContextReferences.length && globalPluginAdmission
            ? await readTurnContext(
                globalContextReferences,
                globalPluginAdmission,
              )
            : []),
        ],
        pluginModelContextPolicy(hostRuntimeConfig).turnMaxBytes,
      );
      const appMessages = await withGlobalOwnerFallback(
        async (admission) =>
          preparePluginMessageTurn({
            c,
            intent: body.pluginMessage,
            messages: messages as import("ai").UIMessage[],
            hostId:
              typeof hostRuntimeConfig?.hostId === "string"
                ? hostRuntimeConfig.hostId
                : undefined,
            serverIds: effectiveServerIds,
            threadId: body.chatSessionId,
            admission,
            bearer: admission?.getAuthorization ? await admission.getAuthorization() : modelPluginBearer,
          }),
        modelPluginAdmission,
        body.pluginMessage === undefined ? undefined : globalPluginAdmission,
      );
      const response = await streamWebChatTurn({
        manager,
        prepare: {
          ...(modelToolExecutor ? { modelToolExecutor } : {}),
          selectedServerIds: effectiveServerIds,
          modelDefinition,
          ...(routingSelection
            ? { routingSelection, routingSelectionOrigin: selected.origin }
            : {}),
          systemPrompt: effectiveSystemPrompt,
          temperature,
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          // Only a temperature sent ALONGSIDE a body effort counts as
          // explicit: a host default (or the slider value a client sends with
          // a host's saved effort) yields to the effort, an explicit pair is
          // refused on the direct rail.
          ...(turnMode === "interactive" &&
          bodyEffort.effort !== undefined &&
          bodyTemperature !== undefined
            ? { explicitTemperature: bodyTemperature }
            : {}),
          requireToolApproval,
          respectToolVisibility,
          runUnloadedToolCalls: resolvedExecution.runUnloadedToolCalls,
          modelVisibleMcpToolResults,
          // Server-resolved, never from the body, and authoritative whenever a
          // host config resolved: an EMPTY record means "cancels normally" and
          // must still be sent, or the connection's stale connect-time copy
          // would win and a toggle switched back on would keep suppressing.
          ...(hostRuntimeConfig
            ? {
                toolCallCancellation:
                  toolCallCancellationFromMcpProfile(
                    (hostRuntimeConfig as { mcpProfile?: unknown }).mcpProfile,
                  ) ?? {},
                modelResources: modelResourcesPolicyFromMcpProfile(
                  hostRuntimeConfig.mcpProfile,
                ),
              }
            : {}),
          // Server-resolved, never from the body, and always set: whether
          // this client sends trace context. No host resolved is MCPJam's own.
          traceContextHostSends:
            resolveHostTraceContext(hostRuntimeConfig).toolCalls,
          customProviders: body.customProviders,
          ...(localIngress &&
          (turnRail === "local" ||
            (turnRail === "own-key" && Boolean(body.apiKey)))
            ? {
                directProvider: {
                  apiKey: body.apiKey,
                  baseUrls: {
                    ollama: body.ollamaBaseUrl,
                    azure: body.azureBaseUrl,
                  },
                  customProviders: body.customProviders,
                },
              }
            : {}),
          uiMessages: appMessages,
          ...(pluginContext ? { pluginContext } : {}),
          ...(resolvedExecution.harness
            ? {
                harness: resolvedExecution.harness,
                agentLoop: resolvedExecution.agentLoop,
                ...(harnessExecutionTarget ? { harnessExecutionTarget } : {}),
                requireNativeToolDiscovery: resolvedExecution.requireNativeToolDiscovery,
                harnessHostCapabilities,
                harnessStartupRequestId: hostedBody.harnessStartupRequestId,
              }
            : {}),
          ...(tasksSeam ? { tasks: tasksSeam } : {}),
          ...(resolvedProgressiveToolDiscovery !== undefined
            ? {
                progressiveToolDiscovery: {
                  enabled: resolvedProgressiveToolDiscovery,
                },
              }
            : {}),
          appTools: validatedAppTools,
          pageTools: validatedPageTools,
          // MCP Events tools are the Playground's: a study has no Events pane.
          ...(presentation.modelTools.playgroundTools
            ? { eventTools: eventToolsFromBody(body.eventTools) }
            : {}),
          widgetModelContext: deliverContext ? validatedWidgetModelContext : [],
          ...(builtInTools ? { builtInTools } : {}),
          // GROW THE TOOL SET AS THE PAGE CHANGES. The model navigates on one
          // step and the tools it needs exist only from the next; a
          // turn-start-only set would mean a turn per page.
          //
          // The persisted record is re-read here rather than captured at turn
          // start, so a reopened conversation shows the set the turn ENDED
          // with — which is the one the last steps actually used.
          onPageToolNamesReserved: (reserved) => {
            tools.reservedAgainstPageTools = reserved;
          },
          ...(tools.pageToolRefresh
            ? {
                refreshTools: async (ctx: { signal?: AbortSignal }) => {
                  const refresh =
                    await tools.pageToolRefresh!.refreshPageTools(ctx);
                  tools.advertisedPageTools =
                    tools.pageToolRefresh!.currentPageTools();
                  tools.advertisedPageToolsBinding =
                    tools.pageToolRefresh!.currentPageToolsBinding();
                  return refresh as never;
                },
              }
            : {}),
          // COMP-16: root the harness Shell at the host-configured working
          // directory — the same `computer.workdir` the bash tool runs in.
          ...(harnessComputerWorkdir
            ? { computerWorkdir: harnessComputerWorkdir }
            : {}),
          // The turn's one skill plan, made for the engine that runs it.
          skills: turnSkills.skills,
          skillsSurface: turnMode === "recorded" ? "scenario" : "playground",
          isolatedServers: {
            serverIds: isolatedServerIds,
            refused: refusedServers,
          },
        },
        persist: {
          getAuthorization: turnAuthorization?.getAuthorization,
          ...(executionTarget.kind !== "scenario" && !c.get("guestId") && typeof retrySubject === "string" ? { retryOwner: { subject: retrySubject, projectId: hostedBody.projectId } } : {}),
          requireNativeToolDiscovery: resolvedExecution.requireNativeToolDiscovery,
          ...executionScopeFields,
          executionTarget: toResumeExecutionTarget(executionTarget),
          sourceType,
          origin,
          ...(turnMode === "recorded" && surface ? { surface } : {}),
          accessVersion,
          // The conversation's box: its binding for a harness turn, and its
          // heartbeat to stop when the turn's stream completes.
          ...(scenarioBox ? { scenarioBox } : {}),
          ...(scenarioParticipant ? { scenarioParticipant: true } : {}),
          authenticatedUserId,
          ...(sourceType === "direct" && typeof hostRuntimeConfig?.hostId === "string" ? { hostId: hostRuntimeConfig.hostId } : hostId ? { hostId } : {}),
          ...(resolvedExecution.hostPolicy.hostStyle ? { hostStyle: resolvedExecution.hostPolicy.hostStyle } : {}),
          originalMessages: messages,
          ...(resolvedExecution.harness && harnessExecutionTarget
            ? { harnessExecutionTarget }
            : {}),
          // The pinned plugin versions that fork an incompatible resumed
          // sandbox. The plan itself reaches the harness through `prepare`.
          ...(turnSkills.capabilities
            ? { effectiveCapabilities: turnSkills.capabilities }
            : {}),
          ...(turnSkills.turnProvenance
            ? { turnProvenance: turnSkills.turnProvenance }
            : {}),
          ...(eventAtTurn ? { eventAtTurn } : {}),
          ...(appMessageAtTurn ? { appMessageAtTurn } : {}),
          ...(environmentSpec ? { setupEnvironment: environmentSpec } : {}),
          // A study whose Library could not be read ran with unknown skills.
          setupSkillProvenanceIncomplete:
            turnMode === "recorded" && turnSkills.skillsUnread === true,
          // Ad-hoc overrides are not represented by a saved client snapshot.
          setupConnectionPolicyIncomplete:
            !authoritativeConnectionPolicy &&
            (initializePins !== undefined ||
              mcpProtocolVersionsByServerId !== undefined ||
              xaaPolicy != null),
          // WHAT THIS TURN ACTUALLY ADVERTISED from the page. Written down
          // rather than re-derived, so a reopened conversation shows the tools
          // the model really had rather than the ones the browser has now.
          // A THUNK: the set is read when the turn is persisted, not when
          // these options are built. On a turn that navigated the two differ,
          // and the later one is the one its last steps actually used.
          // A turn that started with no snapshot but grew tools mid-turn has
          // a record worth keeping too — the refresher's, read at persist time.
          ...(pageToolsSnapshot || tools.pageToolRefresh
            ? {
                pageToolsAtTurn: () =>
                  toMintedPageToolRecords(
                    // Filtered by the same collision policy the model's set
                    // was, so the record cannot name a tool the model was
                    // never actually offered.
                    tools.reservedAgainstPageTools
                      ? advertisedPageToolsOnly(
                          tools.advertisedPageTools,
                          tools.reservedAgainstPageTools,
                        )
                      : tools.advertisedPageTools,
                    tools.advertisedPageToolsBinding ?? pageToolsSnapshot,
                  ),
              }
            : {}),
          // PROJECT SECRETS: the id only, never the resolved spec. The harness
          // turn fetches this environment's materialized secrets from Convex
          // with the END USER'S OWN bearer, so the backend decides which of
          // them that user's session receives — this process cannot ask for
          // somebody else's. Absent ⇒ no grant.
          ...(environmentSpec && (pinsEnvironment || externalAccountHarnessTurn)
            ? {
                environmentId: environmentSpec.environmentRef.environmentId,
                persistEnvironmentPin: pinsEnvironment,
              }
            : {}),
          // Already resolved above, so the turn helper does not re-fetch:
          // presence is semantic, and one fetch is what keeps the scrubber's
          // registry and the box's environment describing the same set.
          ...(runtimeSecrets !== null ? { runtimeSecrets } : {}),
          // Distinguishes "there are none" from "we could not find out". Only
          // the second forks the session — see the fetch site above.
          ...(secretsUnavailable ? { secretsUnavailable: true } : {}),
          ...(markSecretsDelivered
            ? { onSecretEnvDelivered: markSecretsDelivered }
            : {}),
          ...(isDirectChat ? { directVisibility: body.directVisibility } : {}),
          ...(isDirectChat && body.rewind ? { rewind: body.rewind } : {}),
          ...(isDirectChat && body.multiModel
            ? { multiModel: body.multiModel }
            : {}),
          // Hosted sessions finally honor the CAS the client already sends.
          // Read from the SCHEMA-VALIDATED body, not the raw cast one.
          ...(hostedBody.expectedVersion !== undefined
            ? { expectedVersion: hostedBody.expectedVersion }
            : {}),
          // Closure receives `resolvedTemperature` from inside the helper,
          // preserving the legacy behavior where chat-v2 fed the post-
          // prepare resolved temperature into `buildDirectHostConfig`.
          hostConfig: isDirectChat
            ? ({ resolvedTemperature }) =>
                buildDirectHostConfig({
                  modelId: String(modelDefinition.id),
                  // Phase 3: real host style flows from the chat tab; old
                  // inspector builds omit it and the backend defaults to
                  // 'claude' (no more legacy 'direct' hostStyle in new traces).
                  hostStyle: body.hostStyle,
                  systemPrompt,
                  requestedTemperature: temperature,
                  resolvedTemperature,
                  requireToolApproval,
                  requireNativeToolDiscovery: resolvedExecution.requireNativeToolDiscovery,
                  respectToolVisibility,
                  modelVisibleMcpToolResults:
                    resolvedExecution.modelVisibleMcpToolResults,
                  mcpToolResultImageRendering:
                    resolvedExecution.mcpToolResultImageRendering,
                  // Plugin servers stay out: ingestion's server-scope check
                  // refuses a plugin id in a host config (lifecycle bypass),
                  // and would drop the trace's whole host config with it.
                  selectedServerIds: hostConfigServerIds,
                })
            : null,
          selectedServerNames: effectiveServerNames,
          selectedServerIds: effectiveServerIds,
          // Plugin-contributed servers ran this turn but are never written
          // into the durable resume instruction: a plugin's membership is
          // decided by its environment at LAUNCH (lifecycle re-checked), so a
          // stored id would outlive a disable/uninstall — and a Playground's
          // ephemeral plugin narrowing would become the session's permanent
          // server set. See `resumableServers`.
          ...(effectiveCapabilities &&
          effectiveCapabilities.pluginServerIds.length > 0
            ? { nonResumableServerIds: effectiveCapabilities.pluginServerIds }
            : {}),
          // Persisted resume config keeps the RAW user prompt; the blueprint
          // env block is turn-injected (added to `prepare` above), not user
          // configuration — otherwise a resumed turn would carry stale image
          // context and re-append it. Matches the mcp chat-v2 route.
          systemPrompt,
          temperature,
          requireToolApproval,
          mcpToolResultImageRendering,
          respectToolVisibility,
        },
        runtime: {
          claudeEvidence: ingress === "web" && !normalizedBody &&
            turnMode === "interactive" && surface === undefined && !scenarioId &&
            !scenarioParticipant && !externalAccountHarnessTurn && !harnessExecutionTarget &&
            capturesModelDispatch(resolvedExecution.harness) && boxPlan.reason === "conversation" &&
            scenarioBox && body.chatSessionId
            ? pinClaudeEvidence(c, hostedBody.projectId, body.chatSessionId, scenarioBox.binding.sandboxRowId)
            : undefined,
          turnAuthorization,
          turnTiming: timing,
          isGuest: Boolean(c.get("guestId")),
          hostedMode: HOSTED_MODE,
          ...(executionBinding ? { executionBinding } : {}),
          authHeader: c.req.header("authorization"),
          clientIp: getSpendClientIp(c),
          abortSignal: c.req.raw.signal as AbortSignal | undefined,
          rpcCollector,
          elicitationBridge,
          harnessOwnedInput,
          playgroundProxyForms,
          // One-time sandbox notices PEEKED from the control plane above (the
          // stream writer doesn't exist yet at provision time). Flushed once
          // the writer is ready, and acked only for the chunks that actually
          // made it out — an unacked notice is re-delivered, never lost.
          ...(sandboxNotices ? { sandboxNotices } : {}),
          ...(ackSandboxNotices ? { ackSandboxNotices } : {}),
          ...(mrtrBridge ? { mrtrBridge } : {}),
          ...(modelMrtr ? { modelFormBridge: modelMrtr } : {}),
          ...(taskCreatedBridge ? { taskCreatedBridge } : {}),
          ...(mrtrEngineResume ? { mrtrResume: mrtrEngineResume } : {}),
          // Mid-session sign-in: the host's reaction is read per turn from
          // the server-resolved host config, never the body; no host means
          // the spec defaults. Without a chat session the turn cannot save
          // the call, so a Connect card is display-only (see `scopeStepUp`).
          authChallenge: {
            policy: hostRuntimeConfig
              ? authChallengeFromMcpProfile(
                  (hostRuntimeConfig as { mcpProfile?: unknown }).mcpProfile,
                )
              : undefined,
          },
          ...(scopeStepUpEnabled && convexBearer
            ? {
                scopeStepUp: {
                  bearer: convexBearer,
                  authPrincipal: mrtrAuthPrincipal,
                  ...(scopeStepUpResumeRequest
                    ? { resumeRequest: scopeStepUpResumeRequest }
                    : {}),
                  ...(scopeStepUpCancelRequest
                    ? { cancelRequest: scopeStepUpCancelRequest }
                    : {}),
                },
              }
            : {}),
          c,
          onStreamWriterReady: (writer) => {
            localElicitationBridge?.attachStreamWriter(writer);
            localMachine?.emitBrowserReadiness?.(writer);
          },
          dispose: () => resources.dispose(),
        },
      });
      timing.mark("streamPreparation");
      streamOwnsResources = true;
      return resources.response(response, c.req.raw.signal, {
        "Server-Timing": timing.serverTiming(),
      });
    } catch (error) {
      // The bridge can hold rows created before the throw (e.g. an elicitation
      // during a tool call that then failed); withdraw them so no answerable
      // prompt outlives the turn.
      await resources.dispose();
      throw error;
    }
  } catch (error) {
    await resources.dispose();
    return managedTurnFailureResponse(c, error, oauthServerUrls, rpcCollector);
  } finally {
    if (!streamOwnsResources) await resources.dispose();
  }
}
