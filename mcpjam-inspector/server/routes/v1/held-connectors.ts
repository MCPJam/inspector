import { Hono } from "hono";
import { makeFunctionReference } from "convex/server";
import {
  heldLeasesSchema,
  settleHeldSendSchema,
  type HeldSendResult,
  type SettleHeldSendBody,
} from "@mcpjam/sdk/platform";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { ErrorCode, parseWithSchema, WebRouteError } from "../web/errors.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { requireConvexIdShape } from "./convex-id-param.js";
import { v1Resource } from "./envelope.js";

const heldConnectors = new Hono();
const path = "/projects/:projectId/held-connectors";
const resource = "Held lease";
const notFoundMessage = "Held lease not found.";
const heldLeases = makeFunctionReference<
  "query",
  { projectId: string },
  unknown
>("webClientTurns:heldLeases");
const settle = makeFunctionReference<
  "mutation",
  SettleHeldSendBody & { projectId: string },
  | { ok: true; entry: HeldSendResult | null }
  | {
      ok: false;
      reason:
        | "stale_generation"
        | "unknown_send"
        | "forwarded_call"
        | "already_settled";
    }
>("webClientTurns:settleHeldSend");

function id(value: string | undefined, param: string) {
  return requireConvexIdShape(value, param, {
    scope: "v1.held-connectors",
    notFoundMessage,
  });
}

heldConnectors.get(path, async (c) => {
  const projectId = id(c.req.param("projectId"), "projectId");
  const client = createConvexClient(await getConvexBearerForRequest(c));
  const rows = await client.query(heldLeases, { projectId }).catch((error) => {
    throw translateConvexWriteError(error, { resource, notFoundMessage });
  });
  const result = heldLeasesSchema.safeParse(rows);
  if (!result.success) {
    throw new WebRouteError(
      422,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      "Held connector details are unavailable. Check the backend version.",
    );
  }
  return v1Resource(c, { leases: result.data });
});

heldConnectors.post(`${path}/settle`, async (c) => {
  const projectId = id(c.req.param("projectId"), "projectId");
  const input = parseWithSchema(
    settleHeldSendSchema,
    await readJsonObjectBody(c),
  );
  id(input.leaseId, "leaseId");
  const client = createConvexClient(await getConvexBearerForRequest(c));
  const result = await client
    .mutation(settle, { ...input, projectId })
    .catch((error) => {
      throw translateConvexWriteError(error, { resource, notFoundMessage });
    });
  if (!result.ok) {
    if (result.reason === "already_settled") {
      throw new WebRouteError(
        409,
        ErrorCode.CONFLICT,
        "This send was already settled. List held connectors again.",
      );
    }
    if (result.reason === "unknown_send") {
      throw new WebRouteError(404, ErrorCode.NOT_FOUND, "Held send not found.");
    }
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      result.reason === "forwarded_call"
        ? "A tool call was forwarded. Check the chat before marking the send as sent."
        : "This lease changed. List held connectors again.",
    );
  }
  if (result.entry?.state !== input.state) {
    throw new WebRouteError(
      409,
      ErrorCode.CONFLICT,
      "The send no longer matches this decision. List held connectors again.",
    );
  }
  return v1Resource(c, { state: result.entry.state });
});

export default heldConnectors;
