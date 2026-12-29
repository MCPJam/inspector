import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { ConnectionsByServerId, MCPClientManager } from "@mcpjam/sdk";
import {
  listAllResources,
  listAllResourceTemplates,
  readResource,
} from "@mcpjam/sdk/operations";
import { needsApprovalFor } from "@/shared/tool-approval";
import { isMrtrSuspendSignalShape } from "@/shared/mrtr-continuation";
import {
  isUiResourceUri,
  MCP_RESOURCE_TOOL_NAMES,
  modelResourcesPolicyFromMcpProfile,
  truncateMiddleForModel,
  type ModelResourcesPolicy,
} from "@/shared/mcp-resource-tools";
import { toolOrigin } from "@/shared/tool-origin";
import type { ChatOrigin } from "../chat-origin.js";
import { isScopeStepUpSuspendSignal } from "../scope-step-up-continuation.js";
import { toToolError } from "./mcpjam.js";

function isTurnSuspendSignal(error: unknown): boolean {
  return isMrtrSuspendSignalShape(error) || isScopeStepUpSuspendSignal(error);
}

const MCP_RESOURCE_TOOL_ORIGINS: ReadonlySet<ChatOrigin> = new Set([
  "playground",
  "swarm",
  "eval",
]);

export const mcpResourceToolsEnabledFor = (origin: ChatOrigin): boolean =>
  MCP_RESOURCE_TOOL_ORIGINS.has(origin);

/**
 * The names under which MCPJam's own resource tools sit in a prepared tool
 * set. A server's own tool that shares a name is not one of them.
 */
export const builtInMcpResourceToolNames = (
  tools: Record<string, unknown>,
): string[] =>
  MCP_RESOURCE_TOOL_NAMES.filter(
    (name) => toolOrigin(name, tools[name] as object | undefined) === "builtin",
  );

export interface McpResourceServerEntry {
  name: string;
  connectionKey: string;
}

export interface ResolveMcpResourceServersInput {
  manager: MCPClientManager;
  serverIds: readonly string[];
  groups?: ConnectionsByServerId;
  labels?: Record<string, string>;
  unavailable?: Iterable<string>;
}

/**
 * Turns the turn's selected servers and connection groups into unique,
 * host-labelled server names for the built-in MCP resource tools.
 *
 * Uses the host's own label (`serverNames[id] ?? serverLabels[id] ?? id`),
 * never `serverInfo.name`. Multi-account servers appear once per connection as
 * `Name (account label)`. Duplicate names across servers are disambiguated
 * with `Name (id)`.
 */
export function resolveMcpResourceServers(
  input: ResolveMcpResourceServersInput,
): McpResourceServerEntry[] {
  const skipped = new Set(input.unavailable ?? []);
  const raw: Array<{
    candidate: string;
    connectionKey: string;
    disambiguator: string;
  }> = [];

  for (const serverId of new Set(input.serverIds)) {
    if (skipped.has(serverId)) continue;
    const baseLabel = input.labels?.[serverId]?.trim() || serverId;
    const connections = input.groups?.[serverId];
    if (connections && connections.length > 0) {
      const active = connections.filter((c) => input.manager.hasServer(c.key));
      if (active.length === 0) continue;
      if (active.length === 1) {
        raw.push({
          candidate: baseLabel,
          connectionKey: active[0].key,
          disambiguator: serverId,
        });
      } else {
        for (const connection of active) {
          raw.push({
            candidate: `${baseLabel} (${connection.label})`,
            connectionKey: connection.key,
            disambiguator: connection.connectionId || connection.key,
          });
        }
      }
      continue;
    }
    if (!input.manager.hasServer(serverId)) continue;
    raw.push({
      candidate: baseLabel,
      connectionKey: serverId,
      disambiguator: serverId,
    });
  }

  const counts = new Map<string, number>();
  for (const entry of raw) {
    counts.set(entry.candidate, (counts.get(entry.candidate) ?? 0) + 1);
  }

  const used = new Set<string>();
  const resolved: McpResourceServerEntry[] = raw.map((entry) => {
    let name =
      (counts.get(entry.candidate) ?? 0) > 1
        ? `${entry.candidate} (${entry.disambiguator})`
        : entry.candidate;
    if (used.has(name)) {
      let suffix = 2;
      while (used.has(`${name} #${suffix}`)) {
        suffix += 1;
      }
      name = `${name} #${suffix}`;
    }
    used.add(name);
    return { name, connectionKey: entry.connectionKey };
  });

  resolved.sort((a, b) => a.name.localeCompare(b.name));
  return resolved;
}

