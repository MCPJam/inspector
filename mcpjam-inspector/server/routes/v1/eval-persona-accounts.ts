import { Hono, type Context } from "hono";
import { makeFunctionReference } from "convex/server";
import {
  evalPersonaAccountChange,
  evalPersonaAccountsSchema,
  type EvalPersonaAccountScope,
  type EvalPersonaAccountChange,
  type PlatformEvalPersonaAccounts,
} from "@mcpjam/sdk/platform";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { parseWithSchema } from "../web/errors.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { requireConvexIdShape } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";

const routes = new Hono();
const path =
  "/projects/:projectId/eval-suites/:suiteId/environments/:environmentId/personas/:personaId/accounts";
const read = makeFunctionReference<
  "query",
  EvalPersonaAccountScope,
  PlatformEvalPersonaAccounts
>("testSuiteAccountSelections:getPersonaAccounts");
const write = makeFunctionReference<
  "mutation",
  EvalPersonaAccountScope & EvalPersonaAccountChange,
  null
>("testSuiteAccountSelections:setPersonaAccount");

const notFoundMessage = "Persona test account mapping not found.";
function id(value: string | undefined, name: string) {
  return requireConvexIdShape(value, name, {
    scope: "v1.eval-persona-accounts",
    notFoundMessage,
  });
}

function scope(c: Context) {
  return {
    projectId: id(c.req.param("projectId"), "projectId"),
    suiteId: id(c.req.param("suiteId"), "suiteId"),
    environmentId: id(c.req.param("environmentId"), "environmentId"),
    personaId: id(c.req.param("personaId"), "personaId"),
  };
}

function refusal(error: unknown) {
  return translateConvexWriteError(error, {
    resource: "Persona test account mapping",
    notFoundMessage,
  });
}

routes.get(path, async (c) => {
  const args = scope(c);
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  const result = await convex.query(read, args).catch((error) => {
    throw refusal(error);
  });
  return v1Resource(c, evalPersonaAccountsSchema.parse(result));
});

routes.put(path, async (c) => {
  const { serverId, connectionId } = parseWithSchema(
    evalPersonaAccountChange,
    await readJsonObjectBody(c),
  );
  const args = {
    ...scope(c),
    serverId: id(serverId, "serverId"),
    connectionId:
      connectionId === null ? null : id(connectionId, "connectionId"),
  };
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  await convex.mutation(write, args).catch((error) => {
    throw refusal(error);
  });
  return v1Resource(c, { updated: true });
});

export default routes;
