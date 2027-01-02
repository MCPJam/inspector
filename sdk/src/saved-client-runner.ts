import { nodeBackendFetch } from "./deployment/node-backend-fetch.js";
import { resolveDeployment } from "./deployment/resolve.js";
import { PlatformApiClient } from "./platform/client.js";
import type { MCPClientManager } from "./mcp-client-manager/MCPClientManager.js";
import { HostRunner } from "./HostRunner.js";
import {
  canonicalizeHostConfigV2,
  canonicalizeModelSelection,
} from "./host-config/canonicalize.js";
import { canonicalToPublic } from "./host-config/host.js";
import type { HostConfigInputV2 } from "./host-config/types.js";
import type {
  ModelSelection,
  ModelSelectionSource,
} from "./host-config/model-selection.js";
import type { SelectedEvalClient } from "./eval-reporting-types.js";

export interface EvalSuiteClientOptions {
  /**
   * Saved client name or ID. The latest version is read once per run.
   *
   * Pass several to run the suite against each of them in parallel. Each
   * client uploads its own run, and the runs share one run group in MCPJam.
   */
  client: string | readonly string[];
  projectId: string;
  apiKey: string;
  /** Servers and their connections are owned by the test code. */
  manager: MCPClientManager;
  /** MCPJam app origin, for example https://app.mcpjam.com. */
  baseUrl?: string;
}

