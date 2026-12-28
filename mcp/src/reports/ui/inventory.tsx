import { useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import type { PlatformReport, PlatformReportInventoryInput } from "@mcpjam/sdk/platform";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { approveReportAction } from "./actions";
import { callReport } from "./bridge";

type Item = PlatformReportInventoryInput["features"][number];
export function currentInventory(r: PlatformReport): Item[] {
  if (r.planning?.step === "inventory_review") return r.planning.inventory.features;
  return (r.inventory?.features ?? []).map((f) => ({
    id: f.id,
    name: f.name,
    surface: f.surface,
    ...(f.description ? { description: f.description } : {}),
    sources: f.sources.map((s) => ({
      url: s.url,
      ...(s.title ? { title: s.title } : {}),
      ...(s.sourceId ? { sourceId: s.sourceId } : {}),
    })),
  }));
}
export function Inventory({
  app,
  report,
  onRefresh,
}: {
  app: App;
  report: PlatformReport;
  onRefresh: () => void;
}) {
  const [draft, setDraft] = useState<Item[] | null>(null);
  const [base, setBase] = useState(report.planningRevision ?? 0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const revision = report.planningRevision ?? 0,
    features = draft ?? currentInventory(report);
  const conflict = draft !== null && revision !== base;
  function change(next: Item[]) {
    if (draft === null) setBase(revision);
    setDraft(next);
    setMessage("");
  }
  function update(index: number, next: Item) {
    change(features.map((f, i) => (i === index ? next : f)));
  }
  async function run(approve: boolean) {
    setBusy(true);
    setMessage("");
    const ref = {
      projectId: report.projectId,
      reportId: report.reportId,
      expectedPlanningRevision: draft ? base : revision,
    };
    try {
      if (approve) {
        const r = await approveReportAction(app, "approve_inventory", ref);
        setMessage(r.message ?? (r.committed ? "Inventory approved." : "Inventory remains open."));
      } else {
        await callReport(app, "update_draft", {
          ...ref,
          step: "inventory_review",
          planning: { inventory: { features } },
        });
        setDraft(null);
        setMessage("Inventory saved.");
      }
      onRefresh();
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Couldn't update the inventory. Refresh and try again.",
      );
      onRefresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="report-section">
      <h2>Which features should the report cover?</h2>
      <p>
        Edit the sourced features below or ask chat to save an inventory change. Approval starts
        goal generation.
      </p>
      <p className="report-muted">{draft ? "Unsaved changes" : `Planning revision ${revision}`}</p>
      {features.map((f, i) => (
        <fieldset key={f.id ?? i}>
          <legend>Feature {i + 1}</legend>
          <label>
            Feature name
            <Input value={f.name} onChange={(e) => update(i, { ...f, name: e.target.value })} />
          </label>
          <label>
            Surface
            <select
              value={f.surface}
              onChange={(e) =>
                update(i, {
                  ...f,
                  surface:
                    e.target.value === "ui" ? "ui" : e.target.value === "api" ? "api" : "mcp",
                })
              }
            >
              <option value="ui">UI</option>
              <option value="api">API</option>
              <option value="mcp">MCP</option>
            </select>
          </label>
          {f.sources.map((source, j) => (
            <label key={j}>
              Source {j + 1}
              <Input
                type="url"
                value={source.url}
                onChange={(e) =>
                  update(i, {
                    ...f,
                    sources: f.sources.map((s, k) => (k === j ? { url: e.target.value } : s)),
                  })
                }
              />
            </label>
          ))}
          <Button
            variant="outline"
            type="button"
            onClick={() => update(i, { ...f, sources: [...f.sources, { url: "" }] })}
          >
            Add source
          </Button>
          <Button
            variant="outline"
            type="button"
            onClick={() => change(features.filter((_, j) => j !== i))}
          >
            Remove feature
          </Button>
        </fieldset>
      ))}
      <Button
        variant="outline"
        type="button"
        onClick={() => change([...features, { name: "", surface: "mcp", sources: [{ url: "" }] }])}
      >
        Add feature
      </Button>
      {conflict && (
        <p role="alert">
          Another reviewer saved a new revision. Your edits are still here.{" "}
          <Button
            variant="outline"
            onClick={() => {
              setDraft(null);
              setBase(revision);
            }}
          >
            Load saved inventory
          </Button>
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <div className="report-buttons">
        <Button variant="outline" disabled={busy || conflict} onClick={() => void run(false)}>
          Save inventory
        </Button>
        <Button
          disabled={
            busy ||
            draft !== null ||
            report.planning?.step !== "inventory_review" ||
            features.length === 0
          }
          onClick={() => void run(true)}
        >
          Approve inventory
        </Button>
      </div>
    </section>
  );
}
