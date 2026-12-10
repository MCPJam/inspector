/**
 * `POST /v1/projects/:projectId/reports/:reportId/export` (export_report):
 * a published report version as a PDF. The answer carries a signed link to
 * the stored file; the first export of a version prints and stores it, and
 * later ones return the same file.
 *
 * Printing needs Chromium on this server. Without it the answer is a 422
 * that says so and how to install it.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import {
  REPORT_NOT_FOUND,
  exportReportPdf,
} from "../../services/evaluation-report-pdf/export.js";
import { createConvexClient } from "./convex-client.js";
import {
  requireConvexIdParam,
  requireProjectIdArg,
} from "./convex-id-param.js";
import { translateConvexWriteError } from "./convex-errors.js";
import { v1Resource } from "./envelope.js";

const exportSchema = z.strictObject({
  version: z.number().int().min(1).optional(),
});

async function readBody(c: Context): Promise<unknown> {
  const raw = await c.req.text();
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "Request body must be valid JSON.",
    );
  }
}

const reportExport = new Hono();

reportExport.post(
  "/projects/:projectId/reports/:reportId/export",
  async (c) => {
    const projectId = requireProjectIdArg(
      c.req.param("projectId"),
      "v1.reports.export",
    );
    const reportId = requireConvexIdParam(c, "reportId", {
      scope: "v1.reports.export",
      notFoundMessage: REPORT_NOT_FOUND,
    });
    const { version } = parseWithSchema(exportSchema, await readBody(c));
    const convex = createConvexClient(await getConvexBearerForRequest(c));
    try {
      return v1Resource(
        c,
        await exportReportPdf(convex, { projectId, reportId, version }),
      );
    } catch (error) {
      throw translateConvexWriteError(error, {
        resource: "Report",
        fallbackMessage:
          "Couldn't export the PDF. Try again; if it fails again, read the report to check its latest version.",
      });
    }
  },
);

export default reportExport;
