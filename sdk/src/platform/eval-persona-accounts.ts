import { z } from "zod";
import { resolveProjectOrThrow } from "./operation-support.js";
import type { PlatformOperation } from "./operations.js";
import { noPermalink } from "./permalinks.js";

const id = z.string().trim().min(1);
const scope = z.strictObject({
  project: id.describe("Project name or ID."),
  suiteId: id.describe("Benchmark ID."),
  environmentId: id.describe("Benchmark environment ID."),
  personaId: id.describe("Saved persona ID."),
});
export const evalPersonaAccountChange = z.strictObject({
  serverId: id,
  connectionId: id
    .nullable()
    .describe("Approved choice ID, or null to clear the mapping."),
});
const change = scope.extend(evalPersonaAccountChange.shape);
export type EvalPersonaAccountScope = Omit<z.infer<typeof scope>, "project"> & {
  projectId: string;
};
export type EvalPersonaAccountChange = z.infer<typeof evalPersonaAccountChange>;

const choice = z.object({ connectionId: id, label: z.string() });
export const evalPersonaAccountsSchema = z.object({
  canEdit: z.boolean(),
  servers: z.array(
    z.object({
      serverId: id,
      serverName: z.string(),
      choices: z.array(choice),
      selected: choice.optional(),
      status: z.enum(["ready", "unavailable", "unbound"]),
    })
  ),
});
export type PlatformEvalPersonaAccounts = z.infer<
  typeof evalPersonaAccountsSchema
>;

const permalink = noPermalink(
  "no-addressable-resource",
  "Open the persona's test accounts in Evals Preview."
);

export const getEvalPersonaAccountsOperation = {
  name: "get_eval_persona_accounts",
  title: "Read MCPJam persona test accounts",
  description:
    "Show approved test account choices and binding status by server for one persona in one Benchmark environment. Requires launch access. Missing bindings never use a default login.",
  readOnly: true,
  permalink,
  inputSchema: scope,
  async execute({ project: selector, ...params }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.getEvalPersonaAccounts(
      { projectId: project.id, ...params },
      { signal: context.signal }
    );
  },
} satisfies PlatformOperation<
  z.infer<typeof scope>,
  PlatformEvalPersonaAccounts
>;

export const setEvalPersonaAccountOperation = {
  name: "set_eval_persona_account",
  title: "Change a MCPJam persona test account",
  description:
    "Confirm the exact Benchmark, environment, persona, server and choice with the user before changing a mapping. Use a connectionId from get_eval_persona_accounts or null to clear it. This does not grant server writes or start a run.",
  readOnly: false,
  risk: "destructive",
  permalink,
  inputSchema: change,
  async execute({ project: selector, ...params }, context) {
    const { project } = await resolveProjectOrThrow(context, selector);
    return context.client.setEvalPersonaAccount(
      { projectId: project.id, ...params },
      { signal: context.signal }
    );
  },
} satisfies PlatformOperation<z.infer<typeof change>, { updated: true }>;
