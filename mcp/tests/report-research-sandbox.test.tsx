// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "@modelcontextprotocol/ext-apps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResearchForm } from "../src/reports/ui/research-form";
afterEach(cleanup);

describe("research consent in a sandboxed App", () => {
  it("validates before invoking the bridge and keeps a declined review open", async () => {
    const app = new App({ name: "test", version: "1.0.0" }, {});
    const wire = vi.spyOn(app, "callServerTool").mockImplementation(async ({ name }) => {
      if (name === "list_report_targets")
        return { content: [], structuredContent: { servers: [{ id: "s", name: "Notes MCP" }] } };
      if (name === "prepare_report_action")
        return { content: [], structuredContent: { native: true } };
      return {
        content: [],
        structuredContent: { committed: false, message: "Research was declined." },
      };
    });
    const started = vi.fn();
    render(<ResearchForm app={app} projectId="project" onStarted={started} onClose={() => {}} />);
    const start = screen.getByRole("button", { name: "Start research" });
    // A sandbox without allow-forms suppresses native submission before any submit event is delivered.
    expect(start.getAttribute("type")).toBe("button");
    fireEvent.click(start);
    expect(wire.mock.calls.map(([r]) => r.name)).toEqual(["list_report_targets"]);
    await screen.findByRole("option", { name: "Notes MCP" });
    fireEvent.change(screen.getByLabelText("Saved server"), { target: { value: "s" } });
    fireEvent.change(screen.getByLabelText("Product name"), { target: { value: "Notes" } });
    const website = screen.getByLabelText("Product website");
    fireEvent.change(website, { target: { value: "invalid" } });
    fireEvent.click(start);
    expect(wire.mock.calls).toHaveLength(1);
    fireEvent.change(website, { target: { value: "https://example.test" } });
    fireEvent.click(start);
    expect(await screen.findByText("Research was declined.")).toBeDefined();
    expect(started).not.toHaveBeenCalled();
    fireEvent.keyDown(website, { key: "Enter" });
    await waitFor(() =>
      expect(wire.mock.calls.filter(([r]) => r.name === "begin_report")).toHaveLength(2),
    );
    expect(
      wire.mock.calls
        .filter(([r]) => r.name === "begin_report")
        .map(([r]) => r.arguments?.idempotencyKey),
    ).toEqual([
      expect.any(String),
      wire.mock.calls.find(([r]) => r.name === "begin_report")?.[0].arguments?.idempotencyKey,
    ]);
    expect(started).not.toHaveBeenCalled();
  });
});
