import { describe, expect, it } from "vitest";
import { claudeRawViewer, matchesClaudeHistory } from "../claude-raw-access";

const viewer = {
  actorId: "sender",
  projectId: "project",
  visibility: "private" as const,
  role: "member" as const,
};
const row = {
  _id: "row",
  chatSessionId: "chat",
  projectId: "project",
  userId: "sender",
  directVisibility: "private" as const,
};
const target = { ...viewer, sessionId: "row", chatSessionId: "chat" };

describe("Claude Raw access", () => {
  it("requires an identified member and scopes reads to the role and actor", () => {
    const scope = claudeRawViewer(viewer);
    expect(scope).toBeTruthy();
    expect(claudeRawViewer({ ...viewer, actorId: undefined })).toBeNull();
    expect(claudeRawViewer({ ...viewer, role: undefined })).toBeNull();
    expect(claudeRawViewer({ ...viewer, role: "guest" })).toBeNull();
    expect(claudeRawViewer({ ...viewer, role: "admin" })).not.toBe(scope);
    expect(claudeRawViewer({ ...viewer, actorId: "another" })).not.toBe(scope);
  });

  it("requires matching history, visibility and private ownership", () => {
    expect(matchesClaudeHistory(row, target)).toBe(true);
    for (const change of [
      { _id: "previous" },
      { chatSessionId: "previous" },
      { projectId: "previous" },
      { userId: "another" },
      { origin: "api" },
      { directVisibility: "project" as const },
    ])
      expect(matchesClaudeHistory({ ...row, ...change }, target)).toBe(false);
    expect(
      matchesClaudeHistory(
        { ...row, directVisibility: "project" },
        { ...target, actorId: "another", visibility: "project" },
      ),
    ).toBe(true);
    const projectless = { ...target, projectId: null };
    expect(
      matchesClaudeHistory({ ...row, projectId: undefined }, projectless),
    ).toBe(true);
    expect(matchesClaudeHistory(row, projectless)).toBe(false);
    expect(
      claudeRawViewer({ ...projectless, visibility: "project" }),
    ).toBeNull();
  });
});
