import { useMemo, useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import type { App } from "@modelcontextprotocol/ext-apps";
import type { PlatformReport, PlatformReportReviewInput } from "@mcpjam/sdk/platform";
import { evaluationReportPublishBlockers, type EvaluationReport } from "@mcpjam/sdk/contract";
import { evaluationReportPrintHtml } from "../../../../mcpjam-inspector/shared/evaluation-report-print";
import { approveReportAction } from "./actions";
import { AttachEvidence } from "./attach-evidence";
import { ReviewFields } from "./review-fields";

export function reviewBlockers(doc: EvaluationReport, review: PlatformReportReviewInput) {
  const severities = new Map(review.severities?.map((v) => [v.findingId, v.severity]));
  const verdicts = new Map(review.verdicts?.map((v) => [v.runId, v.agrees]));
  return evaluationReportPublishBlockers({
    findings: doc.findings.map((f) => ({ ...f, severity: severities.get(f.id) ?? f.severity })),
    review: doc.review && {
      ...doc.review,
      verdictSample: doc.review.verdictSample.map((v) => ({
        ...v,
        agrees: verdicts.get(v.runId) ?? v.agrees,
      })),
    },
  });
}
const screenStyle = `@media screen { html body {margin:0 auto;padding:1.2rem;max-width:56rem;font:15px/1.55 system-ui,sans-serif;overflow-wrap:anywhere} html body .cover,html body .contents,html body .section {min-height:unset;margin-bottom:1.7rem} html body table{font-size:.88rem} html body h1{font-size:2.1rem} html body h2{font-size:1.45rem} html body h3{font-size:1.08rem} html body h4{font-size:.95rem} html body p{font-size:inherit} }`;
const darkStyle = `@media screen { html body {background:#181818;color:#f4f4f4} html body h1,html body h2,html body h3,html body h4,html body table,html body .cover{color:inherit} html body .meta,html body .n,html body .ref,html body .facts th{color:#cacaca} }`;

type Props = {
  app: App;
  report: PlatformReport;
  dark: boolean;
  findingId: string;
  onSelect: (id: string) => void;
  onVersion: (version?: number) => void;
  onRefresh: () => void;
};
export function ReportDocument({ app, report, dark, findingId, onSelect, onVersion, onRefresh }: Props) {
  const doc = report.document,
    version = report.documentVersion;
  const meta = report.versions.find((v) => v.version === version);
  const [review, setReview] = useState<PlatformReportReviewInput>({});
  const [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [beforePublish, setBeforePublish] = useState(false);
  const full = useMemo(
    () =>
      doc && version && meta
        ? evaluationReportPrintHtml(doc, {
            version,
            publishedAt: meta.publishedAt,
            fontFaceCss: screenStyle + (dark ? darkStyle : ""),
          })
        : "",
    [doc, version, meta, dark],
  );
  if (!doc || !version || !meta) return <p>This version has no report document. Refresh to check again.</p>;
  const ref = { projectId: report.projectId, reportId: report.reportId, version };
  const current = version === report.latestVersion;
  const canReview = current && report.step === "report_review" && meta.status === "draft";
  const canRedraft = current && (canReview || report.step === "published");
  const blockers = reviewBlockers(doc, review);
  const blankReason = review.exclusions?.some((e) => !e.reason.trim());
  const selected = doc.findings.find((f) => f.id === findingId);
  const doAction = async (action: "publish_report" | "redraft_report" | "export_report_pdf") => {
    setPending(true);
    setError("");
    setNotice("");
    try {
      if (action === "export_report_pdf") {
        const result = await app.callServerTool({ name: action, arguments: ref });
        const href = result._meta?.["mcpjam/reportDownload"];
        if (result.isError || typeof href !== "string") {
          const msg = result.content?.find((block) => block.type === "text");
          throw new Error(msg?.type === "text" ? msg.text : "The PDF isn't ready. Try downloading it again.");
        }
        await app.openLink({ url: href });
        setNotice(`Opened the PDF for version ${version}.`);
      } else {
        const result = await approveReportAction(app, action, {
          ...ref,
          ...(Object.keys(review).length ? { review } : {}),
        });
        if (!result.committed) {
          setNotice(result.message ?? "No changes were made.");
          return;
        }
        setNotice(
          action === "publish_report"
            ? `Published version ${version} to this project.`
            : "New draft requested. Review the new version before publishing.",
        );
        setBeforePublish(false);
        onVersion();
        onRefresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh the report and try again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <section className="report-section report-reader" aria-label="Full evaluation report">
      <header>
        <p className="eyebrow">Full evaluation report</p>
        <label>
          Document version
          <select disabled={pending} value={version} onChange={(e) => onVersion(Number(e.target.value))}>
            {[...report.versions].reverse().map((v) => (
              <option key={v.version} value={v.version}>
                Version {v.version} · {v.status}
              </option>
            ))}
          </select>
        </label>
        {!current && (
          <p>
            Historical version.{" "}
            <Button variant="outline" onClick={() => onVersion()}>
              Open latest version
            </Button>
          </p>
        )}
      </header>
      <iframe
        className="report-pages"
        title={`${report.productName} evaluation report, version ${version}`}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={full}
      />
      {!!doc.findings.length && (
        <section className="finding-selection" aria-label="Finding evidence">
          <h2>Inspect a finding</h2>
          <label>
            Finding
            <select value={selected?.id ?? ""} onChange={(e) => onSelect(e.target.value)}>
              <option value="">Choose a finding</option>
              {doc.findings.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.title}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <article>
              <h3>{selected.title}</h3>
              <p>{selected.summary}</p>
              <h4>Observed</h4>
              <p>{selected.observed}</p>
              <h4>Recommended fix</h4>
              <p>{selected.fix}</p>
              <AttachEvidence key={selected.id} app={app} {...ref} findingId={selected.id}/>
            </article>
          )}
        </section>
      )}
      {canReview && (
        <section aria-label="Publication review">
          <h2>Review before publishing</h2>
          <ReviewFields
            doc={doc}
            value={review}
            change={(v) => {
              setReview(v);
              setBeforePublish(false);
            }}
            disabled={pending}
          />
          {blockers.length > 0 && (
            <p role="status">
              {blockers.some((b) => b.code === "sample_disagreements")
                ? "Two or more sampled verdicts disagree. Request a new draft and review its fresh sample."
                : "Answer each sampled verdict and set a severity for every finding before publishing."}
            </p>
          )}
          {blankReason && <p role="status">Enter a reason for each session you exclude.</p>}
          {!beforePublish ? (
            <Button
              disabled={pending || !!blockers.length || !!blankReason}
              onClick={() => setBeforePublish(true)}
            >
              Review publication
            </Button>
          ) : (
            <div className="approval-note">
              <p>
                Publish version {version} of {report.productName} to this project? Members can read this
                version and download its PDF.
              </p>
              <div className="report-buttons">
                <Button disabled={pending} onClick={() => void doAction("publish_report")}>
                  Publish version {version}
                </Button>
                <Button disabled={pending} variant="outline" onClick={() => setBeforePublish(false)}>
                  Back to review
                </Button>
              </div>
            </div>
          )}
        </section>
      )}
      <div className="report-buttons">
        {canRedraft && (
          <Button
            variant="outline"
            disabled={pending || !!blankReason}
            onClick={() => void doAction("redraft_report")}
          >
            Request a new draft
          </Button>
        )}
        {meta.status === "published" && (
          <Button variant="outline" disabled={pending} onClick={() => void doAction("export_report_pdf")}>
            Download version {version} PDF
          </Button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
