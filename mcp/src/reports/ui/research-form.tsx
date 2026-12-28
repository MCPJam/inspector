import { useEffect, useRef, useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { callReport } from "./bridge";
import { approveReportAction, type ActionResult } from "./actions";

export interface ResearchRequest {
  projectId: string;
  serverId: string;
  productName: string;
  website: string;
  idempotencyKey: string;
}
export function ResearchForm({
  app,
  projectId,
  initial,
  onStarted,
  onClose,
}: {
  app: App;
  projectId: string;
  initial?: ResearchRequest;
  onStarted: (report: NonNullable<ActionResult["report"]>) => void;
  onClose: () => void;
}) {
  const [key] = useState(() => initial?.idempotencyKey ?? crypto.randomUUID());
  const [servers, setServers] = useState<{ id: string; name: string }[]>([]);
  const [serverId, setServerId] = useState(initial?.serverId ?? "");
  const [name, setName] = useState(initial?.productName ?? "");
  const [website, setWebsite] = useState(initial?.website ?? "");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const awaitingApproval = useRef(false);
  useEffect(() => {
    let active = true;
    callReport<{ servers: { id: string; name: string }[] }>(app, "list_report_targets", {
      projectId,
    })
      .then((v) => {
        if (active) setServers(v.servers);
      })
      .catch((e: Error) => {
        if (active) setNotice(e.message);
      });
    return () => {
      active = false;
    };
  }, [app, projectId]);
  async function start() {
    if (awaitingApproval.current || !form.current?.reportValidity()) return;
    if (!name.trim()) {
      setNotice("Enter the product name before starting research.");
      return;
    }
    awaitingApproval.current = true;
    setBusy(true);
    setNotice("");
    try {
      const r = await approveReportAction(app, "begin_report", {
        projectId,
        serverId,
        productName: name.trim(),
        website: website.trim(),
        idempotencyKey: key,
      });
      if (r.committed && r.report) onStarted(r.report);
      else setNotice(r.message ?? "Research was not started.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Couldn't start coverage research. Try again.");
    } finally {
      awaitingApproval.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="report-section">
      <h2>Start coverage research?</h2>
      <p>
        Research reads the product website and can use credits. The swarm requires a separate
        approval.
      </p>
      <form
        ref={form}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.nativeEvent.isComposing ||
            !(event.target instanceof HTMLInputElement)
          )
            return;
          event.preventDefault();
          void start();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <label>
          Saved server
          <select required value={serverId} onChange={(e) => setServerId(e.target.value)}>
            <option value="">Choose a server</option>
            {servers.map((s) => (
              <option value={s.id} key={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Product name
          <Input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Product website
          <Input type="url" required value={website} onChange={(e) => setWebsite(e.target.value)} />
        </label>
        {notice && <p role="status">{notice}</p>}
        <div className="report-buttons">
          {/* Some hosts sandbox form submission. The explicit gesture uses the MCP bridge directly. */}
          <Button disabled={busy} type="button" onClick={() => void start()}>
            Start research
          </Button>
          <Button disabled={busy} type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}
