import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/components/mcpjam-agent/McpjamAgentComposer", () => ({
  McpjamAgentComposer: ({ header }: { header: ReactNode }) => (
    <div>{header}</div>
  ),
}));

import { McpjamAgentHero } from "../McpjamAgentHero";
import {
  appendRecentMcpjamAgentSession,
  loadRecentMcpjamAgentSessions,
} from "../recent-sessions";

function renderHero(projectId: string | null) {
  return render(
    <McpjamAgentHero
      surface="test"
      projectId={projectId}
      onSessionStart={vi.fn()}
      onResumeSession={vi.fn()}
    />,
  );
}

describe("McpjamAgentHero recent chat", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("offers this project's latest chat, not a newer one from another project", () => {
    appendRecentMcpjamAgentSession({
      id: "chat-a",
      title: "Project A chat",
      ts: 1,
      projectId: "project-a",
    });
    appendRecentMcpjamAgentSession({
      id: "chat-b",
      title: "Project B chat",
      ts: 2,
      projectId: "project-b",
    });

    renderHero("project-a");

    expect(screen.getByText("Project A chat")).toBeTruthy();
    expect(screen.queryByText("Project B chat")).toBeNull();
  });

  it("hides the pill when the project has no recent chat", () => {
    appendRecentMcpjamAgentSession({
      id: "chat-b",
      title: "Project B chat",
      ts: 2,
      projectId: "project-b",
    });

    renderHero("project-a");

    expect(screen.queryByText("Recent chat")).toBeNull();
  });

  it("keeps this project's chat after many newer chats in another project", () => {
    appendRecentMcpjamAgentSession({
      id: "chat-a",
      title: "Project A chat",
      ts: 1,
      projectId: "project-a",
    });
    for (let i = 0; i < 20; i++) {
      appendRecentMcpjamAgentSession({
        id: `chat-b-${i}`,
        title: `Project B chat ${i}`,
        ts: 2 + i,
        projectId: "project-b",
      });
    }

    renderHero("project-a");

    expect(screen.getByText("Project A chat")).toBeTruthy();
  });

  it("skips eval chats", () => {
    appendRecentMcpjamAgentSession({
      id: "chat-a",
      title: "Project A chat",
      ts: 1,
      projectId: "project-a",
    });
    appendRecentMcpjamAgentSession({
      id: "eval-suite-1",
      title: "Eval chat",
      ts: 2,
      projectId: "project-a",
    });

    renderHero("project-a");

    expect(screen.getByText("Project A chat")).toBeTruthy();
    expect(screen.queryByText("Eval chat")).toBeNull();
  });

  it("keeps this project's chat after many newer eval chats", () => {
    appendRecentMcpjamAgentSession({
      id: "chat-a",
      title: "Project A chat",
      ts: 1,
      projectId: "project-a",
    });
    for (let i = 0; i < 20; i++) {
      appendRecentMcpjamAgentSession({
        id: `eval-suite-${i}`,
        title: `Eval chat ${i}`,
        ts: 2 + i,
        projectId: "project-a",
      });
    }

    renderHero("project-a");

    expect(screen.getByText("Project A chat")).toBeTruthy();
  });

  it("keeps the project on stored entries", () => {
    appendRecentMcpjamAgentSession({
      id: "chat-a",
      title: "Project A chat",
      ts: 1,
      projectId: "project-a",
    });

    expect(loadRecentMcpjamAgentSessions()[0]).toMatchObject({
      projectId: "project-a",
    });
  });
});
