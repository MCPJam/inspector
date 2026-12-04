import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaygroundLocalElicitation } from "../PlaygroundLocalElicitation";
import { useTaskElicitation } from "@/hooks/use-task-elicitation";
import { WebApiError } from "@/lib/apis/web/base";

const mockRespond = vi.hoisted(() => vi.fn());
const mockToastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apis/mcp-tasks-api", () => ({
  respondToTaskElicitation: mockRespond,
}));
vi.mock("sonner", () => ({ toast: { error: mockToastError } }));

class TestEventSource {
  static instances: TestEventSource[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  close = vi.fn();

  constructor(readonly url: string) {
    TestEventSource.instances.push(this);
  }

  emit(data: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

const request = {
  type: "elicitation_request",
  requestId: "local:request-1",
  serverId: "server-1",
  message: "Choose a date",
  schema: { type: "object", properties: {} },
  timestamp: "2027-01-15T00:00:00.000Z",
  owner: { chatSessionId: "playground-chat", turnId: "playground-turn" },
};

function TaskElicitationHarness() {
  const { elicitation } = useTaskElicitation();
  return <div>{elicitation?.message}</div>;
}

describe("Playground local elicitation stream", () => {
  beforeEach(() => {
    TestEventSource.instances = [];
    mockRespond.mockReset().mockResolvedValue({ ok: true });
    mockToastError.mockReset();
    vi.stubGlobal("EventSource", TestEventSource);
  });

  afterEach(() => vi.unstubAllGlobals());

  function renderRequest() {
    render(
      <PlaygroundLocalElicitation
        activeOwners={[request.owner]}
        chatSessionIds={[request.owner.chatSessionId]}
        enabled
      />,
    );
    const source = TestEventSource.instances[0];
    act(() => source.emit(request));
    return source;
  }

  it.each([
    ["accept", "Accept", {}],
    ["decline", "Decline", undefined],
    ["cancel", "Cancel", undefined],
  ] as const)("shows the request and sends %s through the local endpoint", async (action, label, content) => {
    const source = renderRequest();
    expect(source.url).toContain("/api/mcp/elicitation/stream");
    expect(screen.getByText("Choose a date")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: label }));

    await waitFor(() => expect(mockRespond).toHaveBeenCalledOnce());
    expect(mockRespond).toHaveBeenCalledWith(
      request.requestId,
      action,
      content,
      request.owner,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("only displays and answers the request for its owning chat and turn", async () => {
    const ownerA = {
      chatSessionId: "compare-chat-a",
      turnId: "compare-turn-a",
      compareId: "column-a",
    };
    const ownerB = {
      chatSessionId: "compare-chat-b",
      turnId: "compare-turn-b",
      compareId: "column-b",
    };
    const requestA = {
      ...request,
      requestId: "local:request-a",
      message: "Column A date",
      owner: ownerA,
    };
    const requestB = {
      ...request,
      requestId: "local:request-b",
      message: "Column B date",
      owner: ownerB,
    };

    render(
      <>
        <PlaygroundLocalElicitation
          activeOwners={[ownerA]}
          chatSessionIds={[ownerA.chatSessionId]}
          enabled
        />
        <PlaygroundLocalElicitation
          activeOwners={[ownerB]}
          chatSessionIds={[ownerB.chatSessionId]}
          enabled
        />
      </>,
    );
    const sources = TestEventSource.instances;
    expect(sources).toHaveLength(2);

    act(() => sources.forEach((source) => source.emit(requestA)));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByText("Column A date")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(mockRespond).toHaveBeenCalledOnce());
    expect(mockRespond).toHaveBeenCalledWith(
      requestA.requestId,
      "accept",
      {},
      ownerA,
    );

    act(() => sources.forEach((source) => source.emit(requestB)));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByText("Column B date")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(mockRespond).toHaveBeenCalledTimes(2));
    expect(mockRespond).toHaveBeenLastCalledWith(
      requestB.requestId,
      "cancel",
      undefined,
      ownerB,
    );
  });

  it("ignores hosted mode, task requests, and non-managed request ids", () => {
    const { unmount } = render(
      <PlaygroundLocalElicitation
        activeOwners={[request.owner]}
        chatSessionIds={[request.owner.chatSessionId]}
        enabled={false}
      />,
    );
    expect(TestEventSource.instances).toHaveLength(0);
    unmount();

    render(
      <PlaygroundLocalElicitation
        activeOwners={[request.owner]}
        chatSessionIds={[request.owner.chatSessionId]}
        enabled
      />,
    );
    const source = TestEventSource.instances[0];
    act(() => {
      source.emit({ ...request, relatedTaskId: "task-1" });
      source.emit({ ...request, requestId: "sdk-request-1" });
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each(["elicitation_complete", "elicitation_aborted"] as const)(
    "closes the form on %s",
    async (type) => {
      const source = renderRequest();
      expect(screen.getByRole("dialog")).toBeInTheDocument();

      act(() => source.emit({ type, requestId: request.requestId, owner: request.owner }));

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    },
  );

  it("does not submit a second answer while the first is pending", async () => {
    let resolveResponse!: (value: { ok: boolean }) => void;
    mockRespond.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveResponse = resolve;
      }),
    );
    renderRequest();
    const accept = screen.getByRole("button", { name: "Accept" });

    act(() => {
      fireEvent.click(accept);
      fireEvent.click(accept);
    });

    expect(mockRespond).toHaveBeenCalledOnce();
    await act(async () => resolveResponse({ ok: true }));
  });

  it("queues local requests by id and promotes the next when one completes", async () => {
    const first = { ...request, message: "First date" };
    const second = {
      ...request,
      requestId: "local:request-2",
      message: "Second date",
      owner: { chatSessionId: "compare-chat-a", turnId: "compare-turn-a", compareId: "model-a" },
    };
    const third = {
      ...request,
      requestId: "local:request-3",
      message: "Third date",
      owner: { chatSessionId: "compare-chat-b", turnId: "compare-turn-b", compareId: "model-b" },
    };
    render(
      <PlaygroundLocalElicitation
        activeOwners={[first.owner, second.owner, third.owner]}
        chatSessionIds={[
          first.owner.chatSessionId,
          second.owner.chatSessionId,
          third.owner.chatSessionId,
        ]}
        enabled
      />,
    );
    const source = TestEventSource.instances[0];

    act(() => {
      source.emit(first);
      source.emit(second);
    });
    expect(screen.getByText("First date")).toBeInTheDocument();
    expect(screen.queryByText("Second date")).not.toBeInTheDocument();

    act(() => {
      source.emit({ type: "elicitation_complete", requestId: first.requestId, owner: first.owner });
      source.emit(third);
    });
    await waitFor(() =>
      expect(screen.getByText("Second date")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Third date")).not.toBeInTheDocument();

    act(() =>
      source.emit({ type: "elicitation_aborted", requestId: second.requestId, owner: second.owner }),
    );
    await waitFor(() =>
      expect(screen.getByText("Third date")).toBeInTheDocument(),
    );
  });

  it("keeps task elicitation single-slot", () => {
    render(<TaskElicitationHarness />);
    const source = TestEventSource.instances[0];
    act(() =>
      source.emit({ ...request, requestId: "task:request-1", relatedTaskId: "t1" }),
    );
    expect(screen.getByText("Choose a date")).toBeInTheDocument();

    act(() =>
      source.emit({
        ...request,
        requestId: "task:request-2",
        relatedTaskId: "t2",
        message: "Next task request",
      }),
    );
    expect(screen.getByText("Next task request")).toBeInTheDocument();
    expect(screen.queryByText("Choose a date")).not.toBeInTheDocument();
  });

  it("shows an expiry message instead of suggesting a retry", async () => {
    mockRespond.mockRejectedValueOnce(
      new WebApiError(404, null, "Unknown or expired requestId"),
    );
    renderRequest();

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        "This form expired. Send your message again to open a new form.",
      ),
    );
    expect(mockToastError).not.toHaveBeenCalledWith(
      "Couldn't send the response. Try again.",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
