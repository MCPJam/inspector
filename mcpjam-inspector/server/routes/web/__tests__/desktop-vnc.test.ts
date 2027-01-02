import { EventEmitter } from "node:events";
import { WSContext } from "hono/ws";
import { expect, it, vi } from "vitest";
import { DesktopViewer } from "../../../services/browserd/desktop-viewer.js";
import { desktopVnc } from "../desktop-vnc.js";

const sockets: FakeSocket[] = [];
class FakeSocket extends EventEmitter {
  static OPEN = 1;
  readyState = 1;
  send = vi.fn();
  terminate = vi.fn();
  constructor(
    readonly url: URL,
    readonly options: { headers: Record<string, string> },
  ) {
    super();
    sockets.push(this);
  }
}
vi.mock("ws", () => ({
  get default() {
    return FakeSocket;
  },
}));

it("refreshes a refused VNC upgrade once, then relays binary RFB without credentials", async () => {
  vi.useFakeTimers();
  try {
    const viewer = new DesktopViewer("box", "test", "computer");
    const grant = vi
      .spyOn(viewer, "grant")
      .mockImplementation(async (scope) => ({
        provider: "agent-sandbox",
        providerComputerId: "box",
        pool: "test",
        viewerUrl: "https://viewer.example",
        access: {
          scope,
          pass: "pass" + grant.mock.calls.length,
          refreshAt: Date.now() + 10000,
          expiresAt: Date.now() + 70000,
        },
      }));
    const send = vi.fn(),
      close = vi.fn();
    const ws = new WSContext({ send, close, readyState: 1 });
    const events = desktopVnc(viewer);
    events.onOpen?.(new Event("open"), ws);
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].emit(
      "unexpected-response",
      {},
      { statusCode: 403, resume: vi.fn() },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(grant.mock.calls.map(([scope]) => scope)).toEqual(["vnc", "vnc"]);
    const upstream = sockets[1];
    expect(upstream.url.href).toBe("wss://viewer.example/v1/vnc");
    expect(upstream.options.headers).toEqual({
      "X-MCPJam-Browserd-Token": "pass2",
    });
    upstream.emit("open");
    const hello = new TextEncoder().encode("RFB 003.008\n").buffer;
    upstream.emit("message", hello, true);
    expect(send.mock.calls[0][0]).toEqual(hello);
    events.onMessage?.(new MessageEvent("message", { data: hello }), ws);
    expect(upstream.send).toHaveBeenCalledWith(hello);
    await vi.advanceTimersByTimeAsync(10000);
    expect(close).toHaveBeenCalledWith(1001, expect.any(String));
    expect(upstream.terminate).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
