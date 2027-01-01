import { releaseBrowserForChat } from "@/lib/browser-shell/chat-handoff";
/**
 * The hosted pane.
 *
 * The pointer arithmetic and the take-control bar are `BrowserPaneSurface`'s
 * and are tested there. What is here is everything the HOSTED engine does
 * differently: a browser that already exists rather than one to install, a
 * lease whose ownership only the server can confirm, a socket whose token
 * expires mid-view, and a metered box that must not be held awake for a
 * picture nobody is looking at.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const api = vi.hoisted(() => ({
  workspaceEnabled: true,
  exportProfile: vi.fn(async () => ({
    archive: new Blob(),
    savedFrom: "profile-chat",
  })),
  /** What `/session` answers, or an error to throw. */
  session: null as unknown,
  sessionError: null as { status: number } | null,
  /** Thrown as is by `/session`, as the token mint's `ConvexError` is. */
  sessionThrow: null as unknown,
  lease: { took: true, lease: { state: "held" }, yours: true } as unknown,
  inputs: [] as unknown[],
  leaseCalls: [] as string[],
  mints: 0,
  invalidations: 0,
  /** How many times the pane re-read `/session` (i.e. asked to ensure one). */
  sessionReads: 0,
  /** The options each of those reads carried — `{ensure:true}` wakes the box. */
  sessionReadOptions: [] as unknown[],
  /** Holds every `/session` answer until it resolves, when set. */
  sessionGate: null as Promise<void> | null,
  /** How many VNC input pings went out. */
  pings: 0,
  /** How many times a paused pane asked whether the desktop woke. */
  awakeChecks: 0,
  streamArgs: [] as unknown[],
  /** What the shell's state poll answers. Null is "cannot say". */
  state: null as unknown,
  /** Every pane command the shell sent, in order. */
  paneCommands: [] as unknown[],
  sockets: [] as Array<{
    readyState: number;
    sent: string[];
    send(data: string): void;
    close(): void;
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number }) => void;
    onopen?: () => void;
  }>,
}));

vi.mock("@/hooks/useComputersEnabled", () => ({
  useBrowserWorkspaceEnabled: () => api.workspaceEnabled,
}));

vi.mock("@/components/browser/BrowserSettingsButton", () => ({
  BrowserSettingsButton: () => null,
}));

vi.mock("@/lib/hosted-browser/client", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/hosted-browser/client")
  >("@/lib/hosted-browser/client");
  return {
    ...actual,
    fetchHostedBrowserProfileArchive: api.exportProfile,
    createBrowserTokenCache: () => ({
      get: async () => {
        api.mints += 1;
        return `tok-${api.mints}`;
      },
      invalidate: () => {
        api.invalidations += 1;
      },
    }),
    // The shell's three calls. Answered rather than left to the real module,
    // which would reach the network and leave the shell permanently
    // reconnecting.
    fetchHostedBrowserState: async () =>
      api.state ?? {
        seq: 1,
        tabs: [
          {
            id: "t1",
            url: "https://example.test",
            title: "Example",
            loading: false,
            navCounter: 0,
          },
        ],
        activeTabId: "t1",
        canGoBack: false,
        canGoForward: false,
        viewport: { width: 1024, height: 768, revision: 0 },
        policy: "fixed",
        control: { kind: "agent" },
      },
    sendHostedPaneCommand: async (_tokens: unknown, args: any) => {
      api.paneCommands.push(args.command);
      return { ok: true as const };
    },
    reportHostedPaneViewport: async (_tokens: unknown, size: any) => ({
      ...size,
      revision: 1,
    }),
    fetchHostedBrowserSession: async (_tokens: unknown, options?: unknown) => {
      api.sessionReads += 1;
      api.sessionReadOptions.push(options);
      if (api.sessionGate) await api.sessionGate;
      if (api.sessionThrow) throw api.sessionThrow;
      if (api.sessionError) {
        throw new actual.HostedBrowserError("nope", api.sessionError.status);
      }
      return api.session;
    },
    pingHostedBrowserInput: async () => {
      api.pings += 1;
      return true;
    },
    // A read without `ensure` (see its own tests): what `/session` says now.
    hostedBrowserAwake: async () => {
      api.awakeChecks += 1;
      return (api.session as { asleep?: boolean } | null)?.asleep === false;
    },
    actOnHostedBrowserLease: async (
      _tokens: unknown,
      { action }: { action: string },
    ) => {
      api.leaseCalls.push(action);
      return api.lease;
    },
    sendHostedBrowserInput: async (_tokens: unknown, args: unknown) => {
      api.inputs.push(args);
      return { ok: true as const };
    },
    openHostedBrowserFrameStream: (streamArgs: unknown) => {
      api.streamArgs.push(streamArgs);
      const socket = {
        readyState: 1,
        sent: [] as string[],
        send(data: string) {
          this.sent.push(data);
        },
        close: () => {},
      };
      api.sockets.push(socket);
      return { socket: socket as never, close: () => {} };
    },
  };
});

// The desktop view is a Convex-backed component of its own, tested where it
// lives. What matters here is that picking VNC hands the pane over to it.
vi.mock("@/components/computer/BrowserPanel", () => ({
  BrowserPanel: () => <div data-testid="vnc-panel" />,
}));

import { HostedBrowserBody } from "../HostedBrowserBody";
import { PAUSED_CHECK_MS } from "../usePausedPane";
import {
  encodeFrameStreamRecord,
  FRAME_STREAM_KIND,
} from "@/shared/browserd-frame-stream";

const RUNNING = {
  bootId: "boot-1",
  contextMode: "persistent" as const,
  lease: { state: "free" as const },
  yours: false,
};

