import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EventsConformanceResult } from "@mcpjam/sdk";
import { scoreWithEvents } from "../score-with-events";
import type { ServerWithName } from "@/hooks/use-app-state";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import { EventsConformanceSection } from "../EventsConformanceSection";

const { run, hosted } = vi.hoisted(() => ({ run: vi.fn(), hosted: vi.fn() }));
vi.mock("@/lib/apis/mode-client", () => ({ isHostedMode: hosted }));
vi.mock("@/lib/apis/mcp-conformance-api", () => ({
  runEventsConformanceApi: run,
}));
vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: async () => ({ tools: [] }),
}));
vi.mock("@/lib/apis/mcp-events-api", () => ({
  loadEventsCatalog: vi.fn(),
}));
const catalog = {
  localCallbackBase: "http://127.0.0.1:6274/api/mcp/events/hooks",
  events: [{ name: "order", delivery: ["webhook", "poll"] }],
  support: { declared: true, handshakeObserved: true, listChanged: false },
};
vi.mock("../PersistEventsConformanceRun", () => ({
  PersistEventsConformanceRun: () => null,
}));

const signature = "Run Deliveries are signed per Standard Webhooks";
const consent = /Allow plain HTTP/;
const key = (project: string, server: string) =>
  `mcpjam-events-callback:${JSON.stringify([project, server])}`;
const setup = (projectId = "project", name = "Shop") => (
  <EventsConformanceSection
    server={{ name } as ServerWithName}
    persist={{ projectId }}
    savedInput={{
      publicOrigin: "http://legacy.invalid",
      listenPort: 4321,
      checkInputs: {
        "events-delivery-signature": {
          enabled: true,
          eventName: "order",
          trigger: { kind: "tool", toolName: "create" },
        },
        "events-poll-delivery": {
          enabled: true,
          eventName: "order",
          trigger: { kind: "tool", toolName: "create" },
        },
      },
    }}
  />
);
function open(label = signature) {
  const view = render(setup());
  fireEvent.click(screen.getByText("Events"));
  fireEvent.click(screen.getByLabelText(label));
  return view;
}
async function submit() {
  const count = run.mock.calls.length;
  fireEvent.click(
    screen.getByRole("button", { name: "Run Events conformance" }),
  );
  await waitFor(() => expect(run).toHaveBeenCalledTimes(count + 1));
  return run.mock.calls[count][1];
}
beforeEach(() => {
  localStorage.clear();
  vi.mocked(loadEventsCatalog).mockResolvedValue(catalog);
  hosted.mockReturnValue(false);
  run.mockReset().mockResolvedValue({
    result: {
      outcome: "incomplete",
      profile: "draft",
      summary: { passed: 0, failed: 0, warned: 0, skipped: 1 },
      checks: [
        {
          id: "events-delivery-signature",
          title: "Signature",
          status: "skipped",
          skipReason: "could-not-run",
          details: { missingInput: "eventsWebhookReceiver" },
        },
      ],
    },
  });
});

describe("Events run evidence", () => {
  const result: EventsConformanceResult = {
    profile: "draft@28ec35e",
    target: "Shop",
    outcome: "incomplete",
    passed: false,
    overrides: [],
    durationMs: 0,
    summary: { passed: 0, failed: 0, warned: 0, skipped: 1 },
    checks: [{
      id: "events-poll-delivery",
      title: "Delivery",
      status: "skipped",
      strength: "MUST",
      skipReason: "could-not-run",
      message: "Choose an event.",
      details: { missingInput: "eventsEvent" },
      durationMs: 0,
    }],
  };

  it("keeps a mixed run intact and refreshes discovery when its pin changes", async () => {
    const server = { name: "Shop" } as ServerWithName;
    const props = { server, initialResult: result };
    const view = render(<EventsConformanceSection {...props} protocolVersion="2025-11-25" />);
    await screen.findByTestId("conformance-events-results");
    expect(loadEventsCatalog).toHaveBeenCalledWith("Shop", undefined, "2025-11-25");
    expect(screen.queryByRole("button", { name: "Run Events conformance" })).toBeNull();
    view.rerender(<EventsConformanceSection {...props} protocolVersion="2026-07-28" />);
    await waitFor(() => expect(loadEventsCatalog).toHaveBeenLastCalledWith("Shop", undefined, "2026-07-28"));
  });

  it("excludes optional setup only when other checks establish a verdict", () => {
    const other = scoreWithEvents(undefined, {
      ...result,
      outcome: "passed",
      passed: true,
      checks: [{ ...result.checks[0]!, status: "passed", skipReason: undefined, details: undefined }],
    });
    expect(scoreWithEvents(undefined, result).outcome).toBe("incomplete");
    expect(scoreWithEvents(other, result)).toMatchObject({
      outcome: "passed", applicable: 1, score: 100, couldNotRun: 1,
    });
    expect(scoreWithEvents(other, {
      ...result, checks: [{ ...result.checks[0]!, details: undefined }],
    }).outcome).toBe("incomplete");
  });
});

