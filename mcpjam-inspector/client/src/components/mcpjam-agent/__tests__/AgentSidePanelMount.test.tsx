import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSidePanelMount } from "../AgentSidePanelMount";
import { useAgentPanelStore } from "@/stores/agent-panel/agent-panel-store";

vi.mock("../AgentSidePanel", () => ({
  AgentSidePanel: () => (
    <aside data-slot="agent-side-panel">
      Agent panel
      <textarea aria-label="Chat input" />
    </aside>
  ),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

function pressShortcut() {
  act(() => {
    fireEvent.keyDown(window, { key: "\\", ctrlKey: true });
  });
}

beforeEach(() => {
  useAgentPanelStore.setState({
    isOpen: false,
    activeSessionId: null,
    activeSessionProjectId: null,
  });
});

afterEach(() => {
  delete window.__MCP_RUNTIME_CONFIG__;
});

describe("AgentSidePanelMount", () => {
  it("mounts the panel and answers the shortcut while the agent is on", () => {
    render(
      <AgentSidePanelMount projectId="p" organizationId="org" activeTab="home" />,
    );
    expect(screen.getByText("Agent panel")).toBeInTheDocument();
    pressShortcut();
    expect(useAgentPanelStore.getState().isOpen).toBe(true);
  });

  it("mounts the general panel and answers the shortcut in Evaluate outside Describe", () => {
    render(
      <AgentSidePanelMount projectId="p" organizationId="org" activeTab="evaluate" />,
    );
    expect(screen.getByText("Agent panel")).toBeInTheDocument();
    pressShortcut();
    expect(useAgentPanelStore.getState().isOpen).toBe(true);
  });

  it("closes a scoped eval chat once Evaluate leaves Describe", () => {
    useAgentPanelStore.setState({
      isOpen: true,
      activeSessionId: "eval-old",
      activeSessionProjectId: "p",
    });
    const { container } = render(
      <AgentSidePanelMount projectId="p" organizationId="org" activeTab="evaluate" />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(useAgentPanelStore.getState().isOpen).toBe(false);
  });

  it("closes chat from its composer and hands focus back to Ask", () => {
    useAgentPanelStore.setState({ isOpen: true });
    const slot = document.createElement("div");
    slot.dataset.slot = "ask-trigger-slot";
    const ask = document.createElement("button");
    slot.append(ask);
    document.body.append(slot);
    try {
      render(
        <AgentSidePanelMount projectId="p" organizationId="org" activeTab="home" />,
      );
      const input = screen.getByRole("textbox", { name: "Chat input" });
      act(() => {
        fireEvent.keyDown(input, { key: "\\", ctrlKey: true });
      });
      expect(useAgentPanelStore.getState().isOpen).toBe(false);
      expect(document.activeElement).toBe(ask);
    } finally {
      slot.remove();
    }
  });

  it("leaves the shortcut to text fields outside chat", () => {
    render(
      <AgentSidePanelMount projectId="p" organizationId="org" activeTab="home" />,
    );
    const field = document.createElement("input");
    document.body.append(field);
    try {
      act(() => {
        fireEvent.keyDown(field, { key: "\\", ctrlKey: true });
      });
      expect(useAgentPanelStore.getState().isOpen).toBe(false);
    } finally {
      field.remove();
    }
  });

  it("mounts nothing and ignores the shortcut when the server turns the agent off", () => {
    window.__MCP_RUNTIME_CONFIG__ = { platformAgentDisabled: true };
    const { container } = render(
      <AgentSidePanelMount projectId="p" organizationId="org" activeTab="home" />,
    );
    expect(container).toBeEmptyDOMElement();
    pressShortcut();
    expect(useAgentPanelStore.getState().isOpen).toBe(false);
  });
});
