import { beforeEach, describe, expect, it } from "vitest";
import {
  AGENT_PANEL_STORAGE_KEY,
  useAgentPanelStore,
} from "../agent-panel/agent-panel-store";

function writeFromOtherTab(value: Record<string, unknown>) {
  const newValue = JSON.stringify({ isOpen: true, width: 420, ...value });
  window.localStorage.setItem(AGENT_PANEL_STORAGE_KEY, newValue);
  window.dispatchEvent(
    new StorageEvent("storage", { key: AGENT_PANEL_STORAGE_KEY, newValue }),
  );
}

function persisted() {
  return JSON.parse(
    window.localStorage.getItem(AGENT_PANEL_STORAGE_KEY) ?? "null",
  );
}

describe("agent panel store across tabs", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useAgentPanelStore.setState({
      isOpen: true,
      width: 420,
      activeSessionId: null,
      activeSessionProjectId: null,
    });
  });

  it("drops a foreign session in this tab without clearing the persisted one", () => {
    useAgentPanelStore.getState().setActiveSession("chat-a", "project-a");

    useAgentPanelStore.getState().dropForeignSession();

    expect(useAgentPanelStore.getState().activeSessionId).toBeNull();
    expect(persisted()).toMatchObject({
      activeSessionId: "chat-a",
      activeSessionProjectId: "project-a",
    });
  });

  it("keeps this tab's chat when another tab starts one in a different project", () => {
    useAgentPanelStore.getState().setActiveSession("chat-a", "project-a");

    writeFromOtherTab({
      activeSessionId: "chat-b",
      activeSessionProjectId: "project-b",
    });

    expect(useAgentPanelStore.getState()).toMatchObject({
      activeSessionId: "chat-a",
      activeSessionProjectId: "project-a",
    });
  });

  it("follows another tab's chat in the same project", () => {
    useAgentPanelStore.getState().setActiveSession("chat-a", "project-a");

    writeFromOtherTab({
      activeSessionId: "chat-a2",
      activeSessionProjectId: "project-a",
    });

    expect(useAgentPanelStore.getState().activeSessionId).toBe("chat-a2");
  });

  it("adopts another tab's chat when this tab has none open", () => {
    writeFromOtherTab({
      activeSessionId: "chat-b",
      activeSessionProjectId: "project-b",
    });

    expect(useAgentPanelStore.getState()).toMatchObject({
      activeSessionId: "chat-b",
      activeSessionProjectId: "project-b",
    });
  });

  it("keeps another tab's chat in storage when this tab resizes after dropping it", () => {
    useAgentPanelStore.getState().setActiveSession("chat-a", "project-a");
    useAgentPanelStore.getState().dropForeignSession();

    useAgentPanelStore.getState().setWidth(500);
    useAgentPanelStore.getState().setOpen(false);

    expect(persisted()).toMatchObject({
      isOpen: false,
      width: 500,
      activeSessionId: "chat-a",
      activeSessionProjectId: "project-a",
    });
  });

  it("keeps this tab's chat when another project's tab starts a new chat", () => {
    useAgentPanelStore.getState().setActiveSession("chat-a", "project-a");

    writeFromOtherTab({
      activeSessionId: null,
      activeSessionProjectId: "project-b",
    });

    expect(useAgentPanelStore.getState().activeSessionId).toBe("chat-a");
  });

  it("follows a new chat started in another tab on the same project", () => {
    useAgentPanelStore.getState().setActiveSession("chat-a", "project-a");

    writeFromOtherTab({
      activeSessionId: null,
      activeSessionProjectId: "project-a",
    });

    expect(useAgentPanelStore.getState()).toMatchObject({
      activeSessionId: null,
      activeSessionProjectId: null,
    });
  });

  it("records the cleared chat's project when this tab starts a new chat", () => {
    useAgentPanelStore.getState().setActiveSession("chat-a", "project-a");

    useAgentPanelStore.getState().setActiveSession(null, null);

    expect(useAgentPanelStore.getState().activeSessionProjectId).toBeNull();
    expect(persisted()).toMatchObject({
      activeSessionId: null,
      activeSessionProjectId: "project-a",
    });
  });

  it("does not carry another tab's eval chat into this tab's panel writes", () => {
    window.localStorage.setItem(
      AGENT_PANEL_STORAGE_KEY,
      JSON.stringify({
        isOpen: true,
        width: 420,
        activeSessionId: "eval-suite-1",
        activeSessionProjectId: "project-a",
      }),
    );

    useAgentPanelStore.getState().setOpen(false);

    expect(persisted()).toMatchObject({
      isOpen: false,
      activeSessionId: null,
      activeSessionProjectId: null,
    });
  });
});
