// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { acmeNotesReport, acmeNotesSwarmDraft, approvalBlockedReport } from "../../mcpjam-inspector/shared/__fixtures__/evaluation-report";
import { Report08 } from "../src/reports/ui/report08";

afterEach(cleanup);
function Fixture({partial=false}:{partial?:boolean}) {
  const [selected,pick]=useState("");
  const doc=partial?acmeNotesSwarmDraft():acmeNotesReport();
  return <Report08 doc={doc} product="Acme Notes" version={2} selected={selected} onSelect={pick}/>;
}
describe("Report 08",()=>{
  it("uses the accepted reading order and distinguishes frozen swarm evidence from unavailable benchmarks",()=>{
    render(<Fixture/>);
    expect(screen.getAllByRole("heading",{level:2}).map(h=>h.textContent)).toEqual(["Key findings","Results","Findings","Methodology"]);
    expect(screen.getByText(/no single-turn benchmark results/i)).toBeDefined();
    const swarm=document.getElementById("swarm-block")!;
    expect(within(swarm).getByText("4 counted sessions in this selection")).toBeDefined();
    fireEvent.click(within(swarm).getByRole("button",{name:/Test Client B/}));
    expect(within(swarm).getByText("2 counted sessions in this selection")).toBeDefined();
    expect(within(swarm).getByText("Results by persona")).toBeDefined();
  });
  it("omits blocked sessions from the flow but keeps their recorded details", () => {
    const doc = approvalBlockedReport();
    const blocked = doc.runs[1]!;
    blocked.clientId = "client-b";
    blocked.analysis.behavior = "Blocked behavior";
    render(<Report08 doc={doc} product="Acme Notes" version={2} selected="" onSelect={() => {}} />);
    const swarm = within(document.getElementById("swarm-block")!);
    const diagram = swarm.getByRole("img");
    expect(decodeURIComponent(diagram.getAttribute("src")!)).not.toContain("Blocked behavior");
    expect(swarm.getByText("1 counted session in this selection")).toBeDefined();
    fireEvent.click(swarm.getByRole("button", { name: /Test Client B/ }));
    expect(swarm.queryByRole("img")).toBeNull();
    expect(swarm.getByText(`${blocked.id} · Didn't run`)).toBeDefined();
  });

  it("links a key finding to the person and session evidence in the same version",()=>{
    render(<Fixture/>);
    const summary=document.getElementById("summary")!, chain=document.getElementById("chain")!;
    const button=within(summary).getByRole("button",{name:/Agents leave out the folder/});
    expect(button.textContent).toMatch(/Impacts · Team writer/);
    fireEvent.click(button);
    expect(within(chain).getByText("User impact")).toBeDefined();
    expect(within(chain).getByText(/Linked sessions · /).textContent).not.toContain("None recorded");
  });
  it("shows missing coverage and revision information without borrowing the full fixture",()=>{
    render(<Fixture partial/>);
    expect(screen.getByText("Coverage was not recorded.")).toBeDefined();
    expect(screen.getByText("No server revision was captured.")).toBeDefined();
    expect(screen.getByText("No findings were recorded for this version.")).toBeDefined();
  });
});
