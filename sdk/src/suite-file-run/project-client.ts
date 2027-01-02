/**
 * The saved client `mcpjam test` runs a suite file on, picked the way a
 * hosted run of the same file picks it (`mcpjam cloud eval run --file`): the
 * client the file names in `target.hosts`, else the project's default client.
 *
 * The client is read as saved, edits included, from the project's client
 * list (`isDefault`) and the client's detail. What this machine can't give a
 * client is left out of its config and said in a note; a client this runner
 * can't execute at all (a custom agent loop) is refused, as a hosted run
 * refuses it.
 */

import { nodeBackendFetch } from "../deployment/node-backend-fetch.js";
import {
  hostConnectionProfile,
  type HostConnectionProfile,
} from "../host-config/host-connection.js";
import { PlatformApiClient } from "../platform/client.js";
import { PlatformApiError } from "../platform/errors.js";
import type { PlatformClientDetail } from "../platform/types.js";
import type { HostJson } from "../host-config/public-types.js";
import { setupStep } from "./deadline.js";
import { refusal, SuiteFileRunError } from "./errors.js";
import type { SuiteFilePlan } from "./preflight.js";
import type { McpjamInferenceConnection } from "./types.js";

/** A client of the project, ready for the engine. */
export type ResolvedProjectClient = {
  /** `file`: named in `target.hosts`. `default`: the project's default client. */
  source: "file" | "default";
  id: string;
  name: string;
  configId?: string;
  versionNumber?: number;
  /** The client's config with what this run supplies itself left out. */
  json: Record<string, unknown>;
  connection: HostConnectionProfile;
  /** The real agent the client runs in the app (`harness`), if any. */
  harness?: string;
  /** What this run leaves out of the client, for the run's warnings. */
  notes: string[];
};

export type ProjectClientResolution =
  | { ok: true; client: ResolvedProjectClient }
  /** No client could be read; the run uses the app's seed client and says why. */
  | { ok: false; reason: string };