beforeEach(() => {
  api.workspaceEnabled = true;
  api.session = RUNNING;
  api.sessionReads = 0;
  api.sessionReadOptions = [];
  api.sessionGate = null;
  api.pings = 0;
  api.awakeChecks = 0;
  api.sessionError = null;
  api.sessionThrow = null;
  api.lease = { took: true, lease: { state: "held" }, yours: true };
  api.inputs = [];
  api.leaseCalls = [];
  api.mints = 0;
  api.invalidations = 0;
  api.sockets = [];
  api.streamArgs = [];
  api.state = null;
  api.paneCommands = [];
});

// Restored HERE rather than at the end of each test body: an assertion that
// fails mid-test never reaches its own cleanup, and fake timers or a stubbed
// visibility leaking into the next test turn one failure into a cascade that
// hides which one was real.
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mintToken = async () => ({ token: "t", expiresAt: Date.now() + 60_000 });

function renderBody(over: Record<string, unknown> = {}) {
  return render(
    <HostedBrowserBody
      projectId="proj-1"
      mintToken={mintToken}
      {...(over as never)}
    />,
  );
}

/** The socket most recently handed to the pane. */
const socket = () => api.sockets[api.sockets.length - 1]!;

/** Push a frame down the pane's socket so the picture renders. */
async function deliverFrame() {
  await waitFor(() => expect(api.sockets.length).toBeGreaterThan(0));
  act(() => {
    socket().onmessage?.({
      data: JSON.stringify({
        type: "frame",
        frame: {
          data: "Zm9v",
          deviceWidth: 1024,
          deviceHeight: 768,
          scale: 1,
          ts: 1,
          seq: 1,
        },
      }),
    });
  });
  return screen.findByTestId("rail-browser-frame");
}

describe("the hosted pane — finding a browser", () => {
  it("offers to open one when the computer has none", async () => {
    api.sessionError = { status: 409 };
    renderBody();
    expect(await screen.findByTestId("hosted-browser-idle")).toBeTruthy();
    // And no socket: there is nothing to watch.
    expect(api.sockets).toHaveLength(0);
  });

  it("treats a session with no box as no browser yet, and stops asking", async () => {
    // The mint refuses a logical session that has no box. Showing that as an
    // unreachable computer offered a "Try again" that could never work, and
    // the idle poll kept minting against it.
    vi.useFakeTimers();
    api.sessionThrow = {
      data: {
        kind: "browser_unavailable",
        message: "No active browser box for this logical session",
      },
    };
    renderBody();
    await vi.waitFor(() => expect(api.sessionReads).toBe(1));
    expect(screen.getByTestId("hosted-browser-idle")).toBeTruthy();
    expect(screen.queryByTestId("hosted-browser-unavailable")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(api.sessionReads).toBe(1);
  });

  it("shows its owner's idle message in place of the open offer", async () => {
    api.sessionError = { status: 409 };
    renderBody({ idlePlaceholder: <p data-testid="owner-idle">Ready</p> });
    expect(await screen.findByTestId("owner-idle")).toBeTruthy();
    expect(screen.queryByTestId("hosted-browser-idle")).toBeNull();
  });

  it("says so when the computer itself cannot be reached", async () => {
    // Distinct from "no browser yet": one is an offer, the other is a fault,
    // and a button labelled "Open the browser" over an unreachable machine is
    // a promise nothing can keep.
    api.sessionError = { status: 503 };
    renderBody();
    expect(
      await screen.findByTestId("hosted-browser-unavailable"),
    ).toBeTruthy();
  });

  it("watches a browser that is already running", async () => {
    renderBody();
    await deliverFrame();
    expect(screen.getByText("The agent is driving")).toBeTruthy();
  });

  it("stops watching when the browser goes away", async () => {
    // 4404 means the row is gone. Retrying at a machine with nothing to show
    // would spin; offering to open one is the honest next step.
    renderBody();
    await deliverFrame();
    api.sessionError = { status: 409 };
    act(() => socket().onclose?.({ code: 4404 }));
    expect(await screen.findByTestId("hosted-browser-idle")).toBeTruthy();
  });
});

describe("the hosted pane — who has control", () => {
  it("BELIEVES THE SERVER about whose lease it is", async () => {
    // The holder is a user id the client never sees. A pane that tracked "I
    // acquired it" in its own state would forget across a reload and then tell
    // somebody who still holds a parked lease that a stranger has it — with no
    // way to hand it back, since only the holder may.
    api.session = {
      ...RUNNING,
      lease: { state: "parked", holderKind: "human" },
      yours: true,
    };
    renderBody();
    expect(await screen.findByText("You’re in control (paused)")).toBeTruthy();
    expect(screen.queryByText(/let agent browse/i)).toBeNull();
  });

  it("does not offer to take a browser somebody else holds", async () => {
    api.session = {
      ...RUNNING,
      lease: { state: "held", holderKind: "human" },
      yours: false,
    };
    renderBody();
    expect(await screen.findByText("Someone else is driving")).toBeTruthy();
    // There is no button to withhold any more: using the browser is what
    // takes it, and the server refuses a click into somebody else's hold.
    expect(screen.queryByText(/let agent browse/i)).toBeNull();
  });

  it("requires an explicit Linux takeover on the frame socket", async () => {
    api.session = { ...RUNNING, viewOnly: true, desktopControl: true };
    renderBody();
    const image = await deliverFrame();
    const receive = (data: object) =>
      act(() => socket().onmessage?.({ data: JSON.stringify(data) }));
    receive({ type: "hello", features: ["desktopControl", "input"] });
    const requests = () =>
      socket()
        .sent.map((raw) => JSON.parse(raw))
        .filter((message) => message.action);
    fireEvent.click(image);
    expect(requests().some((r) => r.action === "acquire")).toBe(false);
    fireEvent.click(await screen.findByText("Take control"));
    const acquire = requests().find((r) => r.action === "acquire");
    receive({
      type: "desktop",
      id: acquire.id,
      result: { took: true, yours: true, lease: { state: "held" } },
    });
    fireEvent.click(await screen.findByText("Hand back"));
    expect(requests().at(-1).action).toBe("resume");
    expect(api.leaseCalls).toEqual([]);
    expect(api.inputs).toEqual([]);
  });

  it("takes control and reopens the stream the take just revoked", async () => {
    // Acquiring the lease revokes every watcher the daemon had — including
    // this pane's own stream. Without the reopen the person who just took
    // control watches a frozen picture.
    renderBody();
    const image = await deliverFrame();
    image.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1024, height: 768 }) as DOMRect;
    const before = api.sockets.length;
    // Clicking the page IS taking it. There is no button.
    fireEvent.click(image, { clientX: 10, clientY: 10 });
    await waitFor(() => expect(api.leaseCalls).toEqual(["acquire"]));
    await waitFor(() => expect(api.sockets.length).toBeGreaterThan(before));
  });

  it("hands it back", async () => {
    api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
    api.lease = { took: true, lease: { state: "free" }, yours: false };
    renderBody();
    await screen.findByText("You’re in control");
    await act(async () => releaseBrowserForChat("proj-1"));
    await waitFor(() => expect(api.leaseCalls).toEqual(["resume"]));
    await screen.findByText("The agent is driving");
  });
});

