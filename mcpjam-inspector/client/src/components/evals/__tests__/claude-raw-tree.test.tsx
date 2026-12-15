import { fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "@/test";
import { authFetch } from "@/lib/session-token";
import {
  claudeInventorySchema,
  type ClaudeInventory,
} from "@/shared/claude-inventory";
import { ClaudeRawTree } from "../claude-raw-tree";

vi.mock("@/lib/session-token", () => ({ authFetch: vi.fn() }));

const inventory: ClaudeInventory = {
  source: "hosted",
  partial: true,
  attempts: [1, 2].map((index) => ({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    entries: [
      ["inline", "alpha"],
      ["deferred", "beta"],
      ["reference", "beta"],
    ],
  })),
};

function toggle(key: string) {
  const button = screen
    .getByText(`"${key}"`)
    .parentElement?.querySelector("button");
  if (!button) throw new Error("Missing JSON disclosure");
  fireEvent.click(button);
}

describe("Claude Code Raw", () => {
  it("reads only the expanded saved turn, keeps identical retries and drops names on scope changes", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(
      Response.json({ ok: true, inventory }),
    );
    const props = {
      scope: "one",
      sessionId: "row",
      turns: [{ turnId: "first" }, { turnId: "second" }],
      entries: [
        {
          turnId: "first",
          promptIndex: 0,
          stepIndex: 0,
          payload: { system: "original", tools: {}, messages: [] },
        },
      ],
    };
    const { rerender, container } = renderWithProviders(
      <ClaudeRawTree {...props} />,
    );
    expect(authFetch).not.toHaveBeenCalled();
    toggle("second");
    await waitFor(() =>
      expect(container.textContent).toContain("Backend proxy"),
    );
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch).toHaveBeenCalledWith(
      "/api/web/chat-history/claude-inventory?sessionId=row&turnId=second",
      expect.objectContaining({ method: "GET" }),
    );
    expect(container.textContent).not.toContain("capturedRequests");
    expect(container.textContent).toContain("Partial");
    expect(container.textContent?.match(/alpha/g)).toHaveLength(2);
    expect(container.textContent?.match(/beta/g)).toHaveLength(4);
    toggle("second");
    await waitFor(() => expect(container.textContent).not.toContain("alpha"));
    vi.mocked(authFetch).mockResolvedValueOnce(
      Response.json({ ok: true, inventory: null }),
    );
    toggle("second");
    await waitFor(() =>
      expect(container.textContent).toContain("Not captured"),
    );
    expect(authFetch).toHaveBeenCalledTimes(2);
    rerender(<ClaudeRawTree {...props} scope="two" />);
    expect(container.textContent).not.toContain("alpha");
  });

  it("labels empty definitions and generated previews separately", () => {
    const { container } = renderWithProviders(
      <ClaudeRawTree
        scope="local"
        sessionId={null}
        generatedPreview={{ system: "", tools: {}, messages: [] }}
        entries={[]}
        turns={[
          {
            turnId: "local",
            inventory: {
              source: "local",
              attempts: [
                {
                  id: inventory.attempts[0].id,
                  empty: true,
                  entries: [["reference", "gamma"]],
                },
              ],
            },
          },
          { turnId: "legacy" },
        ]}
      />,
    );
    toggle("local");
    toggle("toolNames");
    toggle("attempts");
    const attempt = container.querySelector('button[data-state="closed"]');
    if (!attempt) throw new Error("Missing attempt disclosure");
    fireEvent.click(attempt);
    toggle("legacy");
    expect(container.textContent).toContain("Local gateway");
    expect(container.textContent).toContain("Empty definitions");
    expect(container.textContent).toContain("Not captured");
    expect(container.textContent).toContain("generatedPreview");
    expect(container.textContent).not.toContain("capturedRequests");
  });

  it("rejects extra fields, byte overflow, duplicate IDs and contradictory empty flags", () => {
    const attempt = inventory.attempts[0];
    for (const attempts of [
      [{ ...attempt, arguments: {} }],
      [{ ...attempt, entries: [["inline", "é".repeat(65)]] }],
      [{ ...attempt, entries: Array(40).fill(["inline", "a".repeat(100)]) }],
      [attempt, attempt],
      [{ ...attempt, empty: true }],
    ])
      expect(
        claudeInventorySchema.safeParse({ ...inventory, attempts }).success,
      ).toBe(false);
  });
});
