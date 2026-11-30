import {
  PlatformApiError,
  projectResolutionError,
  resolveProject,
  type PlatformApiClient,
  type PlatformOperation,
} from "@mcpjam/sdk/platform";

async function resolveEnabledEnvironmentProject(
  client: PlatformApiClient,
  selector: string | undefined,
  signal: AbortSignal
): Promise<string> {
  const [projects, report] = await Promise.all([
    client.listProjects({}, { signal }),
    client.getMyFeatures({ signal }),
  ]);
  const resolution = resolveProject(projects.items, selector);
  if (!resolution.ok) throw projectResolutionError(resolution.message);
  const project = resolution.project;
  const enabled = project.organizationId
    ? report.organizations.some(
        (organization) =>
          organization.organizationId === project.organizationId &&
          organization.enabled.includes("environments")
      )
    : false;
  if (enabled) return project.id;

  throw new PlatformApiError(
    "Environments are not available for this organization. Contact MCPJam to enable the Environments feature.",
    "FORBIDDEN",
    {
      status: 403,
      details: { code: "FEATURE_UNAVAILABLE", feature: "environments" },
    }
  );
}

export async function executeEnvironmentOperation<
  TInput extends { project?: string },
  TOutput,
>(
  client: PlatformApiClient,
  selector: string | undefined,
  signal: AbortSignal,
  operation: PlatformOperation<TInput, TOutput>,
  input: TInput
): Promise<TOutput> {
  const project = await resolveEnabledEnvironmentProject(
    client,
    selector,
    signal
  );
  return operation.execute({ ...input, project }, { client, signal });
}
