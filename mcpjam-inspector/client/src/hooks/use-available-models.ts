import { hasReadyOrgDefault } from "@/components/chat-v2/shared/org-ai-policy";
import { useCursorModels } from "./use-cursor-models";
import { claudeWebModelRows, withClaudeWebRows } from "@/lib/claude-web-models";
import { useMemo } from "react";
import { useIsMemberActor } from "@/hooks/use-is-member-actor";
import type { ModelDefinition } from "@/shared/types";
import { useSharedAppState } from "@/state/app-state-context";
import { findProjectByAnyId } from "@/state/app-types";
import { useAiProviderKeys } from "@/hooks/use-ai-provider-keys";
import { useCustomProviders } from "@/hooks/use-custom-providers";
import { useHostedOrgModelConfig } from "@/hooks/use-hosted-org-model-config";
import { useDetectedOllamaModels } from "@/hooks/use-detected-ollama-models";
import { composeAvailableModels } from "@/components/chat-v2/shared/available-models";
import { orgRequiresOwnKeys } from "@/shared/org-ai-key-policy";
import {
  useCreditOrganizationId,
  useFreeTierOnly,
  useOutOfCreditsLock,
} from "@/hooks/useCreditBalance";
import { useHostedModelCatalog } from "@/hooks/use-hosted-model-catalog";
import { useOrgModelsHandoff } from "@/hooks/use-org-models-handoff";
import { useModelSelectionsCapability } from "@/hooks/use-project-environment-capability";

/**
 * Models the current user can pick on any model-picker surface (eval suite
 * and judge editors, the client builder's Agent tab, …): project-scoped org
 * provider config with org-wide fallback, local BYOK/custom providers,
 * locally-detected Ollama, and guest locks — the same
 * `composeAvailableModels` pipeline the Playground chat runs.
 *
 * The Playground itself doesn't call this hook (scenario embeds resolve a
 * host-provided project context first; see ChatTabV2 → useChatSession), but
 * it composes the identical pipeline, so pickers fed by either path offer
 * the same list.
 */
