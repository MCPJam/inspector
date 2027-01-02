/** Two made-up projects of one made-up member, reusing the visual fixtures. */
import { emptyHostConfigInputV2 } from "@mcpjam/sdk/host-config/templates";
import {
  FIXED_TIME,
  PROJECT_ID,
  queries,
  mutations,
  responses,
} from "../visual/app-data";
import { memberFixture, ORGANIZATION_ID } from "../visual/product-data";
import type { AppFixture } from "../visual/app-network";

export const APP_PORT = 6296;
export const BACKEND_PORT = 6297;
export const APP_ORIGIN = `http://127.0.0.1:${APP_PORT}`;
export const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;
export const SESSION_TOKEN = "interrupt-local-access-credential";
const MODEL_ID = "anthropic/claude-haiku-4.5";

function project(
  slug: string,
  id: string,
  name: string,
  serverId: string,
  n: number,
) {
  return {
    slug,
    id,
    name,
    serverId,
    organizationId: ORGANIZATION_ID,
    serverName: `Echo ${slug}`,
    tool: `echo_${slug}`,
    mcpUrl: `${BACKEND_URL}/mcp/${slug}`,
    hostId: `interruptclient000000000${n}`,
    hostConfigId: `interruptconfig000000000${n}`,
  };
}

export const PROJECTS = [
  project(
    "alpha",
    PROJECT_ID,
    "Alpha project",
    "dddddddddddddddddddddddddddddddd",
    1,
  ),
  project(
    "beta",
    "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    "Beta project",
    "ffffffffffffffffffffffffffffffff",
    2,
  ),
];
export const [ALPHA, BETA] = PROJECTS;

type Args = { projectId?: string; hostId?: string } | undefined;
const byProject = (args: Args) =>
  PROJECTS.find((p) => p.id === args?.projectId) ?? ALPHA;
const serverRow = (p: (typeof PROJECTS)[number]) => ({
  _id: p.serverId,
  projectId: p.id,
  name: p.serverName,
  enabled: true,
  transportType: "http",
  url: p.mcpUrl,
  authMethod: "none",
  createdAt: FIXED_TIME,
  updatedAt: FIXED_TIME,
});
const client = (p: (typeof PROJECTS)[number]) => ({
  hostId: p.hostId,
  name: "Default client",
  hostConfigId: p.hostConfigId,
  modelId: MODEL_ID,
  hostStyle: "mcpjam",
  serverCount: 1,
  ownerScope: "project",
  createdAt: FIXED_TIME,
  updatedAt: FIXED_TIME,
});

export const fixture: AppFixture = {
  ...memberFixture,
  queries: {
    ...queries,
    ...memberFixture.queries,
    "projects:getMyProjects": PROJECTS.map((p) => ({
      _id: p.id,
      name: p.name,
      organizationId: ORGANIZATION_ID,
      ownerId: "visual-user",
      servers: {},
      createdAt: FIXED_TIME,
      updatedAt: FIXED_TIME,
    })),
    "organizations:getMyOrganizations": [
      {
        _id: ORGANIZATION_ID,
        name: "Interrupt workspace",
        createdBy: "visual-user",
        myRole: "owner",
        createdAt: FIXED_TIME,
        updatedAt: FIXED_TIME,
      },
    ],
    "servers:getProjectServers": (args: Args) => [serverRow(byProject(args))],
    "servers:listForProjects": Object.fromEntries(
      PROJECTS.map((p) => [p.id, [serverRow(p)]]),
    ),
    "elicitations:listPendingElicitations": [],
    "hosts:getLocalBrowserSettings": { enabled: false },
    "hosts:listHosts": (args: Args) => [client(byProject(args))],
    "hosts:getHost": (args: Args) => {
      const p = PROJECTS.find((x) => x.hostId === args?.hostId) ?? ALPHA;
      return {
        hostId: p.hostId,
        name: "Default client",
        config: {
          id: p.hostConfigId,
          schemaVersion: 2,
          ...emptyHostConfigInputV2({
            modelId: MODEL_ID,
            systemPrompt: "You are a helpful assistant.",
            serverIds: [p.serverId],
          }),
        },
      };
    },
  },
  mutations: { ...mutations, ...memberFixture.mutations },
  actions: { "chatSessionPromote:findSimilarPlaygroundPrompt": null },
  responses: { ...responses, ...memberFixture.responses },
};
