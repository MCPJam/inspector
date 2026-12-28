/**
 * `POST /v1/projects/:projectId/reports/:reportId/export` (export_report):
 * a published report version as a PDF. The answer carries a signed link to
 * the stored file; the first export of a version prints and stores it, and
 * later ones return the same file.
 *
 * Printing needs Chromium on this server. Without it the answer is a 422
 * that says so and how to install it.
 */
import { Hono } from "hono";
import { z } from "zod";
import { parseWithSchema } from "../web/errors.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { REPORT_NOT_FOUND } from "./report-versions.js";
import { readJsonObjectBody } from "./adapter.js";
import { exportReportPdf } from "../../services/evaluation-report-pdf/export.js";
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
    const { version } = parseWithSchema(
      exportSchema,
      await readJsonObjectBody(c),
    );
    const bearer = await getConvexBearerForRequest(c);
    const convex = createConvexClient(bearer);
    try {
      return v1Resource(
        c,
        await exportReportPdf(convex, bearer, { projectId, reportId, version }),
      );
    } catch (error) {
      throw translateConvexWriteError(error, {
        resource: "Report",
        fallbackMessage: "The PDF export failed. Export this version again.",
      });
    }
  },
);

export default reportExport;