/** The file names a client this run can't use: refused before the run. */
export class ProjectClientRefusal extends Error {
  constructor(
    message: string,
    readonly kind: "notFound" | "unsupported"
  ) {
    super(message);
    this.name = "ProjectClientRefusal";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The client's config without what the run brings or this machine lacks. */
function localClientConfig(detail: PlatformClientDetail): {
  json: Record<string, unknown>;
  harness?: string;
  notes: string[];
  allVisibleSkills: boolean;
} {
  const json = structuredClone(detail.config);
  const notes: string[] = [];
  // The suite's targets are the servers; the case's model is the model.
  delete json.serverIds;
  delete json.optionalServerIds;
  delete json.serverConnectionOverrides;
  delete json.modelSelection;
  delete json.modelSelectionOrigin;
  if (json.computer != null || json.browserProfileId != null) {
    notes.push("its computer and browser, which run only in MCPJam's cloud");
  }
  delete json.computer;
  delete json.browserProfileId;
  const selection = json.skillSelection;
  const skills = isRecord(selection) ? selection.skillIds : undefined;
  if (Array.isArray(skills) && skills.length > 0) {
    notes.push(SKILLS_NOTE);
  }
  delete json.skillSelection;
  const harness =
    typeof json.harness === "string" && json.harness !== "emulated"
      ? json.harness
      : undefined;
  return {
    json,
    ...(harness ? { harness } : {}),
    notes,
    // No saved choice, or "all visible": the app loads every skill the
    // project shows, so whether anything is left out depends on the project.
    allVisibleSkills:
      selection == null ||
      (isRecord(selection) && selection.mode === "all-visible"),
  };
}

const SKILLS_NOTE = "its saved skills, which a local run doesn't load";

/** Whether the project shows any skill; unknown counts as yes, so it is said. */
async function projectHasSkills(
  api: PlatformApiClient,
  projectId: string,
  signal: AbortSignal
): Promise<boolean> {
  try {
    const page = await api.listProjectSkills({ projectId }, { signal });
    return page.items.length > 0;
  } catch {
    signal.throwIfAborted();
    return true;
  }
}

export async function resolveProjectClient(args: {
  connection: McpjamInferenceConnection;
  /** `target.hosts`; the first is the client this run uses. */
  declaredHosts: ReadonlyArray<{ name: string; id?: string }>;
  signal: AbortSignal;
  fetch?: typeof fetch;
}): Promise<ProjectClientResolution> {
  const api = new PlatformApiClient({
    baseUrl: `${args.connection.baseUrl}/api/v1`,
    getAuth: args.connection.getAuth,
    fetch: nodeBackendFetch(args.fetch),
    ...(args.connection.headers
      ? { extraHeaders: { ...args.connection.headers } }
      : {}),
  });
  const projectId = args.connection.projectId;
  const named = args.declaredHosts[0];
  let detail: PlatformClientDetail;
  let source: ResolvedProjectClient["source"];
  if (named) {
    source = "file";
    const reference = named.id ?? named.name;
    try {
      detail = await api.getClient(
        { projectId, client: reference },
        { signal: args.signal }
      );
    } catch (error) {
      if (error instanceof PlatformApiError && error.status === 404) {
        throw new ProjectClientRefusal(
          `target.hosts names the client "${reference}", which this project doesn't have.`,
          "notFound"
        );
      }
      throw error;
    }
  } else {
    source = "default";
    let page;
    try {
      page = await api.listClients({ projectId }, { signal: args.signal });
    } catch (error) {
      args.signal.throwIfAborted();
      return {
        ok: false,
        reason: `the project's clients could not be read (${error instanceof Error ? error.message : String(error)})`,
      };
    }
    const chosen = page.items.find((item) => item.isDefault === true);
    if (!chosen) {
      return {
        ok: false,
        reason:
          "this MCPJam server doesn't say which client is the project's default",
      };
    }
    try {
      detail = await api.getClient(
        { projectId, client: chosen.id },
        { signal: args.signal }
      );
    } catch (error) {
      args.signal.throwIfAborted();
      return {
        ok: false,
        reason: `the project's default client could not be read (${error instanceof Error ? error.message : String(error)})`,
      };
    }
  }
  if (typeof detail.config.agentLoop === "string") {
    throw new ProjectClientRefusal(
      `The client "${detail.name}" runs a custom agent loop, which an eval can't run (a hosted run refuses it too).`,
      "unsupported"
    );
  }
  const local = localClientConfig(detail);
  if (
    local.allVisibleSkills &&
    (await projectHasSkills(api, projectId, args.signal))
  ) {
    local.notes.push(SKILLS_NOTE);
  }
  if (named && args.declaredHosts.length > 1) {
    local.notes.push(
      `the file's other clients (${args.declaredHosts
        .slice(1)
        .map((host) => host.name)
        .join(", ")}), which only \`mcpjam cloud eval run --file\` runs`
    );
  }
  return {
    ok: true,
    client: {
      source,
      id: detail.id,
      name: detail.name,
      ...(detail.configId ? { configId: detail.configId } : {}),
      ...(detail.versionNumber !== undefined
        ? { versionNumber: detail.versionNumber }
        : {}),
      json: local.json,
      connection: hostConnectionProfile(local.json),
      ...(local.harness ? { harness: local.harness } : {}),
      notes: local.notes,
    },
  };
}

/** A run's plan, with the project's client once it is read (`withProjectClient`). */
export type ClientPlan = SuiteFilePlan & { client?: ResolvedProjectClient };

/**
 * What tool discovery reads from the config the run uses: a `--host`
 * template's, else the project client's, so the catalog the cases are checked
 * against matches what the engine runs.
 */
export function discoveryConfig(
  plan: ClientPlan
): Pick<
  Partial<HostJson>,
  "respectToolVisibility" | "modelVisibleMcpToolResults"
> {
  // The client's saved config is the same host-config DTO a template carries.
  return (
    plan.host?.json ??
    (plan.client?.json as Partial<HostJson> | undefined) ??
    {}
  );
}

/**
 * The plan with the project's client the app's engine runs it on, read before
 * the run starts: a client the file names but this run can't use is refused
 * before anything is paid for. Says in `warnings` what the run leaves out.
 */
export async function withProjectClient(
  plan: SuiteFilePlan,
  args: {
    connection: McpjamInferenceConnection;
    signal: AbortSignal;
    warnings: string[];
  }
): Promise<ClientPlan> {
  let resolution: ProjectClientResolution;
  try {
    resolution = await setupStep(
      "Reading the project's client",
      plan.settings.setupTimeoutMs,
      args.signal,
      (signal) =>
        resolveProjectClient({
          connection: args.connection,
          declaredHosts: plan.declaredHosts,
          signal,
        })
    );
  } catch (error) {
    if (args.signal.aborted || error instanceof SuiteFileRunError) throw error;
    throw refusal(
      error instanceof ProjectClientRefusal
        ? {
            code: "TARGET_UNSUPPORTED",
            phase: "setup",
            category: error.kind === "notFound" ? "usage" : "unsupported",
            summary: error.message,
            problems: [],
          }
        : {
            code: "PLATFORM_UNAVAILABLE",
            phase: "setup",
            category: "setup",
            summary: `The client the file names could not be read: ${error instanceof Error ? error.message : String(error)}`,
            problems: [],
            cause: error,
          }
    );
  }
  if (!resolution.ok) {
    args.warnings.push(
      `The cases ran on the default client's starting settings (Claude style, temperature 0.7): ${resolution.reason}.`
    );
    return plan;
  }
  const { client } = resolution;
  if (client.notes.length > 0) {
    args.warnings.push(
      `The cases ran on the client "${client.name}" without ${client.notes.join("; ")}.`
    );
  }
  if (client.harness) {
    args.warnings.push(
      `The client "${client.name}" runs ${client.harness} in the app; this run emulated it with a model.`
    );
  }
  return { ...plan, client };
}

/** What the report says about the client: the emulated template, or the project's client. */
export function reportedHost(plan: ClientPlan) {
  const profile = plan.host?.connection ?? plan.client?.connection;
  const clientInfo = profile?.clientInfo as
    { name?: unknown; version?: unknown } | undefined;
  const { client } = plan;
  return {
    host: {
      templateId: plan.host?.id ?? null,
      ...(client
        ? {
            client: {
              id: client.id,
              name: client.name,
              source: client.source,
              ...(client.configId ? { configId: client.configId } : {}),
              ...(client.versionNumber !== undefined
                ? { versionNumber: client.versionNumber }
                : {}),
            },
          }
        : {}),
      ...(clientInfo && typeof clientInfo.name === "string"
        ? {
            clientInfo: {
              name: clientInfo.name,
              ...(typeof clientInfo.version === "string"
                ? { version: clientInfo.version }
                : {}),
            },
          }
        : {}),
      ...(profile?.supportedProtocolVersions
        ? { supportedProtocolVersions: [...profile.supportedProtocolVersions] }
        : {}),
    },
    declaredHosts: plan.declaredHosts.map((entry, index) => ({
      ...entry,
      executed: index === 0 && client?.source === "file",
    })),
  };
}
