import { useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { Button } from "@mcpjam/design-system/button";
import { callReport } from "./bridge";

type Evidence = {
  projectId: string;
  reportId: string;
  version: number;
  findingId: string;
  title: string;
  summary: string;
  observed: string;
  severity: string | null;
};
export function AttachEvidence({
  app,
  projectId,
  reportId,
  version,
  findingId,
}: {
  app: Pick<App,"getHostCapabilities"|"callServerTool"|"updateModelContext">;
  projectId: string;
  reportId: string;
  version: number;
  findingId: string;
}) {
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  if (!app.getHostCapabilities()?.updateModelContext?.text) return null;
  async function attach() {
    setBusy(true);
    setNotice("");
    try {
      const item = await callReport<Evidence>(app, "get_report_evidence", {
        projectId,
        reportId,
        version,
        findingId,
      });
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text: `Report ${item.reportId} in project ${item.projectId}, version ${item.version}, finding ${item.findingId}.\n${item.title}\n${item.summary}\n${item.observed}`,
            _meta: {
              "openai/title": `${item.title} · v${item.version}`,
              "openai/group": { title: "MCPJam Reports" },
            },
          },
        ],
      });
      setNotice("Finding attached. You can remove it from the chat composer.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not attach this finding to the current chat.");
    } finally {
      setBusy(false);
    }
  }
  // Only this gesture writes context. Selecting, refreshing or reopening a report never reattaches it.
  return (
    <>
      <Button variant="outline" disabled={busy} onClick={() => void attach()}>
        Attach this finding to chat
      </Button>
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
