import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  EVALUATION_REPORT_STEPS,
  evaluationReportActionAllowed,
} from "../../contract/evaluation-report-vocabulary.js";
import { reportReviewInputSchema } from "../../platform/report-operations.js";
import { appOnly, reportResult } from "../report-plugin.js";
import type { ReportConsent } from "./consent.js";
import { readReport, reportRef } from "./read.js";
import {
  approvalReceipt,
  mutation,
  status,
  type ReportClientResolver,
} from "./research.js";

const versioned = reportRef
  .extend({ version: z.number().int().positive() })
  .strict();
const review = versioned.extend({
  review: reportReviewInputSchema.optional(),
  receipt: approvalReceipt,
});

export function registerReportReview(
  server: McpServer,
  resolve: ReportClientResolver,
  consent: ReportConsent
) {
  for (const [name, action, title] of [
    ["publish_report", "approve", "Publish report version"],
    ["redraft_report", "redraft", "Request a new draft"],
  ] as const) {
    server.registerTool(
      name,
      { title, inputSchema: review, _meta: appOnly, annotations: mutation },
      async ({ receipt, ...values }, ctx) => {
        const c = await resolve();
        const { projectId, reportId, version } = values;
        const r = await readReport(c, { projectId, reportId });
        if (
          !r.document ||
          r.documentVersion !== version ||
          r.latestVersion !== version ||
          !(
            r.step === "report_review" ||
            (r.step === "published" && action === "redraft")
          )
        ) {
          throw new Error(
            "This version is no longer open for this decision. Review the latest report before continuing."
          );
        }
        const prompt =
          action === "approve"
            ? `Publish version ${version} of ${r.productName} to this project? Project members can read and export this version.`
            : `Create a new draft of ${r.productName} from version ${version} using these review answers? The new version needs a fresh review.`;
        return consent.ask(
          server,
          ctx,
          (await c.getMe()).id,
          name,
          values,
          prompt,
          receipt,
          async () => {
            const updated = await c.continueReport({
              ...values,
              step: r.step,
              action,
            });
            return reportResult(
              { ...status(updated), committed: true },
              action === "approve"
                ? `Published version ${version}.`
                : "New draft requested."
            );
          }
        );
      }
    );
  }
  server.registerTool(
    "export_report_pdf",
    {
      title: "Download published PDF",
      inputSchema: versioned,
      _meta: appOnly,
      annotations: { ...mutation, idempotentHint: true },
    },
    async (ref) => {
      const c = await resolve();
      const r = await readReport(c, ref);
      if (
        !r.versions.some(
          (v) => v.version === ref.version && v.status === "published"
        )
      )
        throw new Error("Publish this version before downloading its PDF.");
      const pdf = await c.exportReport(ref);
      const link = z.url({ protocol: /^https$/ }).safeParse(pdf.url);
      if (
        pdf.reportId !== ref.reportId ||
        pdf.version !== ref.version ||
        !link.success
      )
        throw new Error(
          "The PDF did not match this version. Refresh the report and try again."
        );
      return {
        ...reportResult(
          { fileName: pdf.fileName, version: pdf.version },
          "The published PDF is ready."
        ),
        _meta: { "mcpjam/reportDownload": link.data },
      };
    }
  );
  server.registerTool(
    "recover_report",
    {
      title: "Retry or cancel report work",
      _meta: appOnly,
      annotations: { ...mutation, destructiveHint: true },
      inputSchema: reportRef
        .omit({ version: true })
        .extend({
          step: z.enum(EVALUATION_REPORT_STEPS),
          action: z.enum(["retry", "cancel"]),
          receipt: approvalReceipt,
        })
        .strict(),
    },
    async ({ receipt, ...values }, ctx) => {
      const c = await resolve();
      const r = await readReport(c, values);
      if (
        r.step !== values.step ||
        r.step === "cancelled" ||
        !evaluationReportActionAllowed(values.action, r.step) ||
        (values.action === "retry" && !r.launch?.error)
      ) {
        throw new Error(
          "The report no longer supports that action. Refresh it to see its current state."
        );
      }
      const message =
        values.action === "retry"
          ? `Retry the approved launch for ${r.productName}? The original run keys will be reused.`
          : `Cancel ${r.productName}? Work and charges already incurred remain in the project.`;
      return consent.ask(
        server,
        ctx,
        (await c.getMe()).id,
        "recover_report",
        values,
        message,
        receipt,
        async () => {
          const updated = await c.continueReport(values);
          return reportResult(
            { ...status(updated), committed: true },
            values.action === "retry"
              ? "Launch retry submitted."
              : "Report cancelled."
          );
        }
      );
    }
  );
}
