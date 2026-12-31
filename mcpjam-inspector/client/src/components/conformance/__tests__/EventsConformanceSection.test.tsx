import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EventsConformanceResult } from "@mcpjam/sdk";
import { scoreWithEvents } from "../score-with-events";
import type { ServerWithName } from "@/hooks/use-app-state";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import type { EventsConformanceInput } from "@/shared/conformance-events-input";
import { EventsConformanceSection } from "../EventsConformanceSection";

const { run, hosted, flags } = vi.hoisted(() => ({
  run: vi.fn(),
  hosted: vi.fn(),
  flags: new Set<string>(),
}));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) => flags.has(key),
}));
vi.mock("@/lib/apis/mode-client", () => ({ isHostedMode: hosted }));
vi.mock("@mcpjam/sdk/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/sdk/browser")>()),
  EVENTS_RULE_CHECK_CATALOG: (await import("@/test/mocks/events-rule-checks"))
    .eventsRuleCatalog,
}));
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

const webhook = "Run Waits for a webhook";
const poll = "Run Polls for an event";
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
        "events-4": {
          enabled: true,
          eventName: "order",
          trigger: { kind: "tool", toolName: "create" },
        },
        "events-3": {
          enabled: true,
          eventName: "order",
          trigger: { kind: "tool", toolName: "create" },
        },
      },
    }}
  />
);
function open(label = webhook) {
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
  flags.clear();
  vi.mocked(loadEventsCatalog).mockResolvedValue(catalog);
  hosted.mockReturnValue(false);
  run.mockReset().mockResolvedValue({
    result: {
      outcome: "incomplete",
      profile: "draft",
      summary: { passed: 0, failed: 0, warned: 0, skipped: 1 },
      checks: [
        {
          id: "events-4",
          title: "Waits for a webhook",
          status: "skipped",
          skipReason: "could-not-run",
          message: "no event arrived",
        },
      ],
    },
  });
});