export function useAvailableModels(options?: {
  /**
   * Project to scope the org provider config to — either an inspector-local
   * `appState.projects` key or a Convex/shared project id (eval surfaces
   * carry `convexProjectId` from App.tsx; run rows store the Convex id).
   * Defaults to the active project. Pass it when the surface is pinned to
   * a specific project — e.g. an eval run's project — rather than whatever
   * project is globally active.
   */
  projectId?: string | null;
  harnessTargets?: readonly ({ harnessId: string } | null | undefined)[];
  /**
   * Model ids the surface has saved. While the organization requires its own
   * keys, one it no longer offers stays in the list as an
   * `orgKeysDisallowedRow` instead of vanishing, so the surface keeps it
   * selected; pickers show it only on the trigger, as a warning.
   */
  savedModelIds?: readonly (string | null | undefined)[];
}): {
  availableModels: ModelDefinition[];
  /**
   * The scoped organization requires its own provider keys for AI features:
   * the list holds only organization models (and may be empty).
   */
  requireOrgKeys: boolean;
  orgDefaultReady: boolean;
  /**
   * Opens the scoped organization's AI providers. Present only while the
   * organization requires its own keys and the viewer may manage its
   * providers: a picker with no organization model then offers "Add a
   * provider" instead of "Ask an organization admin". Absent otherwise, so a
   * picker off the policy looks as it always has.
   */
  onManageOrgProviders?: () => void;
  /**
   * Opens the scoped organization's AI providers for a viewer who may manage
   * them, under any key policy: a model search with no match offers "Add a
   * provider" from it. `null` when that organization offers this viewer none.
   */
  onAddProvider: (() => void) | null;
  /**
   * Whether this deployment stores a saved model selection beside a model id
   * (`getCapabilities.modelSelections` for the scoped project). A picker that
   * saves a `ModelSelection` sends it only when this is true.
   */
  modelSelectionsSupported: boolean;
  /** Why the MCPJam rows are locked ("Out of MCPJam credits · resets in
   * 3h"), or null while the org can spend. */
  outOfCreditsReason: string | null;
  creditOrganizationId?: string;
  /**
   * The organization's key policy has not answered yet, or it is on and the
   * selections capability has not. `requireOrgKeys` reads false until then,
   * so a surface that writes a model from this list waits for this to clear.
   */
  pending: boolean;
} {
  const appState = useSharedAppState();
  const scopedProjectId =
    options?.projectId ?? appState.activeProjectId ?? null;
  const scopedProject = findProjectByAnyId(appState.projects, scopedProjectId);
  const convexProjectId =
    scopedProject?.sharedProjectId ?? options?.projectId ?? null;
  const organizationId = scopedProject?.organizationId ?? null;

  const isMemberActor = useIsMemberActor();
  const hostedOrgModelConfig = useHostedOrgModelConfig({
    projectId: convexProjectId,
    organizationId,
  });

  const {
    hasToken,
    getOpenRouterSelectedModels,
    getOllamaBaseUrl,
    getAzureBaseUrl,
  } = useAiProviderKeys();
  const { customProviders } = useCustomProviders();
  const { isOllamaRunning, ollamaModels } =
    useDetectedOllamaModels(getOllamaBaseUrl);
  // Why the MCPJam rows are locked ("… · resets in 3h"), or null.
  const creditOrganizationId = useCreditOrganizationId(organizationId);
  const outOfCreditsLock = useOutOfCreditsLock(creditOrganizationId);
  const outOfCreditsReason = outOfCreditsLock?.reason ?? null;
  const freeTierOnly = useFreeTierOnly(organizationId);
  const { hostedCatalog } = useHostedModelCatalog();
  const modelSelectionsCapability =
    useModelSelectionsCapability(convexProjectId);
  const modelSelectionsSupported = modelSelectionsCapability === true;
  const manageOrgProviders = useOrgModelsHandoff(organizationId);
  const savedModelIdsKey = (options?.savedModelIds ?? [])
    .filter((id): id is string => typeof id === "string" && id.length > 0)
    .join("\u0001");
  const savedModelIds = useMemo(
    () => (savedModelIdsKey ? savedModelIdsKey.split("\u0001") : undefined),
    [savedModelIdsKey],
  );

  const cursor = useCursorModels(convexProjectId, options?.harnessTargets?.some((target) => target?.harnessId === "cursor") === true, savedModelIds);
  const baseModels = useMemo(
    () =>
      composeAvailableModels({
        orgConfig: hostedOrgModelConfig,
        isAuthenticated: isMemberActor === true,
        isOllamaRunning,
        ollamaModels,
        hasToken,
        getOpenRouterSelectedModels,
        getAzureBaseUrl,
        customProviders,
        outOfCreditsLock,
        freeTierOnly,
        hostedCatalog,
        savedModelIds,
      }),
    [
      hostedOrgModelConfig,
      isMemberActor,
      isOllamaRunning,
      ollamaModels,
      hasToken,
      getOpenRouterSelectedModels,
      getAzureBaseUrl,
      customProviders,
      outOfCreditsLock,
      freeTierOnly,
      hostedCatalog,
      savedModelIds,
    ]
  );

  const requireOrgKeys = orgRequiresOwnKeys(hostedOrgModelConfig);
  const pending =
    hostedOrgModelConfig?.pending === true ||
    (requireOrgKeys && modelSelectionsCapability === undefined);
  const claudeWeb = options?.harnessTargets?.some((target) => target?.harnessId === "claude-web") === true;
  const claudeWebModels = useMemo(
    () => (claudeWeb ? claudeWebModelRows(savedModelIds) : []),
    [claudeWeb, savedModelIds],
  );
  return {
    availableModels: withClaudeWebRows([...baseModels, ...cursor.models], claudeWebModels),
    modelSelectionsSupported,
    outOfCreditsReason,
    creditOrganizationId,
    requireOrgKeys,
    orgDefaultReady:
      requireOrgKeys &&
      hasReadyOrgDefault(hostedOrgModelConfig?.aiReadiness?.operations),
    pending: pending || cursor.pending,
    ...(requireOrgKeys && manageOrgProviders
      ? { onManageOrgProviders: manageOrgProviders }
      : {}),
    onAddProvider: manageOrgProviders ?? null,
  };
}
