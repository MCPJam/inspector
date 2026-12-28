import { Profiler } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EventDescriptorView } from "@/shared/events-api";
import { AddPlaygroundEvent } from "../AddPlaygroundEvent";
import type { usePlaygroundEvents } from "../PlaygroundEventsProvider";

type Runtime = NonNullable<ReturnType<typeof usePlaygroundEvents>>;

const flightStatus: EventDescriptorView = {
  name: "flight.status_changed",
  description: "A simulated flight was delayed, cancelled, or restored.",
  delivery: ["poll", "push", "webhook"],
  inputSchema: {
    type: "object",
    properties: {
      tripId: { type: "string" },
      flightId: { type: "string" },
      statuses: { type: "array", items: { type: "string" } },
    },
    required: ["tripId", "flightId"],
  },
};

function runtimeWith(host: Runtime["host"], event = flightStatus): Runtime {
  const partial: Partial<Runtime> = {
    projectId: "project",
    host,
    hosted: false,
    loading: false,
    refresh: vi.fn(async () => undefined),
    add: vi.fn(async () => undefined),
    addTest: vi.fn(),
    agentBlockedReason: null,
    servers: {
      Flights: {
        connectionStatus: "connected",
        config: { url: new URL("https://flights.example.com/mcp") },
      },
    } as Runtime["servers"],
    catalogs: [
      {
        serverName: "Flights",
        catalog: {
          events: [event],
          support: { handshakeObserved: true, declared: true, listChanged: false },
        },
      },
    ],
  };
  return partial as Runtime;
}

/** Opens the dialog, picks the event and returns the page text at each commit after the pick. */
function pickEvent(runtime: Runtime) {
  const frames: string[] = [];
  render(
    <Profiler
      id="add-playground-event"
      onRender={() => frames.push(document.body.textContent ?? "")}
    >
      <AddPlaygroundEvent runtime={runtime} onClose={vi.fn()} />
    </Profiler>,
  );
  const before = frames.length;
  fireEvent.click(screen.getByText("flight.status_changed"));
  return frames.slice(before);
}

describe("AddPlaygroundEvent", () => {
  it("shows search only for available events and keeps warnings visible", () => {
    const runtime = runtimeWith({
      id: "client",
      name: "ChatGPT",
      modes: ["webhook"],
      missing: false,
    });
    const warning = { serverName: "Other", error: "Reconnect this server." };
    const dialog = (catalogs: Runtime["catalogs"]) => (
      <AddPlaygroundEvent
        runtime={{ ...runtime, catalogs }}
        onClose={vi.fn()}
      />
    );
    const { rerender } = render(dialog([warning]));
    expect(screen.queryByLabelText("Search event types")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(warning.error);

    rerender(dialog([warning, ...runtime.catalogs]));
    const input = screen.getByLabelText("Search event types");
    fireEvent.change(input, { target: { value: "no matches" } });
    expect(screen.queryByText(flightStatus.name)).toBeNull();
    expect(input).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(warning.error);
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByText(flightStatus.name)).toBeVisible();
  });

  it("keeps incompatible events searchable and offers a test without a live subscription", () => {
    const event = { ...flightStatus, delivery: ["poll"] };
    const runtime = runtimeWith(
      { id: "client", name: "ChatGPT", modes: ["webhook"], missing: false },
      event,
    );
    render(<AddPlaygroundEvent runtime={runtime} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Search event types"), {
      target: { value: "flight" },
    });
    fireEvent.click(screen.getByText(event.name));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "ChatGPT receives events by webhook",
    );
    fireEvent.change(screen.getByLabelText("Instructions"), {
      target: { value: "Report delays" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect test event" }));
    expect(runtime.addTest).toHaveBeenCalledWith(
      runtime.catalogs[0],
      event,
      "Report delays",
    );
    expect(runtime.add).not.toHaveBeenCalled();
  });

  it("keeps the draft but blocks a changed server and offers tests without live setup", () => {
    const runtime = runtimeWith({id:"host", name:"Client", modes:["poll"], missing:false});
    runtime.hosted = true;
    const dialog = (serverId: string, liveDeliveryConfigured: boolean) => (
      <AddPlaygroundEvent
        runtime={{...runtime, catalogs: [{...runtime.catalogs[0], serverId, liveDeliveryConfigured}]}}
        onClose={vi.fn()}
      />
    );
    const {rerender} = render(dialog("saved", true));
    fireEvent.click(screen.getByText(flightStatus.name));
    fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Report delays" } });
    rerender(dialog("replacement", true));
    expect(screen.getByLabelText("Instructions")).toHaveValue("Report delays");
    expect(screen.getByRole("button", {name:"Connect event"})).toBeDisabled();
    rerender(dialog("saved", false));
    expect(screen.getByText(/Live events aren’t set up/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", {name:"Connect test event"}));
    expect(runtime.addTest).toHaveBeenCalledOnce();
    expect(runtime.add).not.toHaveBeenCalled();
  });

  it("shows the event's parameters and delivery mode from the first frame after picking it", () => {
    const frames = pickEvent(
      runtimeWith({ id: null, name: "MCPJam (built-in)", modes: ["poll", "push", "webhook"], missing: false }),
    );

    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(frame).not.toContain("No parameters required");
      expect(frame).not.toContain("Delivery · Unavailable");
      expect(frame).toContain("tripId");
      expect(frame).toContain("Delivery · push");
    }
  });

  it("says delivery is loading, not unavailable, while client settings load", () => {
    const frames = pickEvent(runtimeWith(undefined));

    expect(frames.at(-1)).toContain("Delivery · Loading…");
    expect(frames.at(-1)).toContain("tripId");
    for (const frame of frames) {
      expect(frame).not.toContain("Delivery · Unavailable");
    }
  });
});
