import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaygroundLocalElicitation } from "../PlaygroundLocalElicitation";
import { useTaskElicitation } from "@/hooks/use-task-elicitation";
import { WebApiError } from "@/lib/apis/web/base";
import type { LocalPlaygroundElicitationRequest } from "@/shared/local-playground-elicitation";

const mockToastError = vi.hoisted(() => vi.fn());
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

const owner = { chatSessionId: "playground-chat", turnId: "playground-turn" };
const request: LocalPlaygroundElicitationRequest = {
  kind: "request",
  requestId: "local:request-1",
  serverId: "server-1",
  message: "Choose a date",
  schema: { type: "object", properties: {} },
  timestamp: "2027-01-15T00:00:00.000Z",
  owner,
};

function TaskElicitationHarness() {
  const { elicitation } = useTaskElicitation();
  return <div>{elicitation?.message}</div>;
}

describe("Playground local elicitation", () => {
  beforeEach(() => {
    TestEventSource.instances = [];
    mockToastError.mockReset();
    vi.stubGlobal("EventSource", TestEventSource);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["accept", "Accept", {}],
    ["decline", "Decline", undefined],
    ["cancel", "Cancel", undefined],
  ] as const)("answers local requests without an elicitation EventSource (%s)", async (action, label, content) => {
    const respond = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <PlaygroundLocalElicitation requests={[request]} respond={respond} />,
    );
    expect(TestEventSource.instances).toHaveLength(0);
    expect(screen.getByText("Choose a date")).toBeInTheDocument();
    expect(screen.getByText("server-1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: label }));

    await waitFor(() => expect(respond).toHaveBeenCalledWith(request, action, content));
    rerender(<PlaygroundLocalElicitation requests={[]} respond={respond} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps requests from two owners in FIFO order and answers with the selected owner", async () => {
    const ownerA = { chatSessionId: "chat-a", turnId: "turn-a", compareId: "lane-a" };
    const ownerB = { chatSessionId: "chat-b", turnId: "turn-b", compareId: "lane-b" };
    const requestA = { ...request, requestId: "local:a", message: "Column A date", owner: ownerA };
    const requestB = { ...request, requestId: "local:b", message: "Column B date", owner: ownerB };
    const respond = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <PlaygroundLocalElicitation requests={[requestA, requestB]} respond={respond} />,
    );

    expect(screen.getByText("Column A date")).toBeInTheDocument();
    expect(screen.queryByText("Column B date")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(respond).toHaveBeenCalledWith(requestA, "accept", {}));

    rerender(<PlaygroundLocalElicitation requests={[requestB]} respond={respond} />);
    expect(screen.getByText("Column B date")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(respond).toHaveBeenLastCalledWith(requestB, "cancel", undefined));
    expect(TestEventSource.instances).toHaveLength(0);
  });

  it("shows the recovery message for an expired local response", async () => {
    const respond = vi.fn().mockRejectedValue(
      new WebApiError(404, null, "Unknown or expired requestId"),
    );
    render(<PlaygroundLocalElicitation requests={[request]} respond={respond} />);

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        "This form expired. Send your message again to open a new form.",
      ),
    );
    expect(TestEventSource.instances).toHaveLength(0);
  });

  it("does not send a second answer while the first is pending", async () => {
    let resolveResponse!: () => void;
    const respond = vi.fn().mockReturnValue(
      new Promise<void>((resolve) => {
        resolveResponse = resolve;
      }),
    );
    render(<PlaygroundLocalElicitation requests={[request]} respond={respond} />);
    const accept = screen.getByRole("button", { name: "Accept" });

    act(() => {
      fireEvent.click(accept);
      fireEvent.click(accept);
    });
    expect(respond).toHaveBeenCalledOnce();
    await act(async () => resolveResponse());
  });

  it("keeps task elicitation on its existing SSE stream", () => {
    render(<TaskElicitationHarness />);
    const source = TestEventSource.instances[0];
    expect(source.url).toContain("/api/mcp/elicitation/stream");
    act(() =>
      source.emit({
        ...request,
        type: "elicitation_request",
        requestId: "task:request-1",
        relatedTaskId: "task-1",
        message: "Task input",
      }),
    );
    expect(screen.getByText("Task input")).toBeInTheDocument();
  });
});
