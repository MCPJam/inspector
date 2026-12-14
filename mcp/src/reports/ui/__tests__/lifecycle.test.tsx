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
    render(React.createElement(ReportsApp)); await emit("workspace", "earlier");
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
  it("revokes the old document's tools before committing the replacement heading", async () => {
    let signal: AbortSignal | undefined;
    const observed: boolean[] = [];
    Object.defineProperty(window.document, "modelContext", { configurable: true, value: {
      registerTool: (_tool: unknown, options: { signal: AbortSignal }) => { signal = options.signal; },
    } });
    host.callServerTool.mockResolvedValue(read("one", 1));
    render(<React.Profiler id="report" onRender={() => {
      if (window.document.querySelector("h1")?.textContent === "two" && signal) observed.push(signal.aborted);
    }}><ReportsApp /></React.Profiler>);
    await emit("workspace", "one");
    await waitFor(() => expect(signal?.aborted).toBe(false));
    await emit("status", "two");
    expect(observed[0]).toBe(true);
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
  it("can open an older report by continuing a filtered page", async () => {
    host.callServerTool.mockImplementation(async ({arguments: a}) => ({
      content:[], structuredContent:a.cursor ? {reports:[row("Report 51")],nextCursor:null} : {reports:[],nextCursor:"next-page"},
    }));
    render(<ReportsApp/>); await act(() => host.ontoolresult({content:[],structuredContent:{view:"library",projectId:"p",reports:[row("Recent")]}}));
    fireEvent.change(screen.getByLabelText("Find reports"),{target:{value:"Older"}});
    fireEvent.keyDown(screen.getByLabelText("Find reports"),{key:"Enter"});
    await waitFor(()=>expect(screen.getByText("No matching reports on this page.")).toBeDefined());
    fireEvent.click(screen.getByRole("button",{name:"Load more reports"}));
    await waitFor(()=>expect(screen.getByRole("button",{name:/Report 51/})).toBeDefined());
    expect(host.callServerTool.mock.calls.map(([r])=>r.arguments)).toEqual([{projectId:"p",query:"Older"},{projectId:"p",query:"Older",cursor:"next-page"}]);
    expect(screen.queryByRole("button",{name:"Load more reports"})).toBeNull();
  });
  it("keeps the latest search when an earlier page arrives late", async () => {
    const slow=deferred<{content:never[]; structuredContent:{reports: ReturnType<typeof row>[]}}>();
    host.callServerTool.mockImplementation(({arguments:a})=>a.query==="first" ? slow.promise :
      Promise.resolve({content:[],structuredContent:{reports:[row("latest")],nextCursor:null}}));
    render(<ReportsApp/>); await act(() => host.ontoolresult({content:[],structuredContent:{view:"library",projectId:"p",reports:[]}}));
    for (const query of ["first","second"]) {
      fireEvent.change(screen.getByLabelText("Find reports"),{target:{value:query}});
      fireEvent.click(screen.getByRole("button",{name:"Search reports"}));
    }
    await waitFor(()=>expect(screen.getByRole("button",{name:/latest/})).toBeDefined());
    await act(async()=>{slow.resolve({content:[],structuredContent:{reports:[row("earlier")]}});await slow.promise;});
    expect(screen.queryByRole("button",{name:/earlier/})).toBeNull();
  });

  it("retains an initial library page whose tool result omitted the empty query", async () => {
    host.callServerTool.mockResolvedValue({content:[],structuredContent:{reports:[row("second")],nextCursor:null}});
    render(<ReportsApp/>); await act(()=>host.ontoolresult({content:[],structuredContent:{view:"library",projectId:"p",reports:[row("first")],nextCursor:"next"}}));
    fireEvent.click(screen.getByRole("button",{name:"Load more reports"}));
    await waitFor(()=>expect(screen.getByRole("button",{name:/second/})).toBeDefined());
    expect(screen.getByRole("button",{name:/first/})).toBeDefined();
  });
  it("releases report selection and WebMCP tools on returning to the library", async () => {
    const signals: AbortSignal[] = [];
    Object.defineProperty(window.document,"modelContext",{configurable:true,value:{
      registerTool: (_tool: unknown, opts: {signal:AbortSignal})=>signals.push(opts.signal),
    }});
    host.callServerTool.mockImplementation(async ({name})=>name==="load_report" ? read("one",1) :
      {content:[],structuredContent:{reports:[row("another")],nextCursor:null}});
    render(<ReportsApp/>); await emit("workspace","one",1);
    await waitFor(()=>expect(signals.length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button",{name:"Back to reports"}));
    await waitFor(()=>expect(screen.getByRole("button",{name:/another/})).toBeDefined());
    expect(signals.every(s=>s.aborted)).toBe(true);
    expect(screen.queryByRole("heading",{name:"Findings"})).toBeNull();
  });

});
