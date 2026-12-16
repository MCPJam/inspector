import {
  EVALUATION_REPORT_EXCLUSION_CATEGORIES,
  EVALUATION_REPORT_SEVERITIES,
  type EvaluationReport,
} from "@mcpjam/sdk/contract";
import type { PlatformReportReviewInput } from "@mcpjam/sdk/platform";

type Props = {
  doc: EvaluationReport;
  value: PlatformReportReviewInput;
  change: (next: PlatformReportReviewInput) => void;
  disabled: boolean;
};
export function ReviewFields({ doc, value, change, disabled }: Props) {
  return (
    <fieldset disabled={disabled}>
      <legend>Review evidence for this version</legend>
      <h3>Sampled verdicts</h3>
      {doc.review?.verdictSample.length ? (
        doc.review.verdictSample.map((v) => {
          const run = doc.runs.find((r) => r.id === v.runId);
          const selected = value.verdicts?.find((r) => r.runId === v.runId);
          const answer = selected?.agrees ?? v.agrees;
          const note = selected?.note ?? v.note ?? "";
          const set = (agrees: boolean, text: string) =>
            change({
              ...value,
              verdicts: [
                ...(value.verdicts ?? []).filter((r) => r.runId !== v.runId),
                { runId: v.runId, agrees, ...(text.trim() ? { note: text } : {}) },
              ],
            });
          const goal = doc.cases.find((c) => c.id === run?.caseId)?.title;
          const client = doc.clients.find((c) => c.id === run?.clientId)?.name;
          return (
            <div className="review-row" key={v.runId}>
              <strong>{goal ?? v.runId}</strong>
              <p>
                {[client, run?.status, run?.judge.model].filter(Boolean).join(" · ")}
                {run?.judge.score != null && ` · Score ${run.judge.score}`}
              </p>
              <p>{run?.judge.assessment || run?.judge.reason || "No judge explanation was recorded."}</p>
              <details>
                <summary>Session evidence</summary>
                <p>Session {v.runId}</p>
                {run?.tools.map((t, i) => (
                  <p key={i}>
                    {t.name} · {t.calls} calls{t.errors.length > 0 && ` · ${t.errors.join(", ")}`}
                  </p>
                ))}
              </details>
              <label>
                Do you agree with the judge?
                <select
                  value={answer === null || answer === undefined ? "" : String(answer)}
                  onChange={(e) => set(e.target.value === "true", note)}
                >
                  <option value="" disabled>
                    Choose an answer
                  </option>
                  <option value="true">Agree</option>
                  <option value="false">Disagree</option>
                </select>
              </label>
              {answer != null && (
                <label>
                  Review note <small>(optional)</small>
                  <input value={note} maxLength={4000} onChange={(e) => set(answer, e.target.value)} />
                </label>
              )}
            </div>
          );
        })
      ) : (
        <p>No sampled verdicts in this draft.</p>
      )}
      <h3>Finding severity</h3>
      {doc.findings.map((f) => (
        <label key={f.id}>
          {f.title}
          <select
            value={value.severities?.find((s) => s.findingId === f.id)?.severity ?? f.severity ?? ""}
            onChange={(e) => {
              const severity = EVALUATION_REPORT_SEVERITIES.find((s) => s === e.target.value);
              if (severity)
                change({
                  ...value,
                  severities: [
                    ...(value.severities ?? []).filter((s) => s.findingId !== f.id),
                    { findingId: f.id, severity },
                  ],
                });
            }}
          >
            <option value="" disabled>
              Set severity
            </option>
            {EVALUATION_REPORT_SEVERITIES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      ))}
      {!doc.findings.length && <p>No findings require a severity.</p>}
      <h3>Flagged sessions</h3>
      {(doc.review?.flaggedSessions ?? []).map((f) => {
        const already = doc.exclusions.find((x) => x.runId === f.runId);
        const selected = value.exclusions?.find((x) => x.runId === f.runId);
        const others = (value.exclusions ?? []).filter((x) => x.runId !== f.runId);
        return (
          <div className="review-row" key={f.runId}>
            <strong>Session {f.runId}</strong>
            <p>{f.reason}</p>
            {already ? (
              <p>Excluded · {already.reason}</p>
            ) : (
              <>
                <label className="report-check">
                  <input
                    type="checkbox"
                    checked={!!selected}
                    onChange={(e) =>
                      change({
                        ...value,
                        exclusions: e.target.checked
                          ? [
                              ...others,
                              {
                                runId: f.runId,
                                category: EVALUATION_REPORT_EXCLUSION_CATEGORIES[0],
                                reason: "",
                              },
                            ]
                          : others,
                      })
                    }
                  />
                  Exclude this session from the counts
                </label>
                {selected && (
                  <>
                    <label>
                      Category
                      <select
                        value={selected.category}
                        onChange={(e) => {
                          const category = EVALUATION_REPORT_EXCLUSION_CATEGORIES.find(
                            (x) => x === e.target.value,
                          );
                          if (category)
                            change({ ...value, exclusions: [...others, { ...selected, category }] });
                        }}
                      >
                        {EVALUATION_REPORT_EXCLUSION_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c.replaceAll("_", " ")}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Reason
                      <input
                        required
                        value={selected.reason}
                        maxLength={4000}
                        onChange={(e) =>
                          change({
                            ...value,
                            exclusions: [...others, { ...selected, reason: e.target.value }],
                          })
                        }
                      />
                    </label>
                  </>
                )}
              </>
            )}
          </div>
        );
      })}
      {!doc.review?.flaggedSessions.length && <p>No flagged sessions in this version.</p>}
    </fieldset>
  );
}
