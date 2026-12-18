import { McpServer, ProtocolError } from "@modelcontextprotocol/server";
import { z } from "zod";
import { isPlatformApiError } from "../../platform/errors.js";
import { DELIVERY_ERROR_CATEGORIES } from "../../mcp-client-manager/events-ext-schemas.js";
import { isValidWebhookSecret } from "../../mcp-client-manager/events-ext.js";
import { reportId } from "./read.js";
import { hashCanonicalJson } from "../../plugin-bundle/hashes.js";

export const REPORT_EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const names = ["report.review_required", "report.published"] as const;
const type = z.enum(names);
const scope = z.strictObject({ projectId: reportId, reportId });
const destination = z.object({
  mode: z.literal("webhook"),
  url: z.url({ protocol: /^https$/ }).max(2048),
});
const unsubscribe = z.object({
  name: type,
  arguments: scope,
  delivery: destination.strict(),
});
const subscribe = unsubscribe.extend({
  delivery: destination
    .extend({
      secret: z
        .string()
        .max(120)
        .refine(isValidWebhookSecret, "Supply a valid webhook signing secret."),
    })
    .strict(),
  ttlMs: z.number().int().positive().nullable().optional(),
  cursor: z.string().max(512).nullable().optional(),
  maxAgeMs: z.number().int().nonnegative().optional(),
});
// Recognize valid event names and delivery modes before enforcing this publisher's catalog.
const wireScope = z.looseObject({
  name: z.string().min(1),
  arguments: scope,
  delivery: z.looseObject({ mode: z.enum(["webhook", "push", "poll"]) }),
});
function validateScope<T>(
  input: z.infer<typeof wireScope>,
  schema: z.ZodType<T>
): T {
  if (!type.safeParse(input.name).success)
    throw new ProtocolError(-32023, "This report event is unavailable.", {
      kind: "event",
    });
  if (input.delivery.mode !== "webhook")
    throw new ProtocolError(-32026, "This event uses webhook delivery.", {
      feature: "deliveryMode",
      value: input.delivery.mode,
    });
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new ProtocolError(
      -32602,
      "The report subscription parameters are invalid."
    );
  return parsed.data;
}
const subscribed = z.object({
  resultType: z.literal("complete"),
  id: z.string().min(1),
  refreshBefore: z.iso.datetime({ offset: true }).nullable(),
  cursor: z.string().nullable(),
  truncated: z.boolean(),
  deliveryStatus: z
    .object({
      active: z.boolean(),
      lastDeliveryAt: z.string().nullable(),
      lastError: z.string().nullable(),
      failedSince: z.string().nullable().optional(),
    })
    .optional(),
});
type Flat<T extends { arguments: object }> = Omit<T, "arguments"> &
  T["arguments"];
export interface ReportsEventClient {
  getReportEventStatus(options?: {
    signal?: AbortSignal;
  }): Promise<{ webhook: boolean }>;
  subscribeReportEvents(
    input: Flat<z.infer<typeof subscribe>>
  ): Promise<z.input<typeof subscribed>>;
  unsubscribeReportEvents(
    input: Flat<z.infer<typeof unsubscribe>>
  ): Promise<{ resultType: "complete" }>;
}
const scopeSchema = {
  type: "object",
  required: ["projectId", "reportId"],
  additionalProperties: false,
  properties: { projectId: { type: "string" }, reportId: { type: "string" } },
};
const payloadSchema = {
  type: "object",
  required: ["projectId", "reportId", "step", "version"],
  additionalProperties: false,
  properties: {
    ...scopeSchema.properties,
    step: { type: "string" },
    version: { type: ["integer", "null"] },
  },
};

const probeTimeoutMs = 15_000;
const statusCache = new Map<
  string,
  { expiresAt: number; result: Promise<boolean> }
>();

/** A cold authenticated gateway and its key provider can take several seconds. */
async function checkWebhooks(
  client: () => ReportsEventClient | Promise<ReportsEventClient>
) {
  try {
    return (
      await (
        await client()
      ).getReportEventStatus({ signal: AbortSignal.timeout(probeTimeoutMs) })
    ).webhook;
  } catch {
    return false;
  }
}