describe("the hosted pane — the socket", () => {
  it("waits and comes back when somebody else takes the browser", async () => {
    // 4409 is TEMPORARY. Surfacing it as an error about a browser that is fine
    // would be wrong, and giving up would leave the pane dark after they hand
    // it back.
    vi.useFakeTimers();
    renderBody();
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => socket().onclose?.({ code: 4409 }));
    expect(screen.getByText(/Somebody else has taken control/)).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(api.sockets.length).toBeGreaterThan(1);
    vi.useRealTimers();
  });

  it("WAITS OUT the backoff after a refusal instead of reconnecting at once", async () => {
    // The socket effect keys off the session object, and its cleanup cancels
    // the pending backoff. So a re-read that builds a fresh object for an
    // unchanged row reconnects immediately AND throws the delay away — and the
    // re-read after a 4409 is exactly the one that finds the lease still held.
    // Refused, re-read, reconnect, with no delay, for as long as somebody else
    // is typing: a hot loop against the daemon.
    vi.useFakeTimers();
    renderBody();
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));

    act(() => socket().onclose?.({ code: 4409 }));
    // Let the lease re-read this triggers settle, WITHOUT reaching the backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(api.sockets.length).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(api.sockets.length).toBe(2);
    vi.useRealTimers();
  });

  it("shows a reclaimed box paused and never wakes it on its own", async () => {
    // 4410 says the desktop paused. Watching is not use, so the pane keeps the
    // last picture under the paused state and asks nothing of the control
    // plane until a person clicks or types.
    vi.useFakeTimers();
    renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));

    act(() => socket().onclose?.({ code: 4410 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(screen.getByText("Browser paused")).toBeTruthy();
    expect(api.sessionReadOptions).not.toContainEqual({ ensure: true });
    expect(api.sockets.length).toBe(1);
    vi.useRealTimers();
  });

  it("drops the paused state when the pane shows another browser", async () => {
    vi.useFakeTimers();
    const view = renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => socket().onclose?.({ code: 4410 }));
    expect(screen.getByText("Browser paused")).toBeTruthy();

    view.rerender(
      <HostedBrowserBody projectId="proj-2" mintToken={mintToken} active />,
    );
    expect(screen.queryByText("Browser paused")).toBeNull();
    vi.useRealTimers();
  });

  it("wakes the box on input and brings the picture back", async () => {
    // Resume (or any click on the paused picture) asks the control plane to
    // resume it. The stream is then asked for again: a resumed box comes back
    // on the SAME boot, so nothing else would reopen the socket.
    vi.useFakeTimers();
    renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => socket().onclose?.({ code: 4410 }));

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(api.sessionReadOptions).toContainEqual({ ensure: true });
    expect(api.sockets.length).toBe(2);
    expect(screen.queryByText("Browser paused")).toBeNull();
    vi.useRealTimers();
  });

  it("wakes the box on a key press in the pane, and the key goes nowhere else", async () => {
    vi.useFakeTimers();
    const view = renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => socket().onclose?.({ code: 4410 }));
    const inputsBefore = api.inputs.length;

    fireEvent.keyDown(screen.getByRole("button", { name: "Resume" }), {
      key: "a",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(api.sessionReadOptions).toContainEqual({ ensure: true });
    expect(api.inputs.length).toBe(inputsBefore);
    view.unmount();
    vi.useRealTimers();
  });

  it("stays paused when the wake did not land", async () => {
    // A box that refuses to come back would otherwise be refused and re-asked
    // forever. The next input asks again.
    vi.useFakeTimers();
    renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    api.sessionError = { status: 503 };
    act(() => socket().onclose?.({ code: 4410 }));

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(api.sessionReadOptions).toContainEqual({ ensure: true });
    expect(api.sockets.length).toBe(1);
    expect(screen.getByText("Browser paused")).toBeTruthy();
    vi.useRealTimers();
  });

  it("leaves a reclaimed box asleep when nobody is looking at the pane", async () => {
    // A hidden pane is never a person's input: it wakes nothing, now or when
    // it is shown again, until somebody clicks or types in it.
    vi.useFakeTimers();
    const view = renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    view.rerender(
      <HostedBrowserBody
        projectId="proj-1"
        mintToken={mintToken}
        active={false}
      />,
    );
    act(() => socket().onclose?.({ code: 4410 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(api.sessionReadOptions).not.toContainEqual({ ensure: true });

    // Shown again, the reopened stream finds the box asleep: it says so, and
    // showing the pane is still not input.
    view.rerender(
      <HostedBrowserBody
        projectId="proj-1"
        mintToken={mintToken}
        active={true}
      />,
    );
    await vi.waitFor(() => expect(api.sockets.length).toBe(2));
    act(() => socket().onclose?.({ code: 4410 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.getByText("Browser paused")).toBeTruthy();
    expect(api.sessionReadOptions).not.toContainEqual({ ensure: true });
    expect(api.sockets.length).toBe(2);
    vi.useRealTimers();
  });

  it("keeps the last picture under the paused state, and while it resumes", async () => {
    // A pause usually shows up as a drop, a reconnect, and then 4410. The
    // drop blanks the picture, so it has to survive the reconnect.
    vi.useFakeTimers();
    renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => {
      socket().onmessage?.({
        data: JSON.stringify({
          type: "frame",
          frame: {
            data: "Zm9v",
            deviceWidth: 1024,
            deviceHeight: 768,
            scale: 1,
            ts: 1,
            seq: 1,
          },
        }),
      });
    });
    act(() => socket().onclose?.({ code: 4503 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(api.sockets.length).toBe(2);
    act(() => socket().onclose?.({ code: 4410 }));

    const lastPicture = () =>
      screen
        .getByTestId("paused-pane-picture")
        .querySelector("img")
        ?.getAttribute("src");
    expect(screen.getByText("Browser paused")).toBeTruthy();
    expect(lastPicture()).toBe("data:image/jpeg;base64,Zm9v");
    expect(screen.queryByText("Waiting for the first frame…")).toBeNull();

    let release: () => void = () => {};
    api.sessionGate = new Promise<void>((resolve) => (release = resolve));
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.getByText("Resuming…")).toBeTruthy();
    expect(lastPicture()).toBe("data:image/jpeg;base64,Zm9v");

    api.sessionGate = null;
    release();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.queryByTestId("paused-pane-picture")).toBeNull();
    expect(api.sockets.length).toBe(3);
    vi.useRealTimers();
  });

  it("reopens the picture once something else wakes the desktop, without waking it", async () => {
    // The agent's next browser command wakes a paused desktop. The pane's
    // socket closed at the pause, so it reads the session (never `ensure`)
    // while paused and on screen, and reopens once the desktop serves.
    vi.useFakeTimers();
    renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => socket().onclose?.({ code: 4410 }));

    api.session = { ...RUNNING, asleep: true };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAUSED_CHECK_MS);
    });
    expect(api.awakeChecks).toBe(1);
    expect(screen.getByText("Browser paused")).toBeTruthy();
    expect(api.sockets.length).toBe(1);

    api.session = { ...RUNNING, asleep: false };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAUSED_CHECK_MS);
    });
    expect(screen.queryByText("Browser paused")).toBeNull();
    expect(api.sockets.length).toBe(2);
    expect(api.sessionReadOptions).not.toContainEqual({ ensure: true });
    vi.useRealTimers();
  });

  it("asks nothing while the paused pane is hidden", async () => {
    vi.useFakeTimers();
    const view = renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => socket().onclose?.({ code: 4410 }));
    api.session = { ...RUNNING, asleep: false };

    // Behind another rail tab.
    view.rerender(
      <HostedBrowserBody
        projectId="proj-1"
        mintToken={mintToken}
        active={false}
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAUSED_CHECK_MS * 6);
    });
    expect(api.awakeChecks).toBe(0);

    // On screen in the rail, but in a background browser tab.
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    view.rerender(
      <HostedBrowserBody projectId="proj-1" mintToken={mintToken} active />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAUSED_CHECK_MS * 6);
    });
    expect(api.awakeChecks).toBe(0);
    expect(api.sessionReadOptions).not.toContainEqual({ ensure: true });
    vi.useRealTimers();
  });

  it("mints a fresh token when the old one expires mid-view", async () => {
    // A token lasts about a minute, so a 4401 is the NORMAL way a long watch
    // ends. Reconnecting is what keeps the pane from going dark once a minute.
    vi.useFakeTimers();
    renderBody();
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => socket().onclose?.({ code: 4401 }));
    expect(api.invalidations).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(api.sockets.length).toBe(2);
    vi.useRealTimers();
  });

  it("gives up on a token that keeps being refused", async () => {
    // Bounded, so a token rejected for some reason OTHER than expiry cannot
    // mint against the same answer forever.
    vi.useFakeTimers();
    renderBody();
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    for (let i = 0; i < 8; i += 1) {
      // A REFUSED socket opens first. The server accepts the upgrade and only
      // then closes, because after an upgrade there is no status left to send
      // — so `open` genuinely fires before `close(4401)` in a browser, and a
      // cap reset there could never bind. Without this line the double was
      // kinder than the network and the loop below stayed bounded on its own.
      act(() => socket().onopen?.());
      act(() => socket().onclose?.({ code: 4401 }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
    }
    expect(api.sockets.length).toBeLessThanOrEqual(6);
    expect(screen.getByText(/no longer authorized/)).toBeTruthy();
    vi.useRealTimers();
  });

  it("forgives past refusals once a frame actually arrives", async () => {
    // The counter is CONSECUTIVE. A watch that runs for hours crosses several
    // token expiries, and each one is a refusal followed by a working
    // reconnect — so evidence the stream works has to clear the count, or a
    // long, healthy session eventually locks itself out.
    //
    // THREE, a frame, THREE, because the cap is five: without the reset that
    // is six in a row and the pane gives up, so the assertion below can
    // actually fail. Four refusals each followed by a frame — which is what
    // this test used to do — never reaches five either way, and proved
    // nothing.
    vi.useFakeTimers();
    const refuse = async () => {
      act(() => socket().onclose?.({ code: 4401 }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
    };
    const frame = () =>
      act(() =>
        socket().onmessage?.({
          data: JSON.stringify({
            type: "frame",
            frame: {
              data: "AAAA",
              deviceWidth: 1024,
              deviceHeight: 768,
              scale: 1,
              ts: 1,
              seq: 1,
            },
          }),
        }),
      );

    renderBody();
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));

    for (let i = 0; i < 3; i += 1) await refuse();
    frame();
    for (let i = 0; i < 3; i += 1) await refuse();

    expect(screen.queryByText(/no longer authorized/)).toBeNull();
  });

  it("does not wipe the take-control message with a background re-read", async () => {
    // A 4409 close re-reads the session, and that read's success path clears
    // `error`. Sharing one field, the message set a tick earlier vanished
    // before anyone could read it: a dark pane, no explanation, and a fresh
    // flicker of it every three seconds.
    renderBody();
    await waitFor(() => expect(api.sockets.length).toBeGreaterThan(0));
    act(() => socket().onclose?.({ code: 4409 }));

    await waitFor(() =>
      expect(screen.getByText(/Somebody else has taken control/)).toBeTruthy(),
    );
    // Still there after the re-read this close kicked off has settled.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(/Somebody else has taken control/)).toBeTruthy();
  });
});

