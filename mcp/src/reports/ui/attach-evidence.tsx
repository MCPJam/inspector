import { useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { Button } from "@mcpjam/design-system/button";
import { callReport } from "./bridge";

type Evidence = {
  projectId: string;
  reportId: string;
  version: number;
  findingId: string;
  uri: string;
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
  app: Pick<App, "getHostCapabilities" | "callServerTool" | "updateModelContext">;
  projectId: string;
  reportId: string;
  version: number;
  findingId: string;
}) {
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const supported = app.getHostCapabilities()?.updateModelContext;
  if (!supported?.text && !supported?.resourceLink) return null;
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
        content: supported?.resourceLink
          ? [
              {
                type: "resource_link",
                uri: item.uri,
                name: `${item.title} · v${item.version}`,
                mimeType: "application/json",
                _meta: { "openai/group": { title: "MCPJam Reports" } },
              },
            ]
          : [
              {
                type: "text",
                text: `Report ${item.reportId} in project ${item.projectId}, version ${item.version}, finding ${item.findingId}.\n${item.uri}\n${item.title}\n${item.summary}\n${item.observed}`,
                _meta: {
                  "openai/title": `${item.title} · v${item.version}`,
                  "openai/group": { title: "MCPJam Reports" },
                },
              },
            ],
      });
      setNotice("Sent this finding to the chat composer. You can remove it there.");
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
