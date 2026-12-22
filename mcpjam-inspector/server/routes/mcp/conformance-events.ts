import { Hono } from "hono";
import { z } from "zod";
import {
  eventsConformanceBodySchema,
  executeLocalEventsConformance,
} from "../shared/conformance-events.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";

const localEventsSchema = eventsConformanceBodySchema.extend({
  serverId: z.string().min(1),
});

const eventsConformanceLocal = new Hono();

eventsConformanceLocal.post("/", async (c) => {
  try {
    const body = await c.req.json();
    const parsed = localEventsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? "Invalid request",
        },
        400,
      );
    }
    const result = await executeLocalEventsConformance({
      manager: c.mcpClientManager,
      serverId: parsed.data.serverId,
      body: parsed.data,
      signal: c.req.raw.signal,
    });
    return c.json({ success: true, result });
  } catch (error) {
    reportRouteFailure("[Conformance Events]", error, {
      source: "mcp.conformance.events",
      hop: "user_server_hop",
    });
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

export default eventsConformanceLocal;