/** Stateless HTTP spins up a server for each request. Cache only the capability hint.
 * Subscriptions always authorize the current user, scope and active sender again. */
export async function reportWebhooksAvailable(
  client: () => ReportsEventClient | Promise<ReportsEventClient>,
  scope?: { baseUrl: string; token: string }
) {
  if (!scope) return checkWebhooks(client);
  const key = await hashCanonicalJson([scope.baseUrl, scope.token]);
  const now = Date.now(),
    cached = statusCache.get(key);
  if (cached && cached.expiresAt > now) return cached.result;
  statusCache.delete(key);
  if (statusCache.size >= 128) {
    const oldest = statusCache.keys().next();
    if (!oldest.done) statusCache.delete(oldest.value);
  }
  const result = checkWebhooks(client);
  statusCache.set(key, { expiresAt: now + 30_000, result });
  return result;
}

function protocolFailure(error: unknown): never {
  if (isPlatformApiError(error)) {
    if (error.status === 401 || error.status === 403)
      throw new ProtocolError(
        -32024,
        "Access to this report subscription was denied."
      );
    if (error.status === 404)
      throw new ProtocolError(
        -32023,
        "This report or subscription is unavailable."
      );
    if (error.status === 429)
      throw new ProtocolError(
        -32025,
        "The report subscription quota was reached.",
        { limit: "subscriptions" }
      );
    if (
      error.status === 422 ||
      error.details?.code === "CALLBACK_ENDPOINT_ERROR"
    ) {
      const reason =
        DELIVERY_ERROR_CATEGORIES.find(
          (value) => value === error.details?.reason
        ) ?? "challenge_failed";
      throw new ProtocolError(-32027, "Webhook verification failed.", {
        reason,
      });
    }
    if (error.status === 400)
      throw new ProtocolError(
        -32602,
        "The report subscription parameters are invalid."
      );
    if (error.status === 503)
      throw new ProtocolError(-32026, "Webhook delivery is unavailable.", {
        feature: "deliveryMode",
        value: "webhook",
      });
  }
  // Errors from the HTTP client can include request details. No callback secret, bearer or URL belongs in the RPC error.
  throw new ProtocolError(
    -32603,
    "The report subscription could not be updated. Try again."
  );
}

/** The host owns opt-in and supplies its webhook on subscribe. Listing never creates a watch. */
export function registerReportEvents(
  server: McpServer,
  client: () => ReportsEventClient | Promise<ReportsEventClient>
) {
  // ChatGPT Work reads the draft top-level declaration. MCP beta clients negotiate the extension identifier.
  const capabilities = {
    events: {},
    extensions: { [REPORT_EVENTS_EXTENSION]: {} },
  };
  server.server.registerCapabilities(capabilities);
  const catalog = names.map((name) => ({
    name,
    title: name === names[0] ? "Report ready for review" : "Report published",
    description:
      name === names[0]
        ? "A report entered a checkpoint that needs your review."
        : "A reviewed report version has been published.",
    delivery: ["webhook"],
    inputSchema: scopeSchema,
    payloadSchema,
  }));
  server.server.setRequestHandler(
    "events/list",
    { params: z.object({ cursor: z.string().optional() }).optional() },
    async (params) => {
      if (params?.cursor !== undefined)
        throw new ProtocolError(
          -32602,
          "This event catalog has no additional pages."
        );
      return { resultType: "complete", events: catalog };
    }
  );
  server.server.setRequestHandler(
    "events/subscribe",
    { params: wireScope, result: subscribed },
    async (input) => {
      const { arguments: ref, ...rest } = validateScope(input, subscribe);
      try {
        return await (
          await client()
        ).subscribeReportEvents({ ...rest, ...ref });
      } catch (error) {
        return protocolFailure(error);
      }
    }
  );
  server.server.setRequestHandler(
    "events/unsubscribe",
    {
      params: wireScope,
      result: z.object({ resultType: z.literal("complete") }),
    },
    async (input) => {
      const { arguments: ref, ...rest } = validateScope(input, unsubscribe);
      try {
        return await (
          await client()
        ).unsubscribeReportEvents({ ...rest, ...ref });
      } catch (error) {
        return protocolFailure(error);
      }
    }
  );
}
