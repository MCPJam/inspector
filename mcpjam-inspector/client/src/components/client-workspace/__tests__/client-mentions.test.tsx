import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { createFakeClientSession } from "@/shared/client-session/fake";
import type { SessionView } from "@/shared/client-session/types";
import { useSessionMentions } from "../client-mentions";

const KICKOFF = {
  type: "resource" as const,
  resourceUri: "notes://client-parts/kickoff",
  title: "Kickoff notes",
};

function mentionsOf(
  mentions?: NonNullable<
    SessionView["apps"]["entries"]
  >["servers"][number]["mentions"],
) {
  const fake = createFakeClientSession();
  fake.update({
    apps: {
      open: [],
      entries: {
        servers: [
          {
            serverId: "parts",
            name: "Client parts",
            entries: [],
            ...(mentions && { mentions }),
          },
          { serverId: "orders", name: "Orders", entries: [] },
        ],
      },
    },
    capabilities: {
      ...fake.session.view().capabilities,
      plugins: { available: true },
    },
  });
  const send = vi.fn(async () => ({
    ok: true as const,
    outcome: "executed" as const,
  }));
  const hook = renderHook(() =>
    useSessionMentions(fake.session.view(), send, fake.session.view),
  );
  return { send, hook };
}

describe("the composer's @-mentions from the session", () => {
  it("lists the servers that offer mention search, and searches through the session", async () => {
    const { send, hook } = mentionsOf({
      toolName: "search_mentions",
      found: { query: "kick", items: [KICKOFF] },
    });
    const mentions = hook.result.current.mentions!;
    const signal = new AbortController().signal;
    expect(await mentions.plugins(signal)).toEqual([
      { serverId: "parts", name: "Client parts" },
    ]);
    expect(await mentions.search("parts", "kick", signal)).toEqual([
      { serverId: "parts", toolName: "search_mentions", item: KICKOFF },
    ]);
    expect(send).toHaveBeenCalledWith({
      kind: "mention",
      serverId: "parts",
      query: "kick",
    });
    // What the session found was for another query.
    expect(await mentions.search("parts", "board", signal)).toEqual([]);

    act(() =>
      mentions.select(
        { serverId: "parts", toolName: "search_mentions", item: KICKOFF },
        { start: 0, end: 5, query: "kick" },
      ),
    );
    expect(hook.result.current.contextAttachments).toEqual([
      { id: "mention:0", title: "Kickoff notes", remove: expect.any(Function) },
    ]);
    act(() => hook.result.current.contextAttachments[0]!.remove!());
    expect(hook.result.current.contextAttachments).toEqual([]);
  });

  it("offers no @-mention where no server has a search", () => {
    expect(mentionsOf().hook.result.current.mentions).toBeUndefined();
  });

  it("says a search the session refused failed", async () => {
    const { send, hook } = mentionsOf({ toolName: "search_mentions" });
    send.mockResolvedValueOnce({
      ok: false,
      reason: "denied-by-policy",
    } as never);
    await expect(
      hook.result.current.mentions!.search(
        "parts",
        "kick",
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  });
});
