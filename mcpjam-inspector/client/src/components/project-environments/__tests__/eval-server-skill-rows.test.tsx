import { act, render, screen } from "@testing-library/react";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import { expect, it, vi } from "vitest";
import { authFetch } from "@/lib/session-token";
import { EvalServerSkillRows } from "../eval-server-skill-rows";

vi.mock("@/lib/session-token", () => ({ authFetch: vi.fn() }));

it("opens without a saved selection and subscribes when a selection is added", async () => {
  const client = new ConvexReactClient("http://127.0.0.1:3210");
  const listeners = new Set<() => void>();
  const candidate = {
    serverId: "server",
    uri: "skill://reporting/SKILL.md",
    name: "Reporting",
    description: "Report a value",
  };
  const fetchList = vi.mocked(authFetch).mockResolvedValue(
    Response.json({ skills: [candidate] }),
  );
  let versions: unknown;
  const watch = vi.spyOn(client, "watchQuery").mockImplementation(() => ({
    onUpdate: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    localQueryResult: () => versions,
    localQueryLogs: () => undefined,
    journal: () => undefined,
  }));
  function picker(projectId: string, skillIds: string[] = []) {
    return (
      <ConvexProvider client={client}>
        <EvalServerSkillRows
          projectId={projectId}
          serverIds={["server"]}
          captured={[]}
          hasHeading={false}
          disabled={false}
          choice={{
            offerNew: !skillIds.length,
            value: { mode: "explicit", skillIds },
            across: {
              partialIds: new Set(),
              largestCount: skillIds.length,
              canAdd: () => true,
            },
            onChange: vi.fn(),
          }}
        />
      </ConvexProvider>
    );
  }

  try {
    const { rerender, unmount } = render(picker("project"));
    expect(
      await screen.findByRole("checkbox", { name: "Reporting" }),
    ).toBeVisible();
    expect(fetchList).toHaveBeenCalledOnce();
    expect(watch).not.toHaveBeenCalled();

    rerender(picker("project", ["selection"]));
    expect(listeners.size).toBe(1);
    const firstWatch = watch.mock.calls[0];
    expect(getFunctionName(firstWatch[0])).toBe(
      "serverSkills:listEvalServerSkillVersions",
    );
    expect(firstWatch[1]).toEqual({
      projectId: "project",
      selectionId: "selection",
    });
    act(() => {
      versions = [
        {
          versionId: "version",
          versionHash: "1234567890abcdef",
          serverId: candidate.serverId,
          manifest: {
            skillUri: candidate.uri,
            frontmatter: { name: candidate.name },
          },
        },
      ];
      listeners.forEach((listener) => listener());
    });
    expect(screen.getByRole("checkbox", { name: "Reporting" })).toBeChecked();
    const originalListener = [...listeners][0];
    rerender(picker("project", ["selection"]));
    expect([...listeners]).toEqual([originalListener]);

    rerender(picker("another-project", ["selection"]));
    expect(watch.mock.lastCall?.[1]).toEqual({
      projectId: "another-project",
      selectionId: "selection",
    });
    expect(listeners.size).toBe(1);
    expect(listeners.has(originalListener)).toBe(false);
    unmount();
    expect(listeners.size).toBe(0);
  } finally {
    await client.close();
  }
});
