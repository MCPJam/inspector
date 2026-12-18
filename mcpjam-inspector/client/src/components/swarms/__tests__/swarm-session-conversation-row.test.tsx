import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { JourneySessionRow } from "@/lib/swarm-api";
import { SwarmSessionConversationRow } from "../swarm-session-conversation-row";

vi.mock("convex/react", () => ({ useQuery: () => undefined }));

const row: JourneySessionRow = {
  id: "session-1",
  chatSessionId: "chat-1",
  projectId: "project-1",
  hostId: "host-1",
  startedAt: 1796937000000,
  firstMessagePreview: "Find a flight to Paris",
  personaLabel: "Weekend traveler",
  conversation: { goal: "Book travel", clientName: "Claude" },
};

describe("SwarmSessionConversationRow", () => {
  it("leads with the opening message and shows persona, client, and start time", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      <SwarmSessionConversationRow row={row} selected onSelect={onSelect} />,
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true");
    const title = screen.getByText("Find a flight to Paris");
    const persona = screen.getByText("Weekend traveler");
    expect(persona).toHaveAttribute("class", expect.stringContaining("truncate"));
    expect(screen.getByText("Claude")).toBeInTheDocument();
    const time = container.querySelector("time");
    expect(time).toHaveAttribute(
      "datetime", new Date(row.startedAt).toISOString(),
    );
    expect(title.nextElementSibling).toBe(time);
    expect(time?.nextElementSibling).toContainElement(persona);
    expect(screen.queryByText("Conversation 1")).toBeNull();
    await userEvent.click(screen.getByRole("button"));
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it.each([
    { session: { ...row, firstMessagePreview: " " }, goalLabel: undefined, title: "Book travel" },
    { session: { ...row, firstMessagePreview: "", conversation: undefined }, goalLabel: "Saved goal", title: "Saved goal" },
    { session: { ...row, firstMessagePreview: undefined, conversation: undefined }, goalLabel: undefined, title: "Swarm session" },
  ])("uses $title when the opening message is missing", ({ session, goalLabel, title }) => {
    render(
      <SwarmSessionConversationRow
        row={session} goalLabel={goalLabel} selected={false} onSelect={() => {}}
      />,
    );
    expect(screen.getByText(title)).toBeInTheDocument();
  });
});
