import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AgentSidePanelTrigger } from "../AgentSidePanelTrigger";
import { useDescribeSurface } from "@/lib/mcpjam-agent/describe-surface";
import { useAgentPanelStore } from "@/stores/agent-panel/agent-panel-store";
const route = vi.hoisted(() => ({ tab: "home" }));
vi.mock("@/lib/app-navigation", () => ({ useActiveTab: () => route.tab }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
beforeEach(() => {
  useDescribeSurface.setState({ scope: null });
  useAgentPanelStore.setState({ isOpen: false, activeSessionId: null, activeSessionProjectId: null });
});
it.each(["home", "servers", "chat", "settings", "tools", "evals"])("offers Ask MCPJam on %s", (tab) => {
  route.tab = tab;
  render(<AgentSidePanelTrigger />);
  fireEvent.click(screen.getByRole("button", { name: "Ask MCPJam" }));
  expect(useAgentPanelStore.getState().isOpen).toBe(true);
});
it("moves focus into the panel when Ask opens it", () => {
  route.tab = "home";
  const panel = document.createElement("aside");
  panel.dataset.slot = "agent-side-panel";
  panel.append(document.createElement("textarea"));
  document.body.append(panel);
  try {
    render(<AgentSidePanelTrigger />);
    const ask = screen.getByRole("button", { name: "Ask MCPJam" });
    ask.focus();
    fireEvent.click(ask);
    expect(document.activeElement).toBe(panel.querySelector("textarea"));
  } finally {
    panel.remove();
  }
});
it("opens general chat in Evaluate outside Describe", () => {
  route.tab = "evaluate";
  useAgentPanelStore.setState({ activeSessionId: "eval-old", activeSessionProjectId: "p" });
  render(<AgentSidePanelTrigger />);
  fireEvent.click(screen.getByRole("button", { name: "Ask MCPJam" }));
  expect(useAgentPanelStore.getState()).toMatchObject({ isOpen: true, activeSessionId: null });
});
it("opens scoped chat in Describe", () => {
  route.tab = "evaluate";
  useDescribeSurface.setState({ scope: { kind: "evals", version: 1, id: "scope", projectId: "p", suiteId: "s", suiteName: "Suite", caseId: "draft:describe" } });
  render(<AgentSidePanelTrigger />);
  fireEvent.click(screen.getByRole("button", { name: "Ask MCPJam" }));
  expect(useAgentPanelStore.getState().isOpen).toBe(true);
  expect(useAgentPanelStore.getState().activeSessionProjectId).toBe("p");
});
it("hides Ask MCPJam everywhere when the server turns the agent off", () => {
  window.__MCP_RUNTIME_CONFIG__ = { platformAgentDisabled: true };
  try {
    useDescribeSurface.setState({ scope: { kind: "evals", version: 1, id: "scope", projectId: "p", suiteId: "s", suiteName: "Suite", caseId: "draft:describe" } });
    for (const tab of ["home", "servers", "chat", "evaluate"]) {
      route.tab = tab;
      const { unmount } = render(<AgentSidePanelTrigger />);
      expect(screen.queryByRole("button", { name: "Ask MCPJam" })).toBeNull();
      unmount();
    }
  } finally {
    delete window.__MCP_RUNTIME_CONFIG__;
  }
});