export interface CreateMcpResourceToolsOptions {
  manager: MCPClientManager;
  servers: readonly McpResourceServerEntry[];
  /** The client's saved setting. Absent: every tool, `ui://` hidden. */
  policy?: ModelResourcesPolicy;
  requireToolApproval?: boolean;
  abortSignal?: AbortSignal;
}

function hasResourcesCapability(
  manager: MCPClientManager,
  connectionKey: string,
): boolean {
  return Boolean(manager.getServerCapabilities(connectionKey)?.resources);
}

/**
 * Built-in MCP resource tools (`list_mcp_resources`,
 * `list_mcp_resource_templates`, `read_mcp_resource`), modeled after Codex's
 * resource tools and tagged `_toolOrigin: "builtin"` with no `_serverId`.
 */
export function createMcpResourceTools(
  options: CreateMcpResourceToolsOptions,
): ToolSet {
  const { manager, servers, requireToolApproval, abortSignal } = options;
  if (servers.length === 0) return {};
  const policy = options.policy ?? modelResourcesPolicyFromMcpProfile(undefined);
  const isListed = (uri: string) =>
    !policy.omitUiFromLists || !isUiResourceUri(uri);

  const sortedServers = [...servers].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const serverNames = sortedServers.map((s) => s.name) as [
    string,
    ...string[],
  ];
  const serverByName = new Map(
    sortedServers.map((s) => [s.name, s.connectionKey]),
  );
  const needsApproval = needsApprovalFor(
    "never",
    requireToolApproval === true,
  );

  const listResourcesTool = tool({
    description:
      "Lists resources provided by MCP servers. Resources allow servers to share data that provides context to language models, such as files, database schemas, or application-specific information. Prefer resources over web search when possible.",
    inputSchema: z.object({
      server: z
        .enum(serverNames)
        .optional()
        .describe(
          "Optional MCP server name to filter resources by. If omitted, lists resources from all connected servers.",
        ),
    }),
    needsApproval,
    execute: async ({ server }, callOptions) => {
      const signal = callOptions?.abortSignal ?? abortSignal;
      if (signal?.aborted) {
        return { error: "Resource listing was cancelled." };
      }

      let targets: readonly McpResourceServerEntry[];
      if (server !== undefined) {
        const connectionKey = serverByName.get(server);
        if (!connectionKey) {
          return { error: `Unknown MCP server '${server}'.` };
        }
        targets = [{ name: server, connectionKey }];
      } else {
        targets = sortedServers;
      }

      const capable = targets.filter((entry) =>
        hasResourcesCapability(manager, entry.connectionKey),
      );
      const settled = await Promise.all(
        capable.map(async (entry) => {
          try {
            const { resources } = await listAllResources(manager, {
              serverId: entry.connectionKey,
              signal,
            });
            const filtered = resources
              .filter((r) => isListed(r.uri))
              .map((r) => ({ server: entry.name, ...r }));
            return { resources: filtered, error: undefined };
          } catch (error) {
            if (isTurnSuspendSignal(error)) throw error;
            return {
              resources: [],
              error: {
                server: entry.name,
                error: toToolError(
                  error,
                  `Failed to list resources from '${entry.name}'.`,
                ).error,
              },
            };
          }
        }),
      );

      const resources = settled.flatMap((item) => item.resources);
      const errors = settled.flatMap((item) =>
        item.error ? [item.error] : [],
      );
      return truncateMiddleForModel(
        errors.length > 0 ? { resources, errors } : { resources },
      );
    },
  });

  const listResourceTemplatesTool = tool({
    description:
      "Lists resource templates provided by MCP servers. Parameterized resource templates allow servers to share data that takes parameters and provides context to language models, such as files, database schemas, or application-specific information. Prefer resource templates over web search when possible.",
    inputSchema: z.object({
      server: z
        .enum(serverNames)
        .optional()
        .describe(
          "Optional MCP server name to filter resource templates by. If omitted, lists resource templates from all connected servers.",
        ),
    }),
    needsApproval,
    execute: async ({ server }, callOptions) => {
      const signal = callOptions?.abortSignal ?? abortSignal;
      if (signal?.aborted) {
        return { error: "Resource template listing was cancelled." };
      }

      let targets: readonly McpResourceServerEntry[];
      if (server !== undefined) {
        const connectionKey = serverByName.get(server);
        if (!connectionKey) {
          return { error: `Unknown MCP server '${server}'.` };
        }
        targets = [{ name: server, connectionKey }];
      } else {
        targets = sortedServers;
      }

      const capable = targets.filter((entry) =>
        hasResourcesCapability(manager, entry.connectionKey),
      );
      const settled = await Promise.all(
        capable.map(async (entry) => {
          try {
            const { resourceTemplates } = await listAllResourceTemplates(
              manager,
              {
                serverId: entry.connectionKey,
                signal,
              },
            );
            const filtered = resourceTemplates
              .filter((t) => isListed(t.uriTemplate))
              .map((t) => ({ server: entry.name, ...t }));
            return { resourceTemplates: filtered, error: undefined };
          } catch (error) {
            if (isTurnSuspendSignal(error)) throw error;
            return {
              resourceTemplates: [],
              error: {
                server: entry.name,
                error: toToolError(
                  error,
                  `Failed to list resource templates from '${entry.name}'.`,
                ).error,
              },
            };
          }
        }),
      );

      const resourceTemplates = settled.flatMap(
        (item) => item.resourceTemplates,
      );
      const errors = settled.flatMap((item) =>
        item.error ? [item.error] : [],
      );
      return truncateMiddleForModel(
        errors.length > 0
          ? { resourceTemplates, errors }
          : { resourceTemplates },
      );
    },
  });

  const readResourceTool = tool({
    description:
      "Read a specific resource from an MCP server given the server name and resource URI.",
    inputSchema: z.object({
      server: z
        .enum(serverNames)
        .describe(
          "MCP server name as returned by list_mcp_resources or list_mcp_resource_templates.",
        ),
      uri: z
        .string()
        .min(1)
        .describe(
          "Resource URI to read. Must be one of the URIs returned by list_mcp_resources or match a template from list_mcp_resource_templates.",
        ),
    }),
    needsApproval,
    execute: async ({ server, uri }, callOptions) => {
      const signal = callOptions?.abortSignal ?? abortSignal;
      if (signal?.aborted) {
        return { error: "Resource read was cancelled." };
      }

      const connectionKey = serverByName.get(server);
      if (!connectionKey) {
        return { error: `Unknown MCP server '${server}'.` };
      }
      if (!hasResourcesCapability(manager, connectionKey)) {
        return {
          error: `MCP server '${server}' does not declare the resources capability.`,
        };
      }

      try {
        const { content } = await readResource(manager, {
          serverId: connectionKey,
          uri,
          signal,
        });
        return truncateMiddleForModel({
          server,
          uri,
          contents: content.contents,
        });
      } catch (error) {
        if (isTurnSuspendSignal(error)) throw error;
        if (signal?.aborted) {
          return { error: "Resource read was cancelled." };
        }
        return toToolError(
          error,
          `Failed to read resource '${uri}' from '${server}'.`,
        );
      }
    },
  });

  const result: ToolSet = {
    ...(policy.list ? { list_mcp_resources: listResourcesTool } : {}),
    ...(policy.templates
      ? { list_mcp_resource_templates: listResourceTemplatesTool }
      : {}),
    ...(policy.read ? { read_mcp_resource: readResourceTool } : {}),
  };
  for (const name of Object.keys(result)) {
    Object.assign(result[name]!, { _toolOrigin: "builtin" as const });
  }
  return result;
}
