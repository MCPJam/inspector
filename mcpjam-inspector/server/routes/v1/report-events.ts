import { Hono, type Context } from "hono";
import { z } from "zod";
import { makeFunctionReference } from "convex/server";
import {
  DELIVERY_ERROR_CATEGORIES,
  isValidWebhookSecret,
} from "@mcpjam/sdk/events";
import type {
  PlatformReportEventSubscribe,
  PlatformReportEventSubscription,
  PlatformReportEventUnsubscribe,
} from "@mcpjam/sdk/platform";
import { readFeatureReport } from "../../utils/feature-report.js";
import {
  getConvexBearerForRequest,
  getDelegatedOrganizationId,
} from "../../utils/v1-convex-token.js";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import { readJsonObjectBody } from "./adapter.js";
import { createConvexClient } from "./convex-client.js";
import { convexErrorData, translateConvexWriteError } from "./convex-errors.js";
import {
  requireConvexIdParam,
  requireProjectIdArg,
} from "./convex-id-param.js";
import { translateConvexReadError } from "./convex-read-errors.js";
import { v1Resource } from "./envelope.js";
import { readReportForProject, REPORT_NOT_FOUND } from "./report-versions.js";

const scope = "v1.report-events";
const status = makeFunctionReference<
  "action",
  Record<string, never>,
  { webhook: boolean }
>("reportEventPublisherNode:status");
const subscribe = makeFunctionReference<
  "action",
  PlatformReportEventSubscribe,
  PlatformReportEventSubscription
>("reportEventPublisherNode:subscribe");
const unsubscribe = makeFunctionReference<
  "mutation",
  PlatformReportEventUnsubscribe,
  { resultType: "complete" }
>("reportEventPublisher:unsubscribe");

const name = z.enum(["report.review_required", "report.published"]);
const webhook = z.strictObject({
  mode: z.literal("webhook"),
  url: z.url({ protocol: /^https$/ }),
});
const subscribeBody = z.strictObject({
  name,
  delivery: webhook.extend({
    secret: z
      .string()
      .refine(isValidWebhookSecret, "Use a Standard Webhooks signing secret."),
  }),
  ttlMs: z.int().positive().nullable().optional(),
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.int().nonnegative().optional(),
});
const unsubscribeBody = z.strictObject({ name, delivery: webhook });

const reportEvents = new Hono();

reportEvents.get("/report-event-status", async (c) => {
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  const org = getDelegatedOrganizationId(c);
  try {
    const enabled = (await readFeatureReport(convex)).some(
      (row) =>
        (!org || row.organizationId === org) &&
        row.enabled.includes("evaluation-reports"),
    );
    return v1Resource(
      c,
      enabled ? await convex.action(status, {}) : { webhook: false },
    );
  } catch (error) {
    throw translateConvexReadError(error, { scope });
  }
});

async function authorizedScope(c: Context) {
  const projectId = requireProjectIdArg(c.req.param("projectId"), scope);
  const reportId = requireConvexIdParam(c, "reportId", {
    scope,
    notFoundMessage: REPORT_NOT_FOUND,
  });
  const convex = createConvexClient(await getConvexBearerForRequest(c));
  await readReportForProject(convex, projectId, reportId);
  return { convex, projectId, reportId };
}

const path = "/projects/:projectId/reports/:reportId/event-subscriptions";
reportEvents.post(path, async (c) => {
  const body = parseWithSchema(subscribeBody, await readJsonObjectBody(c));
  const { convex, projectId, reportId } = await authorizedScope(c);
  try {
    return v1Resource(
      c,
      await convex.action(subscribe, { ...body, projectId, reportId }),
    );
  } catch (error) {
    // The Work host needs a protocol category. The receiver's response text
    // or headers must never become part of the public diagnostics.
    const data = convexErrorData(error);
    if (data?.code === "CALLBACK_ENDPOINT_ERROR") {
      const reason =
        DELIVERY_ERROR_CATEGORIES.find((value) => value === data.reason) ??
        "challenge_failed";
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "The callback could not be verified. Check its HTTPS endpoint and retry the subscription.",
        { code: "CALLBACK_ENDPOINT_ERROR", reason },
      );
    }
    throw translateConvexWriteError(error, { resource: "Report subscription" });
  }
});

reportEvents.post(`${path}/unsubscribe`, async (c) => {
  const body = parseWithSchema(unsubscribeBody, await readJsonObjectBody(c));
  const { convex, projectId, reportId } = await authorizedScope(c);
  try {
    return v1Resource(
      c,
      await convex.mutation(unsubscribe, { ...body, projectId, reportId }),
    );
  } catch (error) {
    throw translateConvexWriteError(error, { resource: "Report subscription" });
  }
});

export default reportEvents;
