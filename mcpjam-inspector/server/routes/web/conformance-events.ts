import { Hono, type Context } from "hono";
import type { MCPServerConfig } from "@mcpjam/sdk";
import { ErrorCode } from "./errors.js";
import {
  assertBearerToken,
  handleRoute,
  parseWithSchema,
  readJsonBody,
  WebRouteError,
} from "./auth.js";
import { createConformanceFetch } from "../shared/conformance.js";
import {
  eventsConformanceBodySchema,
  executeHostedEventsConformance,
} from "../shared/conformance-events.js";
import { resolveConformanceEventsRollout } from "../../utils/conformance-events-rollout.js";

export interface EventsConformanceWebDeps {
  resolveHostedServerConfig: (
    c: Context,
    bearerToken: string,
    body: Record<string, unknown>,
  ) => Promise<MCPServerConfig>;
  toWebError: (error: unknown) => WebRouteError;
}

export function createEventsConformanceWebRoute(
  deps: EventsConformanceWebDeps,
): Hono {
  const route = new Hono();

  route.post("/", async (c) =>
    handleRoute(c, async () => {
      const bearerToken = assertBearerToken(c);
      const enabled = await resolveConformanceEventsRollout(bearerToken);
      if (!enabled) {
        throw new WebRouteError(
          403,
          ErrorCode.FORBIDDEN,
          "Events conformance is not enabled. Turn on the conformance-events-enabled feature flag to run it in Inspector.",
        );
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      const serverConfig = await deps.resolveHostedServerConfig(
        c,
        bearerToken,
        body,
      );
      const parsed = parseWithSchema(eventsConformanceBodySchema, body);
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, c.req.raw.signal]);
      const guardedTriggerFetch = createConformanceFetch("Events trigger URL");
      const guardedMcpFetch = createConformanceFetch("Events target server");
      try {
        const result = await executeHostedEventsConformance({
          serverConfig,
          body: parsed,
          signal,
          triggerFetch: guardedTriggerFetch,
          mcpFetch: guardedMcpFetch,
        });
        return { success: true, result };
      } catch (error) {
        throw deps.toWebError(error);
      }
    }),
  );

  return route;
}
