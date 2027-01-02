import { deferred } from "@mcpjam/testing/unit";
import { createRef, type ComponentProps } from "react";
import { itWithClock } from "@/test/clock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ServerWithName } from "@/hooks/use-app-state";
import type { BrowserSuite } from "@/lib/apis/mcp-conformance-api";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import type {
  EventsConformanceInput,
  EventsConformanceModeInput,
} from "@/shared/conformance-events-input";
import {
  EventsConformanceSection,
  type EventsFormHandle,
  type EventsFormResult,
} from "../EventsConformanceSection";
import { savedEventsRequest } from "../events-request";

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

const webhook = "Run Waits for a webhook";
const poll = "Run Polls for an event";
const key = (project: string, server: string) =>
  `mcpjam-events-callback:${JSON.stringify([project, server])}`;
const formRef = createRef<EventsFormHandle>();
/** The form, as the setup page holds it. */
const Form = (
  props: Omit<
    ComponentProps<typeof EventsConformanceSection>,
    "server" | "formRef"
  > & { name?: string; url?: string },
) => {
  const { name = "Shop", url, ...rest } = props;
  // A saved server holds its address as a `URL` (see `project-serialization`).
  const config = url ? { config: { url: new URL(url) } } : {};
  return (
    <EventsConformanceSection
      {...rest}
      server={{ name, ...config } as ServerWithName}
      formRef={formRef}
    />
  );
};
const setup = (projectId = "project", name = "Shop") => (
  <Form
    name={name}
    persist={{ projectId }}
    savedInput={{
      publicOrigin: "http://legacy.invalid",
      listenPort: 4321,
      checkInputs: {
        "events-4": {
          enabled: false,
          eventName: "order",
          trigger: { kind: "tool", toolName: "create" },
        },
        "events-3": {
          enabled: false,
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
/** What Run takes from the form. */
async function collect(otherSuites: BrowserSuite[] = []) {
  let collected: EventsFormResult | undefined;
  await act(async () => {
    collected = await formRef.current!.collect(otherSuites);
  });
  return collected;
}
/** The Events run it asks for: started here on hosted, returned otherwise. */
async function submit(otherSuites?: BrowserSuite[]) {
  const collected = await collect(otherSuites);
  if (hosted()) return run.mock.lastCall![1];
  expect(run).not.toHaveBeenCalled();
  const events = collected?.events;
  if (!events || !("checkIds" in events)) throw new Error("No Events run");
  return events;
}
beforeEach(() => {
  localStorage.clear();
  flags.clear();
  vi.mocked(loadEventsCatalog).mockReset().mockResolvedValue(catalog);
  hosted.mockReturnValue(false);
  run
    .mockReset()
    .mockResolvedValue({ success: true, runId: "run_1", reused: false });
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

  it.each([
    ["Polling, Webhook", "on hosted, which never tests push", true],
    ["Polling, Push, Webhook", "in the local app", false],
  ])("says %s %s", async (label, _, isHosted) => {
    hosted.mockReturnValue(isHosted);
    vi.mocked(loadEventsCatalog).mockResolvedValue({
      ...catalog,
      events: [
        { name: "polled", delivery: ["poll"] },
        { name: "streamed", delivery: ["push"] },
      ],
    });
    render(setup());
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByText("Reads every mode"));
    // On the check's row, and as the title of its form.
    expect(await screen.findAllByText(label)).toHaveLength(2);
    fireEvent.click(await screen.findByText("Automatic"));
    expect(screen.getByText("polled")).toBeVisible();
    expect(Boolean(screen.queryByText("streamed"))).toBe(!isHosted);
  });
});

describe("What Run takes from the Events form", () => {
  const picked = (...ids: string[]): EventsConformanceInput => ({
    checkInputs: Object.fromEntries(
      ids.map((id) => [id, { enabled: true, replayLimit: 100 }]),
    ),
  });

  it("defaults to checks 1 and 2 on Push and remembers clearing both", async () => {
    flags.add("conformance-events-push-and-shoulds");
    vi.mocked(loadEventsCatalog).mockResolvedValue({
      ...catalog,
      events: [{ name: "order", delivery: ["push"] }],
    });
    const onSelectionChange = vi.fn();
    const view = render(<Form onSelectionChange={onSelectionChange} />);
    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith(true));
    expect((await collect())?.events).toMatchObject({
      checkIds: ["events-1", "events-2"],
    });
    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText("Run Reads a stream"));
    expect((await collect())?.events).toMatchObject({ checkIds: ["events-2"] });
    fireEvent.click(screen.getByLabelText("Run Reads every mode"));
    const cleared = await collect();
    expect(cleared?.input?.checkInputs).toEqual({});
    view.unmount();
    vi.mocked(loadEventsCatalog).mockClear();
    render(<Form savedInput={cleared?.input} />);
    expect(loadEventsCatalog).not.toHaveBeenCalled();
    expect((await collect())?.events).toBeUndefined();
  });

  it.each([true, false])(
    "discovers support before applying a saved ChatGPT profile (beta=%s)",
    async (beta) => {
      flags.add("conformance-events-push-and-shoulds");
      const pending = deferred<Awaited<ReturnType<typeof loadEventsCatalog>>>();
      vi.mocked(loadEventsCatalog).mockReturnValueOnce(pending.promise);
      render(<Form savedInput={{ profile: "chatgpt" }} />);
      expect(loadEventsCatalog).toHaveBeenCalledOnce();
      expect(await collect()).toBeUndefined();
      await act(async () => pending.resolve({
        ...catalog,
        support: { ...catalog.support, beta },
        events: [{ name: "order", delivery: ["push", "webhook"] }],
      }));
      const result = await collect();
      if (beta) {
        expect(result?.events).toMatchObject({
          profile: "beta",
          checkIds: ["events-1", "events-2"],
        });
      } else {
        expect(result?.events).toBeUndefined();
      }
    },
  );

  it("keeps only the saved check on a Push server", async () => {
    flags.add("conformance-events-push-and-shoulds");
    vi.mocked(loadEventsCatalog).mockResolvedValue({
      ...catalog,
      events: [{ name: "order", delivery: ["push"] }],
    });
    render(<Form savedInput={picked("events-1")} />);
    await waitFor(() => expect(loadEventsCatalog).toHaveBeenCalledOnce());
    expect((await collect())?.events).toMatchObject({ checkIds: ["events-1"] });
  });

  it("does not default to stream checks without Push", async () => {
    flags.add("conformance-events-push-and-shoulds");
    const pending = deferred<Awaited<ReturnType<typeof loadEventsCatalog>>>();
    vi.mocked(loadEventsCatalog).mockReturnValueOnce(pending.promise);
    render(<Form />);
    expect(loadEventsCatalog).toHaveBeenCalledOnce();
    await act(async () => pending.resolve(catalog));
    expect(await collect()).toEqual({ input: undefined });
  });

  it("keeps the beta profile but skips Push defaults when page two fails", async () => {
    flags.add("conformance-events-push-and-shoulds");
    vi.mocked(loadEventsCatalog)
      .mockResolvedValueOnce({
        ...catalog,
        events: [{ name: "order", delivery: ["push"] }],
        support: { ...catalog.support, beta: true },
        nextCursor: "next",
      })
      .mockRejectedValueOnce(new Error("Page two unavailable"));
    const onSelectionChange = vi.fn();
    render(<Form onSelectionChange={onSelectionChange} />);
    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith(false));
    expect(loadEventsCatalog).toHaveBeenCalledTimes(2);
    expect(await collect()).toEqual({ input: undefined });

    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText("Run Reads a stream"));
    expect(await collect()).toMatchObject({
      input: { profile: "beta" },
      events: { profile: "beta", checkIds: ["events-1"] },
    });
  });

  it("starts with the saved picks ticked, and saves them back", async () => {
    const onSelectionChange = vi.fn();
    render(
      <Form
        savedInput={picked("events-3")}
        onSelectionChange={onSelectionChange}
      />,
    );
    // The list stays closed, so what the server offers is read at once.
    await waitFor(() => expect(loadEventsCatalog).toHaveBeenCalledOnce());
    expect(onSelectionChange).toHaveBeenLastCalledWith(true);
    const collected = await collect();
    expect(collected?.events).toMatchObject({ checkIds: ["events-3"] });
    expect(collected?.input?.checkInputs?.["events-3"]?.enabled).toBe(true);

    fireEvent.click(screen.getByText("Events"));
    fireEvent.click(screen.getByLabelText(poll));
    expect(onSelectionChange).toHaveBeenLastCalledWith(false);
    const cleared = await collect();
    expect(cleared?.events).toBeUndefined();
    expect(cleared?.input?.checkInputs?.["events-3"]?.enabled).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("asks for no Events run and saves nothing when none was ever picked", async () => {
    render(<Form />);
    expect(await collect()).toEqual({ input: undefined });
    expect(loadEventsCatalog).not.toHaveBeenCalled();
  });

  it("reads the server's events again when its version changes", async () => {
    const savedInput = picked("events-3");
    const view = render(
      <Form savedInput={savedInput} protocolVersion="2025-11-25" />,
    );
    await waitFor(() =>
      expect(loadEventsCatalog).toHaveBeenLastCalledWith(
        "Shop",
        undefined,
        "2025-11-25",
      ),
    );
    view.rerender(
      <Form savedInput={savedInput} protocolVersion="2026-07-28" />,
    );
    await waitFor(() =>
      expect(loadEventsCatalog).toHaveBeenLastCalledWith(
        "Shop",
        undefined,
        "2026-07-28",
      ),
    );
  });
});

describe("Events checks that still need input", () => {
  const everyMode = "Run Reads every mode";
  const saved = (
    id: string,
    input: Omit<EventsConformanceModeInput, "enabled"> = {},
  ): EventsConformanceInput => ({
    checkInputs: { [id]: { enabled: true, ...input } },
  });
  const flights = {
    ...catalog,
    events: [
      {
        name: "flight.changed",
        delivery: ["webhook", "poll"],
        inputSchema: {
          type: "object",
          properties: {
            tripId: { type: "string" },
            flightId: { type: "string", enum: ["MJ204"] },
          },
          required: ["tripId", "flightId"],
        },
      },
    ],
  };
  const eventsListed = () =>
    waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
  const expectWaiting = async (label: string) => {
    await eventsListed();
    expect(screen.getByText(/check needs input/)).toBeVisible();
    // Unpicked rows have the tag too, so look at this check's own row.
    expect(
      screen.getByRole("button", {
        name: new RegExp(`^${label.replace("Run ", "")}`),
      }),
    ).toHaveTextContent("Needs input");
    expect(screen.getByLabelText(label)).not.toBeChecked();
  };
  const expectReady = async (label: string) => {
    await eventsListed();
    expect(screen.getByLabelText(label)).toBeChecked();
    expect(screen.queryByText(/check needs input/)).toBeNull();
  };

  it("unticks a check until its event has the arguments it requires", async () => {
    vi.mocked(loadEventsCatalog).mockResolvedValue(flights);
    const waiting = render(<Form savedInput={saved("events-2")} />);
    fireEvent.click(screen.getByText("Events"));
    await expectWaiting(everyMode);
    // The pick is kept, so the run can say what the check needs.
    const collected = await collect();
    expect(collected?.events).toMatchObject({ checkIds: ["events-2"] });
    expect(collected?.input?.checkInputs?.["events-2"]?.enabled).toBe(true);
    waiting.unmount();

    const named = (args: Record<string, string>) => (
      <Form
        savedInput={saved("events-2", {
          eventName: "flight.changed",
          arguments: args,
        })}
      />
    );
    const empty = render(named({ tripId: "", flightId: "MJ204" }));
    fireEvent.click(screen.getByText("Events"));
    await expectWaiting(everyMode);
    empty.unmount();
    render(named({ tripId: "t1" }));
    fireEvent.click(screen.getByText("Events"));
    await expectWaiting(everyMode);
    // The menu shows that nothing is picked, not its first value.
    fireEvent.click(screen.getByText("Reads every mode"));
    fireEvent.change(screen.getByDisplayValue("Select an option"), {
      target: { value: "MJ204" },
    });
    await expectReady(everyMode);
  });

  it("asks for no arguments when another event needs none", async () => {
    vi.mocked(loadEventsCatalog).mockResolvedValue({
      ...flights,
      events: [...flights.events, ...catalog.events],
    });
    render(<Form savedInput={saved("events-2")} />);
    fireEvent.click(screen.getByText("Events"));
    await expectReady(everyMode);
  });

  it("unticks a webhook check when the server cannot reach this machine", async () => {
    const remote = render(
      <Form url="https://shop.example/mcp" savedInput={saved("events-4")} />,
    );
    fireEvent.click(screen.getByText("Events"));
    await expectWaiting(webhook);
    fireEvent.click(screen.getByRole("radio", { name: "Custom URL" }));
    fireEvent.change(screen.getByLabelText("Webhook URL"), {
      target: { value: "https://tunnel.example/events" },
    });
    await expectReady(webhook);
    remote.unmount();

    const network = render(
      <Form url="http://192.168.1.5:3000/mcp" savedInput={saved("events-4")} />,
    );
    fireEvent.click(screen.getByText("Events"));
    await expectWaiting(webhook);
    network.unmount();

    render(
      <Form url="http://localhost:3000/mcp" savedInput={saved("events-4")} />,
    );
    fireEvent.click(screen.getByText("Events"));
    await expectReady(webhook);
  });

  it("needs no webhook URL on hosted, which has its own", async () => {
    hosted.mockReturnValue(true);
    render(
      <Form url="https://shop.example/mcp" savedInput={saved("events-4")} />,
    );
    fireEvent.click(screen.getByText("Events"));
    await expectReady(webhook);
  });

  it("unticks a check with no off-limits event", async () => {
    const label = "Run Asks for what is off limits";
    const waiting = render(<Form savedInput={saved("events-6")} />);
    fireEvent.click(screen.getByText("Events"));
    await expectWaiting(label);
    waiting.unmount();
    render(<Form savedInput={saved("events-6", { eventName: "order" })} />);
    fireEvent.click(screen.getByText("Events"));
    await expectReady(label);
  });
});

describe("Events receiver setup", () => {
  it("leaves the event to the check until one is chosen and ignores old shared triggers", async () => {
    render(
      <Form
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
      <Form />,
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
      <Form />,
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
      <Form />,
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
      <Form />,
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
      <Form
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
    expect((await submit()).checkInputs?.[id]?.trigger).toEqual({
      kind: "wait",
    });
  });

  it("only submits the remaining trigger when two checks share a tool", async () => {
    hosted.mockReturnValue(true);
    const target = {
      enabled: true,
      eventName: "order",
      replayLimit: 100,
      trigger: { kind: "tool" as const, toolName: "create" },
    };
    render(
      <Form
        savedInput={{
          checkInputs: {
            "events-4": target,
            "events-3": target,
          },
        }}
      />,
    );
    fireEvent.click(screen.getByText("Events"));
    expect(screen.queryByText(/will fire their trigger/)).toBeNull();
    expect(screen.queryByText(/Tool create/)).toBeNull();
    fireEvent.click(screen.getByLabelText(poll));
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
    // "Run again" starts from what is saved, with no form on screen.
    const again = savedEventsRequest({
      projectId: "project",
      serverName: "Shop",
      input: { checkInputs: { "events-4": { enabled: true } } },
      pushAndShoulds: true,
    });
    expect(again?.hostedReceiver).toEqual({ projectId: "project" });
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

  it("runs on a saved HTTP URL, then on the HTTPS one that replaces it", async () => {
    localStorage.setItem(key("project", "Shop"), "http://local.example/prefix");
    open();
    expect(
      await screen.findByRole("radio", { name: "Custom URL" }),
    ).toBeChecked();
    expect(await submit()).toMatchObject({
      insecureLocalReceiver: true,
      publicOrigin: "http://local.example/prefix",
    });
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
    const options = await submit();
    expect(options).not.toHaveProperty("insecureLocalReceiver");
    expect(options).not.toHaveProperty("publicOrigin");
    expect(options.checkInputs?.["events-4"]).not.toHaveProperty("trigger");
    expect(options.checkInputs?.["events-3"]?.trigger).toMatchObject({
      kind: "tool",
      toolName: "create",
    });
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

  itWithClock("keeps the hosted launch ID and deadline after losing the receipt", async ({ advance }) => {
    hosted.mockReturnValue(true);
    run.mockRejectedValueOnce(new Error("Lost response"));
    open();
    const originalDeadline = Date.now() + 300_000;
    expect(await collect(["protocol"])).toBeUndefined();
    expect(screen.getByRole("alert")).toHaveTextContent("Lost response");
    await act(() => advance(20_000));
    const collected = await collect(["protocol"]);
    expect(collected?.events).toEqual({
      runTimeoutSeconds: 300,
      endsAt: originalDeadline,
      success: true,
      runId: "run_1",
      reused: false,
    });
    const [first, retry] = run.mock.calls.map(([, options]) => options);
    expect(first.launchId).toBeTruthy();
    expect(retry.launchId).toBe(first.launchId);
    expect(retry.otherSuites).toEqual(["protocol"]);

    const next = await collect(["protocol"]);
    expect(next?.events).toMatchObject({ endsAt: originalDeadline + 20_000 });
    expect(run.mock.calls[2][1].launchId).not.toBe(first.launchId);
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
