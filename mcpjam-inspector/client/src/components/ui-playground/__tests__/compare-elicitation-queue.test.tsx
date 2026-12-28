import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  CompareElicitationLane,
  CompareElicitationQueue,
} from "../compare-elicitation-queue";
import { mergeChatElicitations } from "@/hooks/use-owned-chat-elicitations";
import type { HostedElicitationRequestEvent } from "@/shared/hosted-elicitation";

const form = (
  id: string,
  chatSessionId: string,
  expiresAt = Date.now() + 60_000,
): HostedElicitationRequestEvent => ({
  kind: "request",
  rendezvousId: id,
  chatSessionId,
  serverId: "stateless",
  mode: "form",
  message: "What's your name?",
  requestedSchema: {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
  },
  expiresAt,
});

afterEach(() => vi.useRealTimers());

it.each([
  ["Claude Code", "OpenCode"],
  ["OpenCode", "Claude Code"],
])(
  "keeps %s active when %s asks and answers both original lanes",
  async (first, second) => {
    const firstRequest = form("first", "first-chat");
    const secondRequest = form("second", "second-chat");
    const firstResult = Promise.withResolvers<boolean>();
    const firstAnswer = vi.fn(() => firstResult.promise);
    const secondAnswer = vi.fn(async () => true);
    const lanes = (both: boolean) => (
      <CompareElicitationQueue>
        <CompareElicitationLane
          chatSessionId="first-chat"
          label={first}
          requests={mergeChatElicitations([firstRequest], [firstRequest])}
          respond={firstAnswer}
        />
        <CompareElicitationLane
          chatSessionId="second-chat"
          label={second}
          requests={both ? [secondRequest] : []}
          respond={secondAnswer}
        />
      </CompareElicitationQueue>
    );
    const view = render(lanes(false));
    fireEvent.change(screen.getByLabelText(/name/), {
      target: { value: "Ada" },
    });
    view.rerender(lanes(true));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByText(`Pane: ${first}`)).toBeInTheDocument();
    expect(screen.getByLabelText(/name/)).toHaveValue("Ada");
    const accept = screen.getByRole("button", { name: /accept/i });
    fireEvent.click(accept);
    fireEvent.click(accept);
    expect(firstAnswer).toHaveBeenCalledExactlyOnceWith({
      rendezvousId: "first",
      action: "accept",
      content: { name: "Ada" },
    });
    expect(secondAnswer).not.toHaveBeenCalled();
    await act(async () => firstResult.resolve(true));
    expect(screen.getByText(`Pane: ${second}`)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/name/), {
      target: { value: "Grace" },
    });
    fireEvent.click(screen.getByRole("button", { name: /accept/i }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(secondAnswer).toHaveBeenCalledExactlyOnceWith({
      rendezvousId: "second",
      action: "accept",
      content: { name: "Grace" },
    });
  },
);

it("drops a replaced chat's form and ignores its late answer while a sibling declines", async () => {
  const stale = form("stale", "old-chat");
  const formResult = Promise.withResolvers<boolean>();
  const oldAnswer = vi.fn(() => formResult.promise);
  const nextAnswer = vi.fn(async () => true);
  const sibling = form("sibling", "sibling-chat");
  const lanes = (chat: string) => (
    <CompareElicitationQueue>
      <CompareElicitationLane
        chatSessionId={chat}
        label="Claude Code"
        requests={[stale]}
        respond={oldAnswer}
      />
      <CompareElicitationLane
        chatSessionId="sibling-chat"
        label="OpenCode"
        requests={[sibling]}
        respond={nextAnswer}
      />
    </CompareElicitationQueue>
  );
  const view = render(lanes("old-chat"));
  fireEvent.change(screen.getByLabelText(/name/), { target: { value: "Ada" } });
  fireEvent.click(screen.getByRole("button", { name: /accept/i }));
  view.rerender(lanes("new-chat"));
  expect(screen.queryByText("Pane: Claude Code")).not.toBeInTheDocument();
  await act(async () => formResult.resolve(false));
  expect(screen.getByText("Pane: OpenCode")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /decline/i }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(nextAnswer).toHaveBeenCalledExactlyOnceWith({
    rendezvousId: "sibling",
    action: "decline",
  });
});

it("removes an expired form without answering it or blocking a sibling", async () => {
  vi.useFakeTimers();
  const respond = vi.fn(async () => true);
  render(
    <CompareElicitationQueue>
      <CompareElicitationLane
        chatSessionId="first"
        label="Expires"
        requests={[form("one", "first", Date.now() + 100)]}
        respond={respond}
      />
      <CompareElicitationLane
        chatSessionId="second"
        label="Next"
        requests={[form("two", "second")]}
        respond={respond}
      />
    </CompareElicitationQueue>,
  );
  expect(screen.getByText("Pane: Expires")).toBeInTheDocument();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(screen.queryByText("Pane: Expires")).not.toBeInTheDocument();
  expect(screen.getByText("Pane: Next")).toBeInTheDocument();
  expect(respond).not.toHaveBeenCalled();
});
