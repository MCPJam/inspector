import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import type { App } from "@modelcontextprotocol/ext-apps";
import type { PlatformReport } from "@mcpjam/sdk/platform";
import { approveReportAction } from "./actions";

export function ReportRecovery({
  app,
  report,
  onRefresh,
}: {
  app: App;
  report: PlatformReport;
  onRefresh: () => void;
}) {
  const [pending, setPending] = useState(false),
    [choice, setChoice] = useState<"retry" | "cancel" | null>(null),
    [message, setMessage] = useState("");
  if (report.step === "published" || report.step === "cancelled") return null;
  async function confirm() {
    if (!choice) return;
    setPending(true);
    setMessage("");
    try {
      const result = await approveReportAction(app, "recover_report", {
        projectId: report.projectId,
        reportId: report.reportId,
        step: report.step,
        action: choice,
      });
      if (result.committed) {
        setChoice(null);
        onRefresh();
      } else setMessage(result.message ?? "The report was not changed.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Refresh the report and try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <details className="report-section">
      <summary>Report actions</summary>
      {report.launch?.error && <p role="alert">{report.launch.error.message}</p>}
      <div className="report-buttons">
        {report.step === "launching" && report.launch?.error && (
          <Button variant="outline" disabled={pending} onClick={() => setChoice("retry")}>
            Retry failed launch
          </Button>
        )}
        <Button variant="outline" disabled={pending} onClick={() => setChoice("cancel")}>
          Cancel report
        </Button>
      </div>
      {choice && (
        <>
          <p>
            {choice === "retry"
              ? "Retry the original, approved workload? The platform reuses its launch keys."
              : "Cancel this report? Completed work and charges already incurred remain in the project."}
          </p>
          <div className="report-buttons">
            <Button disabled={pending} onClick={() => void confirm()}>
              {choice === "retry" ? "Confirm retry" : "Confirm cancellation"}
            </Button>
            <Button variant="outline" disabled={pending} onClick={() => setChoice(null)}>
              Keep report
            </Button>
          </div>
        </>
      )}
      {message && <p role="alert">{message}</p>}
    </details>
  );
}