describe("Push-only and SHOULD Events checks", () => {
  const pushOnly = "Run Reads a stream";
  const should = "Run Reads a SHOULD rule";
  const everyMode = "Run Reads every mode";

  it("lists them only with conformance-events-push-and-shoulds", async () => {
    const off = render(setup());
    fireEvent.click(screen.getByText("Events"));
    expect(screen.queryByLabelText(pushOnly)).toBeNull();
    expect(screen.queryByLabelText(should)).toBeNull();
    // A check that can also poll or read a webhook is never held back.
    expect(screen.getByLabelText(everyMode)).toBeInTheDocument();
    off.unmount();

    flags.add("conformance-events-push-and-shoulds");
    render(setup());
    fireEvent.click(screen.getByText("Events"));
    expect(screen.getByLabelText(pushOnly)).toBeInTheDocument();
    expect(screen.getByLabelText(should)).toBeInTheDocument();
    expect(screen.getByLabelText(everyMode)).toBeInTheDocument();
  });

  it("keeps only the push-only ones local on hosted, even with the flag", () => {
    hosted.mockReturnValue(true);
    flags.add("conformance-events-push-and-shoulds");
    render(setup());
    fireEvent.click(screen.getByText("Events"));
    expect(screen.getByLabelText(pushOnly)).toBeDisabled();
    expect(screen.getAllByText("Local only")).toHaveLength(1);
    expect(screen.getByLabelText(should)).toBeEnabled();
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
      id: "events-3",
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

  it("names a result by its title and leaves the check id out", async () => {
    render(<EventsConformanceSection server={{ name: "Shop" } as ServerWithName} initialResult={result} />);
    const results = await screen.findByTestId("conformance-events-results");
    expect(results).toHaveTextContent("Delivery");
    expect(results).not.toHaveTextContent("events-3");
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

  it.each([
    ["login", "This server needs a login. Log in, then run again."],
    ["eventsWebhookReceiver", "Set up an HTTPS receiver to test delivery."],
  ])("counts a check that lacks %s as skipped, not as warned", (missingInput, fix) => {
    const { container } = render(
      <EventsConformanceSection
        server={{ name: "Shop" } as ServerWithName}
        initialResult={{ ...result, checks: [{ ...result.checks[0]!, details: { missingInput } }] }}
      />,
    );
    expect(screen.getByText("0 passed, 0 failed, 0 warned, 1 skipped")).toBeVisible();
    expect(screen.getByText("Needs setup")).toBeVisible();
    expect(screen.getByText(fix)).toBeVisible();
    expect(container.querySelector(".text-warning")).toBeNull();
  });
});

describe("Events receiver setup", () => {
  it("leaves the event to the check until one is chosen and ignores old shared triggers", async () => {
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
    fireEvent.click(screen.getByLabelText(webhook));
    fireEvent.click(
      screen.getByText("Waits for a webhook"),
    );
    const picker = await screen.findByRole("combobox", { name: "Event" });
    expect(picker).toHaveTextContent("Automatic");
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
      screen.getByText("Waits for a webhook"),
    );
    fireEvent.click(await screen.findByText("Automatic"));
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
    expect(screen.getByLabelText(webhook)).toBeChecked();
  });

  it("asks for the event a caller may not use, and never picks one itself", async () => {
    render(
      <EventsConformanceSection server={{ name: "Shop" } as ServerWithName} />,
    );
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText("Run Asks for what is off limits"));
    fireEvent.click(screen.getByText("Asks for what is off limits"));
    const picker = await screen.findByRole("combobox", {
      name: "Off-limits event",
    });
    expect(picker).toHaveTextContent("None");
    expect(
      screen.getByText(/The check is skipped until you do/),
    ).toBeVisible();
    expect((await submit()).checkInputs).toEqual({});
    fireEvent.click(await screen.findByText("None"));
    fireEvent.click(screen.getByText("order"));
    expect(screen.getByText("Off-limits arguments")).toBeVisible();
    expect((await submit()).checkInputs).toEqual({
      "events-6": { eventName: "order" },
    });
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
      screen.getByText("Waits for a webhook"),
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
    const title = "Waits for a webhook";
    fireEvent.click(screen.getByText(title));
    expect(await screen.findByText("Couldn't load events. Reload to try again.")).toBeVisible();
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByText("Events"));
    if (!screen.queryByRole("combobox", { name: "Event" })) {
      fireEvent.click(screen.getByText(title));
    }
    expect(await screen.findByText("Automatic")).toBeVisible();
  });

  it("restores a legacy local POST without a saved URL as a wait", async () => {
    const id = "events-3";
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
    fireEvent.click(screen.getByLabelText(poll));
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
            "events-4": target,
            "events-3": target,
          },
        }}
      />,
    );
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText(webhook));
    const content = screen.getByLabelText(poll);
    fireEvent.click(content);
    const preview = screen.getByTestId("conformance-events-trigger-preview");
    expect(preview).toHaveTextContent("2 will fire their trigger");
    const list = screen.getByTestId("conformance-events-action-list");
    expect(list).toHaveTextContent("Polls for an event: order");
    expect(list).toHaveTextContent("Waits for a webhook: order");
    expect(list).not.toHaveTextContent(/events-\d/);
    fireEvent.click(content);
    expect(preview).toHaveTextContent("1 will fire its trigger");
    expect(Object.keys((await submit()).checkInputs)).toEqual([
      "events-4",
    ]);
  });

  it("starts from the HTTPS URL saved for this project and server", async () => {
    localStorage.setItem(
      key("project", "Shop"),
      "https://tunnel.example/prefix",
    );
    const view = open();
    expect(await screen.findByLabelText("Webhook URL")).toHaveValue(
      "https://tunnel.example/prefix",
    );
    expect(screen.queryByPlaceholderText("Port")).toBeNull();
    const options = await submit();
    expect(options.publicOrigin).toBe("https://tunnel.example/prefix");
    expect(options).not.toHaveProperty("listenPort");
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    view.rerender(setup("other"));
    expect(
      await screen.findByRole("radio", { name: "This machine" }),
    ).toBeChecked();
    view.rerender(setup("project", "Other"));
    expect(screen.getByRole("radio", { name: "This machine" })).toBeChecked();
  });

  it("uses this machine over plain HTTP by default", async () => {
    open();
    expect(screen.getByRole("radio", { name: "This machine" })).toBeChecked();
    const options = await submit();
    expect(options).toMatchObject({ insecureLocalReceiver: true });
    expect(options).not.toHaveProperty("publicOrigin");
  });

  it("runs at an MCPJam URL in this project, and still offers the other choices", async () => {
    open();
    fireEvent.click(await screen.findByRole("radio", { name: "MCPJam URL" }));
    const options = await submit();
    expect(options.hostedReceiver).toEqual({ projectId: "project" });
    expect(options).not.toHaveProperty("publicOrigin");
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    expect(localStorage.getItem(key("project", "Shop"))).toBe("hosted");
    expect(screen.getByRole("radio", { name: "MCPJam URL" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "This machine" })).toBeEnabled();
  });

  it("keeps the URL on screen after a run, so the next run can use another one", async () => {
    const urls = ["https://one.example/hooks", "https://two.example/hooks"];
    const view = open();
    fireEvent.click(await screen.findByRole("radio", { name: "Custom URL" }));
    for (const url of urls) {
      fireEvent.change(screen.getByLabelText("Webhook URL"), {
        target: { value: url },
      });
      expect((await submit()).publicOrigin).toBe(url);
      expect(screen.getByLabelText("Webhook URL")).toHaveValue(url);
      expect(localStorage.getItem(key("project", "Shop"))).toBe(url);
    }
    view.unmount();
    open();
    expect(await screen.findByLabelText("Webhook URL")).toHaveValue(urls[1]);
  });

  it("runs on a saved HTTP URL and warns about a check that could not run", async () => {
    localStorage.setItem(key("project", "Shop"), "http://local.example/prefix");
    open();
    expect(
      await screen.findByRole("radio", { name: "Custom URL" }),
    ).toBeChecked();
    expect(
      screen.getByTestId("conformance-events-trigger-preview"),
    ).toHaveTextContent("1 will fire its trigger");
    expect(await submit()).toMatchObject({
      insecureLocalReceiver: true,
      publicOrigin: "http://local.example/prefix",
    });
    expect(
      screen.getByText("0 passed, 0 failed, 1 warned, 0 skipped"),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "Custom URL" }));
    const field = screen.getByLabelText("Webhook URL");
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

  it("keeps polling active while the webhook URL is missing", async () => {
    open();
    fireEvent.click(screen.getByRole("radio", { name: "Custom URL" }));
    expect(screen.getByText(/Checks that need a receiver/)).toBeVisible();
    fireEvent.click(
      screen.getByLabelText(poll),
    );
    expect(
      screen.getByTestId("conformance-events-trigger-preview"),
    ).toHaveTextContent("1 will fire its trigger");
    const options = await submit();
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    expect(options).not.toHaveProperty("publicOrigin");
    expect(options.checkInputs["events-4"]).not.toHaveProperty(
      "trigger",
    );
    expect(options.checkInputs["events-3"].trigger).toMatchObject({
      kind: "tool",
      toolName: "create",
    });
  });

  it("sends and saves the replay limit, and stops a run on a bad one", async () => {
    const onSaveInput = vi.fn();
    const at = (checkInputs?: EventsConformanceInput["checkInputs"]) => (
      <EventsConformanceSection
        key={String(checkInputs)}
        server={{ name: "Shop" } as ServerWithName}
        savedInput={{ checkInputs }}
        onSaveInput={onSaveInput}
      />
    );
    const view = render(at());
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByText("Waits for a webhook"));
    expect(screen.queryByLabelText("Replay limit")).toBeNull();
    fireEvent.click(screen.getByText("Polls for an event"));
    const type = (value: string) =>
      fireEvent.change(screen.getByLabelText("Replay limit"), {
        target: { value },
      });

    type("1001");
    fireEvent.click(
      screen.getByRole("button", { name: "Run Events conformance" }),
    );
    expect(
      await screen.findByText(/whole number from 1 to 1000/),
    ).toBeVisible();
    expect(run).not.toHaveBeenCalled();

    // The limit goes along even when the check picks its own event.
    type("100");
    expect((await submit()).checkInputs).toEqual({
      "events-3": { eventName: "", replayLimit: 100 },
    });
    const { checkInputs } = onSaveInput.mock.calls[0]![0];
    expect(checkInputs["events-3"].replayLimit).toBe(100);

    view.rerender(at(checkInputs));
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByText("Polls for an event"));
    expect(screen.getByLabelText("Replay limit")).toHaveValue(100);
  });

  it("checks HTTPS rejection without a receiver", async () => {
    open("Run Sends a bad subscription");
    expect(screen.queryByRole("radio", { name: "This machine" })).toBeNull();
    const options = await submit();
    expect(options).not.toHaveProperty("publicOrigin");
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    expect(options.checkIds).toEqual([
      "events-5",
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
