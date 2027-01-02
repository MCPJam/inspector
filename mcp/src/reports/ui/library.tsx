import { useEffect, useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import type { PlatformReportSummary } from "@mcpjam/sdk/platform";
import { Button } from "@mcpjam/design-system/button";
import { callReport } from "./bridge";
import { LibrarySearch } from "./library-search";

export type Row = Pick<PlatformReportSummary, "projectId" | "reportId" | "productName" | "step" | "latestVersion">;
type Field = {
  type: "string" | "boolean" | "integer";
  title: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
};
type Value = string | number | boolean;
type Defaults = {
  schema: { properties: Record<string, Field> };
  values: Record<string, Value>;
  layout: { title: string; items: { property: string }[] }[];
};
export function DefaultsForm({ app, onClose }: { app: App; onClose: () => void }) {
  const [settings, setSettings] = useState<Defaults | null>(null),
    [changed, edit] = useState<Record<string, Value>>({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [round, setRound] = useState(0);
  useEffect(() => {
    let alive = true;
    void callReport<Defaults>(app, "read_report_settings", {})
      .then((data) => {
        if (alive) setSettings(data);
      })
      .catch((e: Error) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [app, round]);
  async function save() {
    setBusy(true);
    setError("");
    try {
      await callReport(app, "update_report_settings", { set: changed });
      edit({});
      setRound((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your defaults.");
    } finally {
      setBusy(false);
    }
  }
  const set = (key: string, value: Value) => edit((old) => ({ ...old, [key]: value }));
  return (
    <section className="report-section" aria-label="Report defaults">
      <h2>Report defaults</h2>
      <p>These choices apply to new plans. Each launch still requires a separate approval.</p>
      {!settings && !error && <p role="status">Loading defaults…</p>}
      {settings?.layout.map((group) => (
        <fieldset key={group.title} disabled={busy}>
          <legend>{group.title}</legend>
          {group.items.map(({ property: key }) => {
            const field = settings.schema.properties[key],
              value = changed[key] ?? settings.values[key];
            if (!field) return null;
            return field.type === "boolean" ? (
              <label className="report-check" key={key}>
                <input
                  type="checkbox"
                  checked={value === true}
                  disabled={changed.project !== undefined && changed.project !== settings.values.project}
                  onChange={(e) => set(key, e.target.checked)}
                />
                {field.title}
              </label>
            ) : (
              <label key={key}>
                {field.title}
                {field.enum ? (
                  <select
                    value={String(value)}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (key === "project")
                        edit((old) => ({
                          ...Object.fromEntries(Object.entries(old).filter(([k]) => !k.startsWith("client_"))),
                          project: v,
                        }));
                      else set(key, v);
                    }}
                  >
                    {field.enum.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={field.type === "integer" ? "number" : "text"}
                    min={field.minimum}
                    max={field.maximum}
                    value={String(value)}
                    onChange={(e) => set(key, field.type === "integer" ? Number(e.target.value) : e.target.value)}
                  />
                )}
              </label>
            );
          })}
        </fieldset>
      ))}
      {error && <p role="alert">{error}</p>}
      <div className="report-buttons">
        <Button disabled={busy || !Object.keys(changed).length} onClick={() => void save()}>
          Save defaults
        </Button>
        <Button disabled={busy} variant="outline" onClick={onClose}>
          Close defaults
        </Button>
      </div>
    </section>
  );
}
export function ReportLibrary({
  projects,
  projectId,
  reports,
  query,
  busy,
  onSearch,
  onMore,
  onProject,
  onOpen,
  onStart,
  onDefaults,
}: {
  projects?: { id: string; name: string }[];
  projectId?: string;
  reports?: Row[];
  query: string;
  busy: boolean;
  onSearch: (query: string) => void;
  onMore?: () => void;
  onProject: (id: string) => void;
  onOpen: (r: Row) => void;
  onStart: () => void;
  onDefaults: () => void;
}) {
  const groups = [
    ["Needs review", ["inventory_review", "goals_review", "report_review"]],
    ["Running", ["coverage", "generation", "launching", "running", "drafting"]],
    ["Published", ["published"]],
    ["Closed", ["failed", "cancelled"]],
  ] as const;
  return (
    <section className="report-section">
      {projects && projects.length > 0 && (
        <label>
          Project
          <select value={projectId ?? ""} onChange={(e) => onProject(e.target.value)}>
            <option value="" disabled>
              Choose a project
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {projects?.length === 0 && <p>You don’t have access to a project yet.</p>}
      <div className="report-buttons">
        {projectId && <Button onClick={onStart}>New report</Button>}
        <Button variant="outline" onClick={onDefaults}>
          Report defaults
        </Button>
      </div>
      {projectId && <LibrarySearch key={projectId} query={query} busy={busy} onSearch={onSearch} onMore={onMore}>
      {reports?.length === 0 && <p>{query ? "No matching reports on this page." : "No reports in this project yet."}</p>}
      {groups.map(([title, steps]) => {
        const rows = reports?.filter((r) => steps.some((s) => s === r.step));
        return rows?.length ? (
          <section key={title}>
            <h2>{title}</h2>
            {rows.map((r) => (
              <button key={r.reportId} onClick={() => onOpen(r)}>
                {r.productName}{" "}
                <small>
                  · {r.step.replaceAll("_", " ")}
                  {r.latestVersion ? ` · v${r.latestVersion}` : ""}
                </small>
              </button>
            ))}
          </section>
        ) : null;
      })}
      </LibrarySearch>}
    </section>
  );
}