describe("Events receiver setup", () => {
  it("requires a manual choice even with one available event and ignores old shared triggers", async () => {
    render(
      <EventsConformanceSection
        server={{ name: "Shop" } as ServerWithName}
        savedInput={{
          modes: {
            webhook: {
              enabled: true,
              eventName: "order",
              trigger: { kind: "tool", toolName: "legacy" },
            },
          },
        }}
      />,
    );
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText(signature));
    fireEvent.click(
      screen.getByText("Deliveries are signed per Standard Webhooks"),
    );
    const picker = await screen.findByRole("combobox", { name: "Event" });
    expect(picker).toHaveTextContent("Choose an event");
    expect(screen.getByText("Needs input")).toBeVisible();
    expect(screen.queryByLabelText(consent)).toBeNull();
    expect(screen.queryByText("Trigger")).toBeNull();
    expect((await submit()).checkInputs).toEqual({});
  });

  it("searches compatible events and saves the selection on this check", async () => {
    vi.mocked(loadEventsCatalog).mockResolvedValueOnce({
      ...catalog,
      events: [
        ...catalog.events,
        { name: "paid", delivery: ["webhook"] },
        { name: "poll-only", delivery: ["poll"] },
      ],
    });
    render(
      <EventsConformanceSection server={{ name: "Shop" } as ServerWithName} />,
    );
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(
      screen.getByText("Deliveries are signed per Standard Webhooks"),
    );
    fireEvent.click(await screen.findByText("Choose an event"));
    expect(screen.queryByText("poll-only")).toBeNull();
    expect(screen.getByText("order")).toBeVisible();
    fireEvent.change(screen.getByPlaceholderText("Search events..."), {
      target: { value: "paid" },
    });
    await waitFor(() => expect(screen.queryByText("order")).toBeNull());
    fireEvent.click(screen.getByText("paid"));
    expect(screen.getByRole("combobox", { name: "Event" })).toHaveTextContent(
      "paid",
    );
    expect(screen.getByLabelText(signature)).toBeChecked();
  });

  it("keeps an empty catalog out of free-text mode", async () => {
    vi.mocked(loadEventsCatalog).mockResolvedValueOnce({
      ...catalog,
      events: [],
    });
    render(
      <EventsConformanceSection server={{ name: "Shop" } as ServerWithName} />,
    );
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(
      screen.getByText("Deliveries are signed per Standard Webhooks"),
    );
    expect(await screen.findByText("No compatible events")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Event" })).toBeDisabled();
    expect(screen.queryByRole("textbox", { name: "Event" })).toBeNull();
  });

  it("retries discovery after reopening the suite", async () => {
    vi.mocked(loadEventsCatalog).mockRejectedValueOnce(new Error("Offline"));
    render(
      <EventsConformanceSection server={{ name: "Shop" } as ServerWithName} />,
    );
    fireEvent.click(screen.getByText("Events"));
    const title = "Deliveries are signed per Standard Webhooks";
    fireEvent.click(screen.getByText(title));
    expect(await screen.findByText("Couldn't load events. Reload to try again.")).toBeVisible();
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByText("Events"));
    if (!screen.queryByRole("combobox", { name: "Event" })) {
      fireEvent.click(screen.getByText(title));
    }
    expect(await screen.findByText("Choose an event")).toBeVisible();
  });

  it("restores a legacy local POST without a saved URL as a wait", async () => {
    const id = "events-poll-delivery";
    render(
      <EventsConformanceSection
        server={{ name: "Shop" } as ServerWithName}
        savedInput={{
          checkInputs: {
            [id]: {
              enabled: true,
              eventName: "order",
              trigger: { kind: "url" },
            },
          },
        }}
      />,
    );
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText("Run A fresh event arrives via events/poll"));
    expect((await submit()).checkInputs[id].trigger).toEqual({ kind: "wait" });
  });

  it("previews identical check actions separately and removes deselected actions", async () => {
    hosted.mockReturnValue(true);
    const target = {
      enabled: true,
      eventName: "order",
      trigger: { kind: "tool" as const, toolName: "create" },
    };
    render(
      <EventsConformanceSection
        server={{ name: "Shop" } as ServerWithName}
        savedInput={{
          checkInputs: {
            "events-delivery-signature": target,
            "events-delivery-content-type": target,
          },
        }}
      />,
    );
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText(signature));
    const content = screen.getByLabelText(
      "Run Deliveries are application/json",
    );
    fireEvent.click(content);
    const preview = screen.getByTestId("conformance-events-trigger-preview");
    expect(preview).toHaveTextContent("2 trigger actions");
    fireEvent.click(content);
    expect(preview).toHaveTextContent("1 trigger action");
    expect(Object.keys((await submit()).checkInputs)).toEqual([
      "events-delivery-signature",
    ]);
  });

  it("uses only the saved HTTPS receiver for this project and server", async () => {
    localStorage.setItem(
      key("project", "Shop"),
      "https://tunnel.example/prefix",
    );
    const view = open();
    expect(await screen.findByText(/Using Playground/)).toBeVisible();
    expect(screen.queryByLabelText(consent)).toBeNull();
    expect(screen.queryByPlaceholderText("Port")).toBeNull();
    const options = await submit();
    expect(options.publicOrigin).toBe("https://tunnel.example/prefix");
    expect(options).not.toHaveProperty("listenPort");
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    view.rerender(setup("other"));
    expect(await screen.findByLabelText(consent)).not.toBeChecked();
    view.rerender(setup("project", "Other"));
    expect(screen.getByLabelText(consent)).not.toBeChecked();
  });

  it("requires fresh HTTP consent and links blocked checks to callback setup", async () => {
    localStorage.setItem(key("project", "Shop"), "http://local.example/prefix");
    open();
    const allow = await screen.findByLabelText(consent);
    expect(allow).not.toBeChecked();
    expect(
      screen.getByTestId("conformance-events-trigger-preview"),
    ).toHaveTextContent("0 trigger requests");
    fireEvent.click(allow);
    expect(
      screen.getByTestId("conformance-events-trigger-preview"),
    ).toHaveTextContent("1 trigger action");
    expect(await submit()).toMatchObject({
      insecureLocalReceiver: true,
      publicOrigin: "http://local.example/prefix",
    });
    expect(screen.getByLabelText(consent)).not.toBeChecked();
    expect(screen.getByText("Needs setup")).toBeVisible();
    fireEvent.click(
      screen.getByRole("link", { name: /Set up an HTTPS receiver/ }),
    );
    const field = screen.getByLabelText("Callback URL");
    fireEvent.change(field, {
      target: { value: "https://tunnel.example/events" },
    });
    expect(screen.getByText(/→ http:\/\/127.0.0.1:6274/)).toBeVisible();
    const options = await submit();
    expect(options.publicOrigin).toBe("https://tunnel.example/events");
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    expect(localStorage.getItem(key("project", "Shop"))).toBe(
      "https://tunnel.example/events",
    );
  });

  it("keeps polling active when no HTTP consent is given", async () => {
    open();
    fireEvent.click(
      screen.getByLabelText("Run A fresh event arrives via events/poll"),
    );
    expect(
      screen.getByTestId("conformance-events-trigger-preview"),
    ).toHaveTextContent("1 trigger action");
    const options = await submit();
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    expect(options).not.toHaveProperty("publicOrigin");
    expect(options.checkInputs["events-delivery-signature"]).not.toHaveProperty(
      "trigger",
    );
    expect(options.checkInputs["events-poll-delivery"].trigger).toMatchObject({
      kind: "tool",
      toolName: "create",
    });
  });

  it("checks HTTPS rejection without a receiver", async () => {
    open("Run Non-https callback URLs are rejected");
    expect(screen.queryByLabelText(consent)).toBeNull();
    const options = await submit();
    expect(options).not.toHaveProperty("publicOrigin");
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    expect(options.checkIds).toEqual([
      "events-subscribe-rejects-http-callback",
    ]);
  });

  it("keeps one launch ID after losing the receipt and forwards the browser suites", async () => {
    hosted.mockReturnValue(true);
    run.mockRejectedValueOnce(new Error("Lost response"));
    open();
    const first = await submit();
    expect(await screen.findByText("Lost response")).toBeVisible();
    const retry = await submit();
    expect(first.launchId).toBeTruthy();
    expect(retry.launchId).toBe(first.launchId);
    expect(retry.otherSuites).toEqual([]);
  });

  it("leaves hosted runs on the Worker even when a local URL exists", async () => {
    hosted.mockReturnValue(true);
    localStorage.setItem(
      key("project", "Shop"),
      "https://tunnel.example/prefix",
    );
    open();
    expect(screen.getByText("Automatic isolated HTTPS inbox")).toBeVisible();
    const options = await submit();
    expect(options).not.toHaveProperty("publicOrigin");
    expect(options).not.toHaveProperty("insecureLocalReceiver");
  });
});