/** Also bounds setup operations that do not themselves accept a signal. */
export async function abortableSetup<T>(
  operation: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason ?? new Error("Test run cancelled"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([operation, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * Thrown when a saved client's `modelSelection` names credentials
 * `runWithClient` cannot use. The runner only has the hosted MCPJam rail (the
 * caller's MCPJam API key), so an `org` or `local` selection — or a STORED
 * legacy one (`source: "legacy"`, which means "own key only") — is refused
 * rather than silently run on MCPJam's key as a bare model id.
 */
export class UnsupportedModelSelectionError extends Error {
  readonly source: Exclude<ModelSelectionSource, "hosted"> | "legacy";
  readonly modelId: string;

  constructor(
    source: Exclude<ModelSelectionSource, "hosted"> | "legacy",
    modelId: string
  ) {
    super(
      `runWithClient only runs hosted MCPJam models; this client's model selection "${modelId}" uses source "${source}" (${
        source === "org"
          ? "an organization provider connection"
          : source === "local"
            ? "a local provider"
            : source === "account"
              ? "the client runtime's own account"
              : "your own provider key only"
      }), which it cannot honour. Run this client from MCPJam, or save it with a hosted model.`
    );
    this.name = "UnsupportedModelSelectionError";
    this.source = source;
    this.modelId = modelId;
  }
}

function isLegacySelectionLike(
  value: unknown
): value is { source: "legacy"; modelId: string } {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as { source?: unknown }).source === "legacy" &&
    typeof (value as { modelId?: unknown }).modelId === "string"
  );
}

/** One saved client — what a single run resolves. */
export type EvalSuiteSingleClientOptions = Omit<
  EvalSuiteClientOptions,
  "client"
> & { client: string };

export async function createSavedClientRunner(
  input: EvalSuiteSingleClientOptions,
  signal: AbortSignal
): Promise<{ executor: HostRunner; selectedClient: SelectedEvalClient }> {
  // One server for the client read and the model lease, by the shared order.
  const deployment = resolveDeployment({
    baseUrl: input.baseUrl,
    credential: "api-key",
  });
  const api = new PlatformApiClient({
    getAuth: () => input.apiKey,
    baseUrl: deployment.apiUrl,
    fetch: nodeBackendFetch(),
  });
  const client = await abortableSetup(
    api.getClient(
      { projectId: input.projectId, client: input.client },
      { signal }
    ),
    signal
  );
  signal.throwIfAborted();
  if (
    !client.configId ||
    !client.versionId ||
    !Number.isSafeInteger(client.versionNumber) ||
    client.versionNumber! < 1
  ) {
    throw new Error(
      "This client has no recorded version. Update the MCPJam backend and save the client before running SDK tests."
    );
  }
  const config = structuredClone(client.config);
  if (
    config.computer ||
    config.browserProfileId ||
    (config.harness && config.harness !== "emulated") ||
    (Array.isArray(config.builtInToolIds) && config.builtInToolIds.length) ||
    (config.skillSelection as { skillIds?: unknown[] } | undefined)?.skillIds
      ?.length ||
    config.requireToolApproval
  ) {
    throw new Error(
      "This client requires a runtime feature unsupported by runWithClient (computer/browser, built-in tools, saved skills, or interactive approval). Use a client configured for code-connected MCP servers."
    );
  }
  // The saved selection says whose credentials serve the model. It gets the
  // canonicalizer's own check first — valid shape, and `modelSelection.modelId`
  // equal to the stored `modelId` — so a selection naming a different model
  // than the one about to run is an error, not silently ignored. This runner
  // only has the hosted MCPJam rail, so any other source is refused — never
  // downgraded to the bare id (which would run on MCPJam's key). A hosted
  // selection runs exactly as a bare id did, PLUS its settings: they are
  // applied (below) rather than deleted with the selection, because running a
  // saved `reasoningEffort: "high"` client at the model's default and reporting
  // it as that client is the silent drop this runner must not do. Only after
  // those checks is the selection itself dropped: the id below is rewritten to
  // its `mcpjam/` form, which the canonicalizer would (correctly) refuse to
  // agree with.
  const savedSelection = (config as { modelSelection?: unknown })
    .modelSelection;
  // A store-once backend computes `modelId` on the response; read the
  // selection's own id when an older shape omits it.
  const selectionModelId =
    savedSelection !== null &&
    typeof savedSelection === "object" &&
    typeof (savedSelection as { modelId?: unknown }).modelId === "string"
      ? (savedSelection as { modelId: string }).modelId
      : undefined;
  if (
    (typeof config.modelId !== "string" || config.modelId.trim() === "") &&
    selectionModelId
  ) {
    (config as { modelId?: unknown }).modelId = selectionModelId;
  }
  let savedSettings: ModelSelection["settings"];
  if (isLegacySelectionLike(savedSelection)) {
    // "Own key only": never run on the caller's MCPJam key.
    throw new UnsupportedModelSelectionError("legacy", savedSelection.modelId);
  }
  if (savedSelection !== undefined) {
    const selection = canonicalizeModelSelection(
      config.modelId as string,
      savedSelection as HostConfigInputV2["modelSelection"]
    )!;
    if (selection.source !== "hosted") {
      throw new UnsupportedModelSelectionError(
        selection.source,
        selection.modelId
      );
    }
    savedSettings = selection.settings;
  }
  delete (config as { modelSelection?: unknown }).modelSelection;
  // The conversion marker beside the selection describes the stored row, not
  // the host this run builds.
  delete (config as { modelSelectionOrigin?: unknown }).modelSelectionOrigin;
  let model = String(config.modelId ?? "").replace(/^mcpjam\//, "");
  if (!model.includes("/")) {
    if (model.startsWith("claude-")) model = `anthropic/${model}`;
    else if (model.startsWith("gpt-5")) model = `openai/${model}`;
  }
  if (!/^(anthropic\/claude-|openai\/gpt-5)/.test(model)) {
    throw new Error(
      `runWithClient supports MCPJam Claude and GPT-5 models; client model "${model}" is unsupported.`
    );
  }
  // Connection policy belongs to the code's already-connected manager. Saved
  // server IDs and connection overrides must not be replayed against local IDs.
  const serverIds = [...input.manager.listServers()];
  for (const id of serverIds) {
    if (input.manager.getConnectionStatus(id) !== "connected") {
      throw new Error(
        `Connect MCP server "${id}" before calling runWithClient.`
      );
    }
  }
  const host = canonicalToPublic(
    canonicalizeHostConfigV2({
      ...config,
      modelId: `mcpjam/${model}`,
      // Local browser availability is a UI preference, not a runtime requirement.
      localBrowserEnabled: false,
      serverIds,
      optionalServerIds: [],
      connectionDefaults: { headers: {}, requestTimeout: 10000 },
      clientCapabilities: {},
      mcpProfile: (config.mcpProfile as { apps?: unknown } | undefined)?.apps
        ? {
            profileVersion: 1,
            apps: (config.mcpProfile as { apps: unknown }).apps,
          }
        : undefined,
      serverConnectionOverrides: undefined,
    } as unknown as HostConfigInputV2)
  );
  const tools = await abortableSetup(
    input.manager.getToolsForAiSdk(host.servers, {
      includeAppOnly: host.respectToolVisibility === false,
      modelVisibleMcpToolResults: host.modelVisibleMcpToolResults,
    }),
    signal
  );
  signal.throwIfAborted();
  return {
    executor: new HostRunner({
      host,
      systemPrompt: host.systemPrompt,
      // The selection's settings beat the host default (the same order every
      // other route resolves them in). An effort replaces the temperature —
      // a selection carrying both must not hand both on — and a model with no
      // effort control refuses here, before any spend.
      ...(savedSettings?.reasoningEffort !== undefined
        ? { reasoningEffort: savedSettings.reasoningEffort }
        : { temperature: savedSettings?.temperature ?? host.temperature }),
      tools,
      // A saved client left on Auto stores no value, and hosted runs of it
      // apply the Auto thresholds; read it the same way here.
      progressiveToolDiscoveryWhenUnset: "auto",
      apiKey: input.apiKey,
      mcpClientManager: input.manager,
      mcpjamProject: input.projectId,
      baseUrls: { mcpjam: deployment.baseUrl },
    }),
    selectedClient: {
      id: client.id,
      name: client.name,
      configId: client.configId,
      versionId: client.versionId,
      versionNumber: client.versionNumber!,
    },
  };
}
