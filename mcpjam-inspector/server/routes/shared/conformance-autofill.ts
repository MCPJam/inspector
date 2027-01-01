import { Hono } from "hono";
import { z } from "zod";

import { handleRoute, parseWithSchema, readJsonBody } from "../web/auth.js";
import { backendFor } from "../../services/conformance-autofill/backend.js";
import {
  correctionRequest,
  decisionRequest,
  inspectorRequest,
  reviewRequest,
} from "../../services/conformance-autofill/request.js";
import {
  correctInputs,
  decideInputs,
  prepareInputs,
  preview,
  readPlan,
} from "../../services/conformance-autofill/prepare.js";

/** The browser can confirm a plan. No approval endpoint is exposed on v1. */
export function autofillRoutes(local: boolean) {
  const routes = new Hono();
  for (const path of ["/", "/review", "/decide", "/correct"] as const) {
    routes.post(path, (c) =>
      handleRoute(c, async () => {
        const raw = parseWithSchema(
          z.record(z.string(), z.unknown()),
          await readJsonBody(c),
        );
        const api = await backendFor(c, local, raw);
        c.header("Cache-Control", "no-store");
        if (path === "/review") {
          const { planId } = parseWithSchema(reviewRequest, raw);
          return preview(await readPlan(api, planId));
        }
        if (path === "/decide") {
          const { planId, approve } = parseWithSchema(decisionRequest, raw);
          return decideInputs(c, api, local, planId, approve);
        }
        if (path === "/correct") {
          const { planId, probes } = parseWithSchema(correctionRequest, raw);
          return correctInputs(c, api, local, planId, probes);
        }
        return prepareInputs(
          c,
          api,
          parseWithSchema(inspectorRequest, raw),
          "inspector",
          local,
        );
      }),
    );
  }
  return routes;
}
