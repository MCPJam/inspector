// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acmeNotesReport } from "../../../../../mcpjam-inspector/shared/__fixtures__/evaluation-report";
import { ReportsApp } from "../app";

const host = vi.hoisted(() => ({
  callServerTool: vi.fn(),
  requestDisplayMode: vi.fn(),
  getHostContext: () => ({ availableDisplayModes: ["inline", "fullscreen"] }),
  ontoolresult: async (_result: Record<string, unknown>) => {},
}));
vi.mock("@modelcontextprotocol/ext-apps/react", () => ({
  useDocumentTheme: () => "light",
  useApp: ({ onAppCreated }: { onAppCreated: (app: typeof host) => void }) => {
    onAppCreated(host);
    return { app: host };
  },
}));
function deferred<T>() {
  let resolve!: (r: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const row = (reportId: string) => ({ projectId: "p", reportId, productName: reportId, step: "published", latestVersion: 2 });
const document = acmeNotesReport();
const read = (reportId: string, version: number) => ({ structuredContent: { report: {
  ...row(reportId), documentVersion: version, document, versions: [1,2].map(v => ({ version:v, status:"published" })),
  history: [], approvals: [], launch:null, planningRevision:0,
} }, content: [] });
const emit = async (view: string, reportId: string, version = 1) =>
  act(() => host.ontoolresult({ content: [], structuredContent: { view, report: row(reportId), version, pinnedVersion: version } }));
beforeEach(() => {
  host.callServerTool.mockReset(); host.requestDisplayMode.mockReset();
});
afterEach(() => { cleanup(); Reflect.deleteProperty(window.document, "modelContext"); });
describe("Reports workspace lifecycle", () => {
  it("keeps a newer error visible when the previous document read completes", async () => {
    const pending = deferred<ReturnType<typeof read>>();
    host.callServerTool.mockReturnValue(pending.promise);
    render(<ReportsApp/>); await emit("workspace", "earlier");
    await act(() => host.ontoolresult({ isError:true, content:[{type:"text",text:"Access changed."}] }));
    await act(async () => { pending.resolve(read("earlier",1)); await pending.promise; });
    expect(screen.getByRole("alert").textContent).toContain("Access changed.");
    expect(screen.queryByText("earlier")).toBeNull();
    expect(screen.queryByRole("button",{name:"Refresh report"})).toBeNull();
  });
  it("ignores an old fullscreen reply after a different tool result opens", async () => {
    const pending = deferred<{mode:string}>(); host.requestDisplayMode.mockReturnValue(pending.promise);
    host.callServerTool.mockResolvedValue({ structuredContent:{}, content:[] });
    render(<ReportsApp/>); await emit("status","earlier");
    fireEvent.click(screen.getByRole("button",{name:"Open full report"}));
    await emit("status","later"); await act(async () => { pending.resolve({mode:"fullscreen"}); await pending.promise; });
    expect(screen.getByRole("heading",{name:"later"})).toBeDefined();
    expect(host.callServerTool.mock.calls.filter(([p])=>p.name==="load_report")).toHaveLength(0);
  });
  it("releases view tools when another version opens and on unmount", async () => {
    const lifetimes: AbortSignal[] = [];
    Object.defineProperty(window.document, "modelContext", { configurable:true, value:{
      registerTool: (_tool: unknown, opts: {signal:AbortSignal}) => lifetimes.push(opts.signal),
    } });
    host.callServerTool.mockImplementation(async ({ arguments: args }) => read(args.reportId,args.version));
    const root=render(<ReportsApp/>); await emit("workspace","one",1);
    await waitFor(()=>expect(lifetimes.length).toBeGreaterThan(0));
    const old=lifetimes[0]; await emit("workspace","one",2);
    await waitFor(()=>expect(lifetimes.at(-1)).not.toBe(old)); expect(old.aborted).toBe(true);
    const newest=lifetimes.at(-1); root.unmount();expect(newest?.aborted).toBe(true);
  });
});
