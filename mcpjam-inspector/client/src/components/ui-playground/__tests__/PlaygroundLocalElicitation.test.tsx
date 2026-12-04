import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaygroundLocalElicitation } from "../PlaygroundLocalElicitation";

const mockRespond = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apis/mcp-tasks-api", () => ({
  respondToTaskElicitation: mockRespond,
}));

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
};

describe("Playground local elicitation stream", () => {
  beforeEach(() => {
    TestEventSource.instances = [];
    mockRespond.mockReset().mockResolvedValue({ ok: true });
    vi.stubGlobal("EventSource", TestEventSource);
  });

  afterEach(() => vi.unstubAllGlobals());

  function renderRequest() {
    render(<PlaygroundLocalElicitation enabled />);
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
    expect(mockRespond).toHaveBeenCalledWith(request.requestId, action, content);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("ignores hosted mode, task requests, and non-managed request ids", () => {
    const { unmount } = render(<PlaygroundLocalElicitation enabled={false} />);
    expect(TestEventSource.instances).toHaveLength(0);
    unmount();

    render(<PlaygroundLocalElicitation enabled />);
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

      act(() => source.emit({ type, requestId: request.requestId }));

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
});