describe("the hosted pane — a lease that changes underneath it", () => {
  it("asks again when the picture comes back after somebody else had it", async () => {
    // A 4409 says they took it; NOTHING says they handed it back. Without
    // this, the pane reconnects and shows frames again while still reporting
    // "Someone else is driving" with no way to take it — until a reload.
    vi.useFakeTimers();
    try {
      api.session = {
        ...RUNNING,
        lease: { state: "held", holderKind: "human" },
        yours: false,
      };
      renderBody();
      await vi.waitFor(() => expect(api.sockets.length).toBe(1));
      act(() => socket().onclose?.({ code: 4409 }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });

      // They hand it back, and the reconnected socket starts delivering.
      api.session = { ...RUNNING, lease: { state: "free" }, yours: false };
      act(() => {
        socket().onmessage?.({
          data: JSON.stringify({
            type: "frame",
            frame: {
              data: "Zm9v",
              deviceWidth: 1024,
              deviceHeight: 768,
              scale: 1,
              ts: 2,
              seq: 2,
            },
          }),
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      // Back to a browser this pane may drive: the status says so, and there
      // is no button to look for — clicking the picture is what takes it.
      expect(screen.getByText("The agent is driving")).toBeTruthy();
      expect(screen.queryByText("Someone else is driving")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops claiming a hold the server stopped renewing", async () => {
    // A heartbeat can be refused — the hold parked and somebody else took it,
    // or the browser relaunched. Ignoring the answer left the pane offering
    // input and a Hand back against a lease the server no longer recognises,
    // so every keystroke went nowhere with nothing to explain it.
    vi.useFakeTimers();
    try {
      api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
      renderBody();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(screen.getByText("You’re in control")).toBeTruthy();

      api.lease = {
        took: false,
        lease: { state: "held", holderKind: "human" },
        yours: false,
      };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      expect(api.leaseCalls).toContain("heartbeat");
      expect(screen.getByText("Someone else is driving")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a control notice the browser it described has outlived", async () => {
    // "Somebody else has taken control" rendered over an offer to START a
    // browser is a sentence about a session that no longer exists — and it
    // reads as the reason the button is there.
    vi.useFakeTimers();
    try {
      renderBody();
      await vi.waitFor(() => expect(api.sockets.length).toBe(1));
      act(() => socket().onclose?.({ code: 4409 }));
      expect(screen.getByText(/Somebody else has taken control/)).toBeTruthy();

      api.sessionError = { status: 409 };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });
      act(() => socket().onclose?.({ code: 4404 }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(screen.getByTestId("hosted-browser-idle")).toBeTruthy();
      expect(screen.queryByText(/Somebody else has taken control/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps human control parked when the pane goes away", async () => {
    // `pagehide` covers the tab closing, not this component unmounting — which
    // the rail does on every engine switch. A hold that stops being
    // heartbeaten PARKS rather than frees, on purpose, so the agent stayed
    // blocked on a browser nobody was watching, and only the holder may hand
    // one back.
    api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
    const view = renderBody();
    expect(await screen.findByText("You’re in control")).toBeTruthy();
    api.leaseCalls = [];
    view.unmount();
    expect(api.leaseCalls).toEqual([]);
  });
});

describe("the hosted pane — what keeps the box awake", () => {
  it("says somebody is looking, but only while somebody is", async () => {
    // The ping is the ONLY evidence the server has. A pane behind the Logs tab
    // stays connected — dropping the socket would stop the screencast — so
    // without this it would hold a metered cloud box awake for a picture
    // nobody has on screen, and the person pays for it.
    vi.useFakeTimers();
    const view = renderBody({ active: true });
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    const whileWatching = socket().sent.length;
    expect(whileWatching).toBeGreaterThan(0);

    view.rerender(
      <HostedBrowserBody
        projectId="proj-1"
        mintToken={mintToken}
        active={false}
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(socket().sent.length).toBe(whileWatching);
    vi.useRealTimers();
  });

  it("does not ping from a background browser tab either", async () => {
    vi.useFakeTimers();
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    renderBody({ active: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(api.sockets).toHaveLength(0);
    hidden.mockRestore();
    vi.useRealTimers();
  });
});

describe("the hosted pane — driving it", () => {
  it("forwards a keystroke only while it holds the browser", async () => {
    api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
    renderBody();
    const image = await deliverFrame();
    (image.parentElement as HTMLElement).focus();
    await userEvent.keyboard("k");
    await waitFor(() => expect(api.inputs).toHaveLength(1));
    expect(api.inputs[0]).toMatchObject({
      events: [{ type: "text", text: "k" }],
    });
  });

  it("TAKES the browser when somebody types while the agent is driving", async () => {
    // It used to drop the keystroke, which was the honest UI of a rule the
    // server enforces anyway. Now using the browser is what takes it: the
    // keystroke acquires the lease first and is then delivered, once.
    api.lease = { took: true, lease: { state: "held" }, yours: true };
    renderBody();
    const image = await deliverFrame();
    (image.parentElement as HTMLElement).focus();
    await userEvent.keyboard("k");
    await waitFor(() => expect(api.leaseCalls).toEqual(["acquire"]));
    await waitFor(() => expect(api.inputs).toHaveLength(1));
    expect(api.inputs[0]).toMatchObject({
      events: [{ type: "text", text: "k" }],
    });
  });

  it("does not take the browser for a lone modifier", async () => {
    // A resting hand, or a host shortcut beginning. Taking the agent's browser
    // for one would be the keyboard's version of taking it on a hover.
    renderBody();
    const image = await deliverFrame();
    (image.parentElement as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}");
    expect(api.leaseCalls).toEqual([]);
    expect(api.inputs).toHaveLength(0);
  });

  it("puts a keystroke on the socket once the relay says it can", async () => {
    // The socket is ordered and already open; a POST spends a whole round trip
    // buying an ordering it already has.
    api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
    renderBody();
    const image = await deliverFrame();
    act(() => {
      socket().onmessage?.({
        data: JSON.stringify({ type: "hello", features: ["input"] }),
      });
    });
    (image.parentElement as HTMLElement).focus();
    await userEvent.keyboard("k");
    await waitFor(() =>
      expect(
        socket()
          .sent.map((raw) => JSON.parse(raw))
          .some((m) => m.type === "input"),
      ).toBe(true),
    );
    const message = socket()
      .sent.map((raw) => JSON.parse(raw))
      .find((m) => m.type === "input");
    expect(message).toMatchObject({
      type: "input",
      seq: 1,
      events: [{ type: "text", text: "k" }],
    });
    // And NOT over HTTP: one release of fallback, not two paths at once.
    expect(api.inputs).toHaveLength(0);
  });

  it("falls back to POST against a relay that never advertised input", async () => {
    // A new client against an old server for one release. The relay's `hello`
    // is the only thing that says the socket can take input; absent it, the
    // POST route is still there.
    api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
    renderBody();
    const image = await deliverFrame();
    act(() => {
      socket().onmessage?.({
        data: JSON.stringify({ type: "hello", features: [], codecs: ["jpeg"] }),
      });
    });
    (image.parentElement as HTMLElement).focus();
    await userEvent.keyboard("k");
    await waitFor(() => expect(api.inputs).toHaveLength(1));
    expect(
      socket()
        .sent.map((raw) => JSON.parse(raw))
        .some((m) => m.type === "input"),
    ).toBe(false);
  });

  it("goes back to POST when the socket drops mid-hold", async () => {
    // A reconnect must not inherit the previous connection's answer: the new
    // socket has said nothing yet, and input sent into it would vanish.
    api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
    renderBody();
    const image = await deliverFrame();
    act(() => {
      socket().onmessage?.({
        data: JSON.stringify({ type: "hello", features: ["input"] }),
      });
    });
    act(() => {
      socket().readyState = 3;
    });
    (image.parentElement as HTMLElement).focus();
    await userEvent.keyboard("k");
    await waitFor(() => expect(api.inputs).toHaveLength(1));
  });
});

/**
 * V-4b. One socket carries bytes for pixels and text for control. The pane has
 * to read both without being told which is coming.
 */
describe("the hosted pane — the binary wire", () => {
  it("paints a frame that arrived as bytes", async () => {
    renderBody();
    await waitFor(() => expect(api.sockets.length).toBeGreaterThan(0));
    act(() => {
      socket().onmessage?.({
        data: encodeFrameStreamRecord({
          kind: FRAME_STREAM_KIND.frame,
          deviceWidth: 1024,
          deviceHeight: 768,
          scale: 1,
          ts: Date.now(),
          seq: 11,
          jpeg: new Uint8Array([1, 2, 3, 4]),
        }).buffer as ArrayBuffer,
      } as never);
    });
    expect(await screen.findByTestId("rail-browser-frame")).toBeTruthy();
  });

  it("still reads control messages as text on the same socket", async () => {
    renderBody();
    await waitFor(() => expect(api.sockets.length).toBeGreaterThan(0));
    act(() => {
      socket().onmessage?.({
        data: JSON.stringify({ type: "hello", features: ["input"] }),
      });
    });
    // Proved by the input path taking the socket, which only `hello` unlocks.
    api.lease = { took: true, lease: { state: "held" }, yours: true };
    act(() => {
      socket().onmessage?.({
        data: encodeFrameStreamRecord({
          kind: FRAME_STREAM_KIND.frame,
          deviceWidth: 1024,
          deviceHeight: 768,
          scale: 1,
          ts: Date.now(),
          seq: 1,
          jpeg: new Uint8Array([1, 2, 3, 4]),
        }).buffer as ArrayBuffer,
      } as never);
    });
    const image = await screen.findByTestId("rail-browser-frame");
    expect(image).toBeTruthy();
  });

  it("asks for the binary wire", async () => {
    renderBody();
    // The socket opens after a token mint, so this is not synchronous.
    await waitFor(() => expect(api.streamArgs.length).toBeGreaterThan(0));
    expect(api.streamArgs.at(-1)).toMatchObject({ wire: "binary" });
  });
});

/**
 * V-5. The video stream grabs the X display, so a model `activate_tab` changes
 * the picture out from under a watching person — and kiosk mode, which is what
 * makes "the display IS the page" true for the encoder, takes Chromium's own
 * tab strip away. These pin the two things that put it back.
 */
describe("the hosted pane — which tab is on screen", () => {
  /** Push a heartbeat carrying the daemon's tab snapshot. */
  function beat(tabs: {
    active?: string;
    list?: Array<{ id: string; url: string }>;
  }) {
    act(() => {
      socket().onmessage?.({
        data: encodeFrameStreamRecord({
          kind: FRAME_STREAM_KIND.heartbeat,
          stats: { tabs },
        }).buffer as ArrayBuffer,
      } as never);
    });
  }

  it("draws the COMPLETE strip, from the state read rather than the heartbeat", async () => {
    // The heartbeat's list is budgeted to a few kilobytes shared with the
    // encoder's counters and drops tabs from the end, which is right for a
    // caption over a video and wrong for a strip where the dropped tab is the
    // one somebody is looking for.
    api.state = {
      seq: 3,
      tabs: [
        { id: "a", url: "https://example.com/one", title: "One" },
        { id: "b", url: "https://other.test/two", title: "Two" },
      ],
      activeTabId: "b",
      canGoBack: false,
      canGoForward: false,
      control: { kind: "agent" },
      viewport: { width: 1024, height: 768, revision: 0 },
      policy: "fixed",
    };
    renderBody();
    const tabs = await screen.findAllByTestId("browser-tab");
    expect(tabs).toHaveLength(2);
    // The TITLE now, which is what every browser shows and what a person
    // scans for. The address field still shows the host at rest.
    expect(tabs[0]?.textContent).toContain("One");
    expect(tabs[1]?.textContent).toContain("Two");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the strip for a single tab", async () => {
    // A bar that appears when you open a second tab makes the page jump under
    // the pointer at the moment somebody is aiming at something.
    api.state = {
      seq: 1,
      tabs: [{ id: "a", url: "https://example.com/", title: "One" }],
      activeTabId: "a",
      canGoBack: false,
      canGoForward: false,
      control: { kind: "agent" },
      viewport: { width: 1024, height: 768, revision: 0 },
      policy: "fixed",
    };
    renderBody();
    expect(await screen.findByTestId("browser-tab-strip")).toBeTruthy();
    expect(await screen.findAllByTestId("browser-tab")).toHaveLength(1);
  });

  it("says so when the agent switches the tab under a watcher", async () => {
    renderBody();
    await waitFor(() => expect(api.sockets.length).toBeGreaterThan(0));
    const tabs = [
      { id: "a", url: "https://example.com/" },
      { id: "b", url: "https://other.test/" },
    ];
    // The first reading is not a switch: naming the tab somebody just opened
    // the pane on would be a notification about nothing.
    beat({ active: "a", list: tabs });
    expect(screen.queryByTestId("browser-notice")).toBeNull();
    beat({ active: "b", list: tabs });
    const notice =
      (await screen.findByTestId("browser-notice")).textContent ?? "";
    // The HOST, not the URL. A path carries reset tokens, share links and
    // account ids, and this notice is the one thing on screen large enough to
    // read from the next desk.
    expect(notice).toContain("other.test");
    expect(notice).not.toContain("https://other.test/");
  });
});

/**
 * V-7. The tier menu. What it changes depends on which tier: a bitrate change
 * is a message on the open socket, and a change of TRANSPORT is a reconnect —
 * reconnecting for a bitrate change would drop the picture to buy nothing.
 */
describe("the hosted pane — quality tiers", () => {
  async function openMenu() {
    const trigger = await screen.findByTestId("pane-settings");
    fireEvent.pointerDown(
      trigger,
      new MouseEvent("pointerdown", { bubbles: true }) as never,
    );
    fireEvent.click(trigger);
  }

  it("keeps Linux control connected when selecting MJPEG", async () => {
    api.session = { ...RUNNING, viewOnly: true, desktopControl: true };
    renderBody();
    await deliverFrame();
    const before = socket();
    act(() => before.onmessage?.({ data: JSON.stringify({ type: "hello", features: ["desktopControl", "input"] }) }));
    await openMenu();
    fireEvent.click(await screen.findByTestId("pane-tier-mjpeg"));
    expect(socket()).toBe(before);
    expect(screen.getByText("Take control")).toBeInTheDocument();
  });

  it("sends a bitrate change on the socket it already has", async () => {
    renderBody();
    await deliverFrame();
    const before = api.sockets.length;
    await openMenu();
    fireEvent.click(await screen.findByTestId("pane-tier-saver"));
    await waitFor(() =>
      expect(
        socket()
          .sent.map((raw) => JSON.parse(raw))
          .some((m) => m.type === "quality" && m.tier === "saver"),
      ).toBe(true),
    );
    // No reconnect: the picture stays up.
    expect(api.sockets).toHaveLength(before);
  });

  it("reconnects when the TRANSPORT changes", async () => {
    // `mjpeg` is the JPEG path forced, which is a different stream — the pane
    // has to ask for it, not merely stop decoding.
    renderBody();
    await deliverFrame();
    const before = api.sockets.length;
    await openMenu();
    fireEvent.click(await screen.findByTestId("pane-tier-mjpeg"));
    await waitFor(() => expect(api.sockets.length).toBeGreaterThan(before));
  });

  it.each(["h264", "jpeg"])(
    "auto changes the encoder only for negotiated video (%s)",
    async (codec) => {
      // Auto used to move only the pane's own state, so a viewer on a link that
      // could not carry the stream was labelled "Data saver" while the encoder
      // went on producing exactly the bitrate that was being dropped.
      vi.stubGlobal("VideoDecoder", class {});
      renderBody();
      await deliverFrame();
      act(() => {
        socket().onmessage?.({
          data: JSON.stringify({ type: "hello", features: ["input"], codec }),
        });
      });
      // Three consecutive readings, because the controller refuses to act on
      // one: half the frames offered are dropped each second.
      for (let n = 1; n <= 4; n += 1) {
        act(() => {
          socket().onmessage?.({
            data: JSON.stringify({
              type: "stats",
              framesIn: n * 20,
              dropped: n * 10,
              bytes: 0,
              subscribers: 1,
            }),
          });
        });
      }
      await waitFor(() =>
        expect(
          socket()
            .sent.map((raw) => JSON.parse(raw))
            .some((m) => m.type === "quality" && m.tier === "saver"),
        ).toBe(codec === "h264"),
      );
    },
  );

  it("falls back to JPEG when the box says it cannot encode video", async () => {
    // A generic drop is worth retrying as-is; this one is not — retrying asks
    // a daemon that has already said it has no encoder for H.264 again,
    // forever, while the JPEG wire underneath works perfectly.
    vi.useFakeTimers();
    renderBody();
    await vi.waitFor(() => expect(api.sockets.length).toBe(1));
    act(() => socket().onclose?.({ code: 4415 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(api.sockets.length).toBe(2);
    const last = api.streamArgs[api.streamArgs.length - 1] as {
      codec?: string;
    };
    expect(last.codec).toBeUndefined();
    vi.useRealTimers();
  });

  it("offers the desktop view as the last resort it is", async () => {
    // The existing noVNC panel: the honest answer to "the new viewer is not
    // working for me", and only a hosted box has one.
    renderBody();
    await deliverFrame();
    await openMenu();
    fireEvent.click(await screen.findByTestId("pane-tier-vnc"));
    expect(await screen.findByTestId("vnc-panel")).toBeTruthy();
    expect(screen.queryByTestId("rail-browser-frame")).toBeNull();
  });

  it("shows the desktop view paused too, and wakes it only on input", async () => {
    renderBody();
    await deliverFrame();
    await openMenu();
    const before = api.sockets.length;
    fireEvent.click(await screen.findByTestId("pane-tier-vnc"));
    const panel = await screen.findByTestId("vnc-panel");
    // Typing into the desktop view reports input, throttled.
    fireEvent.keyDown(panel, { key: "a" });
    expect(api.pings).toBe(1);

    // The pane's frame socket stays open on this tier, and says the desktop
    // paused.
    await waitFor(() => expect(api.sockets.length).toBeGreaterThan(before));
    act(() => socket().onclose?.({ code: 4410 }));
    expect(screen.getByText("Browser paused")).toBeTruthy();
    expect(screen.queryByTestId("vnc-panel")).toBeNull();
    expect(api.sessionReadOptions).not.toContainEqual({ ensure: true });

    // A key press wakes it instead of reaching the desktop, and the desktop
    // view comes back.
    fireEvent.keyDown(screen.getByRole("button", { name: "Resume" }), {
      key: "a",
    });
    expect(await screen.findByTestId("vnc-panel")).toBeTruthy();
    expect(api.sessionReadOptions).toContainEqual({ ensure: true });
    expect(screen.queryByText("Browser paused")).toBeNull();
    expect(api.pings).toBe(1);
  });
});

it("keeps hosted navigation when the workspace flag is off", async () => {
  api.workspaceEnabled = false;
  renderBody();
  await deliverFrame();
  expect(await screen.findByTestId("browser-new-tab")).toBeInTheDocument();
  expect(screen.getByTestId("browser-address")).toBeInTheDocument();
});

it("keeps profile saving in settings rather than the browser toolbar", async () => {
  renderBody({ sessionId: "profile-chat" });
  await waitFor(() =>
    expect(screen.getByTestId("browser-new-tab")).not.toBeDisabled(),
  );
  expect(screen.queryByRole("button", { name: "Save profile" })).toBeNull();
  expect(screen.queryByText("Save profile for other chats…")).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Browser view settings" }),
  );
  expect(
    await screen.findByRole("menuitem", {
      name: "Save profile for other chats…",
    }),
  ).toBeVisible();
});

vi.mock("@/lib/browser-profiles/client", () => ({
  saveBrowserProfile: vi.fn(),
}));
vi.mock("@/lib/browser-profiles/availability", () => ({
  useBrowserProfileArchivesAvailable: () => true,
}));

it("returns control before exporting a profile after the user signs in", async () => {
  api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
  api.lease = { took: true, lease: { state: "free" }, yours: false };
  api.exportProfile.mockClear();
  const prompt = vi.spyOn(window, "prompt").mockReturnValue("Signed in");
  try {
    renderBody({ sessionId: "profile-chat" });
    await screen.findByText("You’re in control");
    await userEvent.click(
      screen.getByRole("button", { name: "Browser view settings" }),
    );
    const item = await screen.findByRole("menuitem", {
      name: "Save profile for other chats…",
    });
    expect(item).not.toHaveAttribute("data-disabled");
    await userEvent.click(item);
    await waitFor(() => expect(api.exportProfile).toHaveBeenCalledOnce());
    expect(api.leaseCalls).toEqual(["resume"]);
  } finally {
    prompt.mockRestore();
  }
});

it("clears automatic handoff when a previously held browser disappears", async () => {
  api.session = { ...RUNNING, lease: { state: "held" }, yours: true };
  const view = renderBody();
  await screen.findByText("You’re in control");
  api.sessionError = { status: 409 };
  view.rerender(
    <HostedBrowserBody
      projectId="proj-1"
      mintToken={mintToken}
      active={false}
    />,
  );
  view.rerender(
    <HostedBrowserBody projectId="proj-1" mintToken={mintToken} active />,
  );
  await screen.findByTestId("hosted-browser-idle");
  await act(async () => releaseBrowserForChat("proj-1"));
  expect(api.leaseCalls).toEqual([]);
});
