/**
 * The clients of an evaluation report's checkpoint 2, from the hosts the
 * Reports tab picks. Each host becomes an ad-hoc environment that holds the
 * report's server and nothing else, through a server group holding exactly
 * that server, as `ensure_adhoc_environment` composes one. The backend
 * refuses a client without the report's server; this keeps every client the
 * tab sends to that server alone.
 */
import type { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import { convexErrorData } from "./convex-errors.js";

const listServerGroups = makeFunctionReference<
  "query",
  { projectId: string },
  Array<{ _id: string; serverIds?: string[] }> | null
>("serverAttachments:listServerAttachments");

const createServerGroup = makeFunctionReference<
  "mutation",
  { projectId: string; name: string; serverIds: string[] },
  { _id: string }
>("serverAttachments:createServerAttachment");

const listServers = makeFunctionReference<
  "query",
  { projectId: string },
  Array<{ _id: string; name?: string }>
>("servers:getProjectServers");

const ensureAdhocEnvironment = makeFunctionReference<
  "mutation",
  { projectId: string; hostId: string; serverAttachmentId: string },
  { environment: { environmentId: string } }
>("projectEnvironments:ensureAdhocEnvironment");

/** The server's own name, then "(2)" to "(5)" when a group with other servers has it. */
const GROUP_NAME_ATTEMPTS = 5;

/** One environment per host, each with only the report's server. */
export async function environmentsForHosts(
  convex: ConvexHttpClient,
  input: { projectId: string; serverId: string; hostIds: string[] },
): Promise<string[]> {
  const { projectId, hostIds } = input;
  const serverAttachmentId = await serverGroupFor(convex, input);
  const environmentIds: string[] = [];
  for (const hostId of hostIds) {
    const { environment } = await convex.mutation(ensureAdhocEnvironment, {
      projectId,
      hostId,
      serverAttachmentId,
    });
    environmentIds.push(environment.environmentId);
  }
  return environmentIds;
}

/**
 * The project's group holding exactly this server, or a new one. Reused by
 * content, not name, because an ad-hoc environment is keyed on its group's ID.
 */
async function serverGroupFor(
  convex: ConvexHttpClient,
  { projectId, serverId }: { projectId: string; serverId: string },
): Promise<string> {
  const find = async () =>
    (await convex.query(listServerGroups, { projectId }))?.find(
      (group) =>
        group.serverIds?.length === 1 && group.serverIds[0] === serverId,
    )?._id;
  const existing = await find();
  if (existing) return existing;
  const servers = await convex.query(listServers, { projectId });
  const name =
    servers.find((server) => server._id === serverId)?.name ?? "Report server";
  for (let attempt = 1; attempt <= GROUP_NAME_ATTEMPTS; attempt += 1) {
    try {
      const created = await convex.mutation(createServerGroup, {
        projectId,
        name: attempt === 1 ? name : `${name} (${attempt})`,
        serverIds: [serverId],
      });
      return created._id;
    } catch (error) {
      if (convexErrorData(error)?.code !== "CONFLICT") throw error;
      // Most likely the same group, made by a request that got there first.
      const raced = await find();
      if (raced) return raced;
    }
  }
  throw new WebRouteError(
    409,
    ErrorCode.CONFLICT,
    `Server groups with other servers already use the name "${name}" and its numbered versions, so the report's clients couldn't be set up. Rename one of those groups, or send environmentIds instead of hostIds.`,
  );
}
