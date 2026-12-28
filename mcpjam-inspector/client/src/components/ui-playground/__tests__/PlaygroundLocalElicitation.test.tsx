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

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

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

  it("submits a July date-time with an RFC 3339 timezone", async () => {
    const form = {
      ...request,
      origin: "mrtr" as const,
      schema: {
        type: "object",
        properties: { moment: { type: "string", format: "date-time" } },
        required: ["moment"],
      },
    };
    const respond = vi.fn().mockResolvedValue(undefined);
    render(<PlaygroundLocalElicitation requests={[form]} respond={respond} />);

    const localTime = "2027-01-15T09:30";
    fireEvent.change(screen.getByLabelText("moment"), {
      target: { value: localTime },
    });
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(form, "accept", {
        moment: new Date(localTime).toISOString().replace(".000Z", "Z"),
      }),
    );
  });

  it.each([
    ["2027-01-15T09:30:00.123456789Z", "\\.123456789Z$"],
    ["2027-01-15T09:30:00+05:30", "\\+05:30$"],
  ])("preserves the unchanged July date-time default %s", async (value, pattern) => {
    const form = {
      ...request,
      origin: "mrtr" as const,
      schema: {
        type: "object",
        properties: {
          moment: { type: "string", format: "date-time", default: value, pattern },
        },
        required: ["moment"],
      },
    };
    const respond = vi.fn().mockResolvedValue(undefined);
    render(<PlaygroundLocalElicitation requests={[form]} respond={respond} />);

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(form, "accept", { moment: value }),
    );
  });

  it("converts an edited July date-time default to RFC 3339", async () => {
    const form = {
      ...request,
      origin: "mrtr" as const,
      schema: {
        type: "object",
        properties: {
          moment: {
            type: "string",
            format: "date-time",
            default: "2027-01-15T09:30:00.123456789+05:30",
          },
        },
        required: ["moment"],
      },
    };
    const respond = vi.fn().mockResolvedValue(undefined);
    render(<PlaygroundLocalElicitation requests={[form]} respond={respond} />);

    const localTime = "2027-01-15T10:45";
    fireEvent.change(screen.getByLabelText("moment"), { target: { value: localTime } });
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(form, "accept", {
        moment: new Date(localTime).toISOString().replace(".000Z", "Z"),
      }),
    );
  });

  it("validates July string bounds by Unicode code points", async () => {
    const form = {
      ...request,
      origin: "mrtr" as const,
      schema: {
        type: "object",
        properties: {
          symbol: { type: "string", maxLength: 1 },
          note: { type: "string", minLength: 2 },
        },
        required: ["symbol", "note"],
      },
    };
    const respond = vi.fn().mockResolvedValue(undefined);
    render(<PlaygroundLocalElicitation requests={[form]} respond={respond} />);

    fireEvent.change(screen.getByLabelText("symbol"), { target: { value: "😀" } });
    fireEvent.change(screen.getByLabelText("note"), { target: { value: "😀" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(screen.getByText("note must be at least 2 characters")).toBeInTheDocument();
    expect(screen.queryByText("symbol must be at most 1 character")).not.toBeInTheDocument();
    expect(respond).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("note"), { target: { value: "😀a" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(form, "accept", {
        symbol: "😀",
        note: "😀a",
      }),
    );
  });

  it("preserves a skipped local time and blocks submission until corrected", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const form = {
      ...request,
      origin: "mrtr" as const,
      schema: {
        type: "object",
        properties: { moment: { type: "string", format: "date-time" } },
        required: ["moment"],
      },
    };
    const respond = vi.fn().mockResolvedValue(undefined);
    render(<PlaygroundLocalElicitation requests={[form]} respond={respond} />);

    const input = screen.getByLabelText("moment");
    fireEvent.change(input, { target: { value: "2027-03-14T02:30" } });
    expect(input).toHaveValue("2027-03-14T02:30");
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(screen.getByText("moment must be a valid date and time")).toBeInTheDocument();
    expect(respond).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "2027-03-14T03:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(form, "accept", {
        moment: "2027-03-14T07:30:00Z",
      }),
    );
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
