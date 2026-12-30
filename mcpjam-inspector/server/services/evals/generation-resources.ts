import type { MCPClientManager } from "@mcpjam/sdk";
import {
  listAllResources,
  listAllResourceTemplates,
} from "@mcpjam/sdk/operations";
import {
  isListedForModel,
  MODEL_OUTPUT_CAP,
  modelResourcesPolicyFromMcpProfile,
  type ModelResourcesPolicy,
} from "@/shared/mcp-resource-tools";
import type {
  ServerToolSnapshot,
  ServerToolSnapshotServer,
  SnapshotListing,
} from "../../utils/export-helpers.js";
import { createMcpResourceTools } from "../../utils/built-in-tools/mcp-resource-tools.js";
import { snapshotCaptureError } from "../../utils/listing-refusal.js";
import { logger } from "../../utils/logger.js";
import { harnessOfHostConfig } from "./harness-admission.js";

/** Keeps entries while they fit in `chars`; one that does not is skipped. */
function withinChars(chars: number): (entry: object) => boolean {
  let left = chars;
  return (entry) => {
    const size = JSON.stringify(entry).length;
    if (size > left) return false;
    left -= size;
    return true;
  };
}

/**
 * MCP's `title` is for display and `name` for programs, so a case written
 * around a `name` like "refund-policy" would look for a word that no answer
 * says.
 */
const asPeopleReadIt = ({
  name,
  title,
  description,
  mimeType,
}: SnapshotListing & { title?: string }): SnapshotListing => ({
  name: title ?? name,
  description,
  mimeType,
});

async function listForGeneration(
  manager: MCPClientManager,
  serverId: string,
  policy: ModelResourcesPolicy,
  chars: number,
): Promise<Pick<ServerToolSnapshotServer, "resources" | "resourceTemplates">> {
  const orNone = async <T>(list: Promise<T[]>): Promise<T[]> => {
    try {
      return await list;
    } catch (error) {
      logger.warn("[evals] Could not list resources for case generation", {
        serverId,
        error: snapshotCaptureError(error),
      });
      return [];
    }
  };
  const [resources, templates] = await Promise.all([
    policy.list
      ? orNone(listAllResources(manager, { serverId }).then((r) => r.resources))
      : [],
    policy.templates
      ? orNone(
          listAllResourceTemplates(manager, { serverId }).then(
            (r) => r.resourceTemplates,
          ),
        )
      : [],
  ]);
  const fits = withinChars(chars);
  return {
    resources: resources
      .filter((entry) => isListedForModel(entry.uri, policy))
      .map((entry) => ({ uri: entry.uri, ...asPeopleReadIt(entry) }))
      .filter(fits),
    resourceTemplates: templates
      .filter((entry) => isListedForModel(entry.uriTemplate, policy))
      .map((entry) => ({
        uriTemplate: entry.uriTemplate,
        ...asPeopleReadIt(entry),
      }))
      .filter(fits),
  };
}

/**
 * Adds what a generated case needs to cover MCP resources: each server's
 * resource list, never the contents, and MCPJam's own tools that read them.
 * Both follow the client the cases will run with, so no case expects a read
 * that client's model cannot make.
 *
 * "Generate" covers resources only when no server has a tool. A written plan
 * says itself what to test, so an import gets them either way.
 */
export async function addResourcesForGeneration(
  snapshot: ServerToolSnapshot,
  manager: MCPClientManager,
  loadClientConfig: () => Promise<Record<string, unknown>>,
  source: "generate" | "import" = "generate",
): Promise<ServerToolSnapshot> {
  if (
    source === "generate" &&
    snapshot.servers.some((server) => server.tools.length > 0)
  ) {
    return snapshot;
  }
  const offering = snapshot.servers.filter(
    (server) => server.initialize?.capabilities?.resources,
  );
  if (offering.length === 0) return snapshot;

  let config: Record<string, unknown>;
  try {
    config = await loadClientConfig();
  } catch (error) {
    logger.warn("[evals] Generating cases without resources: no client", {
      error: error instanceof Error ? error.message : String(error),
    });
    return snapshot;
  }
  // A harness finds and reads resources with its own tools.
  if (harnessOfHostConfig(config)) return snapshot;

  const policy = modelResourcesPolicyFromMcpProfile(config.mcpProfile);
  const chars = Math.floor(MODEL_OUTPUT_CAP / offering.length);
  const lists = new Map(
    await Promise.all(
      offering.map(
        async ({ serverId }) =>
          [
            serverId,
            await listForGeneration(manager, serverId, policy, chars),
          ] as const,
      ),
    ),
  );
  if (
    ![...lists.values()].some(
      (list) => list.resources?.length || list.resourceTemplates?.length,
    )
  ) {
    return snapshot;
  }

  // In a run a server's own tool wins over MCPJam's tool of the same name.
  const taken = new Set(
    snapshot.servers.flatMap((server) => server.tools.map((tool) => tool.name)),
  );
  const builtInTools = Object.entries(
    createMcpResourceTools({
      manager,
      policy,
      servers: offering.map(({ serverId }) => ({
        name: serverId,
        connectionKey: serverId,
      })),
    }),
  ).flatMap(([name, { description }]) =>
    typeof description === "string" && !taken.has(name)
      ? [{ name, description }]
      : [],
  );
  if (builtInTools.length === 0) return snapshot;

  return {
    ...snapshot,
    servers: snapshot.servers.map((server) => ({
      ...server,
      ...lists.get(server.serverId),
    })),
    builtInTools,
  };
}
