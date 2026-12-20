/**
 * Project and server resolution shared by every platform operation module.
 *
 * Separate from `operations.ts` so an operation module beside it can import
 * these without importing `operations.ts` back: that file builds its input
 * schemas at module load, so a value cycle through it would read a schema
 * before it exists and throw at import.
 */
import { z } from "zod";
import type { PlatformApiClient } from "./client.js";
import type { PlatformOperationContext } from "./operations.js";
import type { PlatformResourceRef } from "./permalinks.js";
import { resolveByIdOrName, resolutionError } from "./resource-selectors.js";
import {
  projectResolutionError,
  resolveProject,
  type SelectedProjectInfo,
} from "./show-servers.js";
import type { PlatformProject, PlatformProjectServer } from "./types.js";

export const PROJECT_SELECTOR_DESCRIPTION =
  "Project name or ID. Defaults to the most recently updated accessible project.";

// Unlike the listing operations, the run-polling reads do NOT default the
// project: a run is an existing resource in one specific project, and
// guessing "most recently updated" makes a run in any other project read as
// NOT_FOUND. run_eval_suite and list_eval_suite_runs return the resolved
// project precisely so callers can address the polls exactly.
export const RUN_PROJECT_DESCRIPTION =
  "Project the run belongs to (name or ID), as returned by run_eval_suite or list_eval_suite_runs.";

/** One eval run, addressed in its own project. */
export const evalRunScopedInput = z.object({
  project: z.string().trim().min(1).describe(RUN_PROJECT_DESCRIPTION),
  runId: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Eval run ID, as returned by run_eval_suite or list_eval_suite_runs."
    ),
});

export type EvalRunScopedInput = z.infer<typeof evalRunScopedInput>;

/**
 * Resolve the caller's project selector, and REPORT what it resolved to.
 *
 * The report is the reason this is the one shared resolution path: a selector
 * is usually a name, or absent entirely, so the project id exists only here.
 * Firing `onScopeResolved` at the single point where resolution succeeds is
 * what lets an adapter build a permalink for the project the operation
 * actually read, instead of one it guessed — and doing it here rather than at
 * 154 call sites is what stops half of them from forgetting.
 */
export async function resolveProjectOrThrow(
  context: Pick<
    PlatformOperationContext,
    "client" | "signal" | "onScopeResolved" | "previewOrganizationId"
  >,
  selector: string | undefined
): Promise<{ project: PlatformProject; sortedProjects: PlatformProject[] }> {
  const { client, signal, onScopeResolved } = context;
  const page = await client.listProjects({}, { signal });
  let projects = page.items;
  const { previewOrganizationId } = context;
  if (previewOrganizationId !== undefined) {
    // An exact ID must not fall back to a same-named project in another org.
    const exact = projects.find((project) => project.id === selector?.trim());
    if (exact && exact.organizationId !== previewOrganizationId) {
      throw projectResolutionError(
        "Project not found in the selected organization."
      );
    }
    projects = projects.filter(
      (project) => project.organizationId === previewOrganizationId
    );
  }
  const resolution = resolveProject(projects, selector);
  if (!resolution.ok) {
    throw projectResolutionError(resolution.message);
  }
  reportResolvedScope(onScopeResolved, resolution.project);
  return {
    project: resolution.project,
    sortedProjects: resolution.sortedProjects,
  };
}

/**
 * Deliver the resolved-scope receipt, best-effort.
 *
 * A caller's own synchronous failure is the caller's problem, not a reason to
 * fail an operation that already succeeded — the same contract
 * `notifyDisclosure` keeps one screen up.
 */
function reportResolvedScope(
  onScopeResolved: PlatformOperationContext["onScopeResolved"],
  project: PlatformProject
): void {
  if (!onScopeResolved) return;
  try {
    onScopeResolved({
      projectId: project.id,
      ...(project.organizationId
        ? { organizationId: project.organizationId }
        : {}),
    });
  } catch {
    // Best-effort by contract.
  }
}

export function toSelectedProjectInfo(
  project: PlatformProject
): SelectedProjectInfo {
  return {
    id: project.id,
    name: project.name,
    organizationId: project.organizationId ?? "",
  };
}

export const SERVER_SELECTOR_DESCRIPTION =
  "Server name or ID, as saved in the project.";

export const serverScopedInput = z.object({
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(PROJECT_SELECTOR_DESCRIPTION),
  server: z.string().trim().min(1).describe(SERVER_SELECTOR_DESCRIPTION),
});

export type ServerScopedInput = z.infer<typeof serverScopedInput>;

export type ResolvedServerInfo = { id: string; name: string };

/**
 * Resolve a server selector (id or name) to a saved server. Reads of stored
 * server data use this directly; they work for any transport.
 */
export async function resolveSavedServer(
  client: PlatformApiClient,
  project: PlatformProject,
  selector: string,
  signal: AbortSignal | undefined
): Promise<PlatformProjectServer> {
  const page = await client.listProjectServers(
    { projectId: project.id },
    { signal }
  );
  return resolveByIdOrName(
    page.items,
    selector,
    "Server",
    `project "${project.name}"`
  );
}

/**
 * Resolve a server selector and require it to be hosted-operable: live ops
 * connect from the hosted runtime, which can never spawn stdio servers.
 * Failing here is deterministic and names the reason, instead of a
 * downstream connect error.
 */
export async function resolveLiveServer(
  client: PlatformApiClient,
  project: PlatformProject,
  selector: string,
  signal: AbortSignal | undefined
): Promise<PlatformProjectServer> {
  const server = await resolveSavedServer(client, project, selector, signal);
  if (server.transportType === "stdio" || !server.url) {
    throw resolutionError(
      `Server "${selector.trim()}" can't run hosted operations: ${
        server.transportType === "stdio"
          ? "stdio servers are not supported on the hosted platform"
          : "it has no URL"
      }.`
    );
  }
  return server;
}

export function toServerInfo(
  server: PlatformProjectServer
): ResolvedServerInfo {
  return { id: server.id, name: server.name };
}

export type ServerResult = {
  project: SelectedProjectInfo;
  server: ResolvedServerInfo;
};

/** Resolve the project and saved server an operation on stored data reads. */
export async function resolveServerScope(
  input: { project?: string; server: string },
  context: PlatformOperationContext
): Promise<{
  client: PlatformApiClient;
  scope: { projectId: string; serverId: string };
  result: ServerResult;
  server: PlatformProjectServer;
}> {
  const { client, signal, onScopeResolved } = context;
  const { project } = await resolveProjectOrThrow(
    { client, signal, onScopeResolved },
    input.project
  );
  // Stored data exists for every transport, stdio included, so this does not
  // require a hosted-operable server the way live operations do.
  const server = await resolveSavedServer(
    client,
    project,
    input.server,
    signal
  );
  return {
    client,
    scope: { projectId: project.id, serverId: server.id },
    result: {
      project: toSelectedProjectInfo(project),
      server: toServerInfo(server),
    },
    server,
  };
}

export function serverPermalink(result: ServerResult): PlatformResourceRef[] {
  return [
    {
      type: "project_server",
      id: result.server.id,
      projectId: result.project?.id,
      label: `Open ${result.server.name}`,
    },
  ];
}
