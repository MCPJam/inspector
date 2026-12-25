import { afterEach, expect, it, vi } from "vitest";
import { desktopViewer, DesktopViewer } from "../desktop-viewer.js";
import { getSandboxConnection } from "../../../utils/computers/control-plane-client.js";

vi.mock("../../../utils/computers/control-plane-client.js", () => ({
  getSandboxConnection: vi.fn(),
}));
const connection = vi.mocked(getSandboxConnection);
function setup(id: string) {
  vi.useFakeTimers();
  const send = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ bootId: "boot" }),
  );
  vi.stubGlobal("fetch", send);
  connection.mockImplementation(async (target) => ({
    ok: true,
    value: {
      ...target,
      viewerUrl: "https://viewer.example",
      access: {
        scope: target.scope,
        pass: target.scope + "-" + connection.mock.calls.length,
        refreshAt: Date.now() + 40000,
        expiresAt: Date.now() + 100000,
      },
    },
  }));
  return { viewer: new DesktopViewer(id, "test", id), send };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  connection.mockReset();
});

it("never switches an E2B computer to the gateway", () => {
  const info = {
    provider: "e2b",
    computerId: "computer",
    pool: "e2b",
    providerComputerId: "box",
    status: "ready" as const,
    projectId: "project",
    ownerUserId: "user",
  };
  expect(desktopViewer(info)).toBeNull();
  expect(
    desktopViewer({ ...info, provider: "agent-sandbox", pool: "test" }),
  ).toBeInstanceOf(DesktopViewer);
  expect(connection).not.toHaveBeenCalled();
});
it("scopes requests without bearer auth and refreshes a shared pass before expiry", async () => {
  const { viewer, send } = setup("refresh");
  const client = await viewer.client();
  await client.status();
  await client.exportProfile();
  await client.status();
  expect(connection).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(40000);
  await Promise.all([client.status(), client.status()]);
  expect(
    send.mock.calls.map(([url, init]) => [
      url,
      new Headers(init.headers).get("x-mcpjam-browserd-token"),
      new Headers(init.headers).get("authorization"),
    ]),
  ).toEqual([
    ["https://viewer.example/v1/status", "status-1", null],
    ["https://viewer.example/v1/profile/export", "cdp-2", null],
    ["https://viewer.example/v1/status", "status-1", null],
    ["https://viewer.example/v1/status", "status-3", null],
    ["https://viewer.example/v1/status", "status-3", null],
  ]);
});
it("retries refused credentials once, including when the replacement fails", async () => {
  const { viewer, send } = setup("retry");
  const client = await viewer.client();
  send.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect(await client.status()).toMatchObject({ kind: "ok" });
  send.mockImplementation(async () => new Response(null, { status: 401 }));
  await client.status();
  expect(connection).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenCalledTimes(4);
});
it("rejects an incomplete descriptor rather than falling back to a direct connection", async () => {
  const { viewer, send } = setup("missing");
  connection.mockResolvedValueOnce({
    ok: true,
    value: { provider: "agent-sandbox" },
  });
  await expect(viewer.client()).rejects.toThrow("Desktop access unavailable");
  expect(send).not.toHaveBeenCalled();
});

it("opens only the stream grant for frames and forwards the selected tab", async () => {
  const { viewer, send } = setup("frames");
  const client = await viewer.client("stream");
  const signal = new AbortController();
  await client.streamFrames({
    tabId: "tab",
    signal: signal.signal,
    onFrame: vi.fn(),
    onEnd: vi.fn(),
  });
  signal.abort();
  expect(send.mock.calls[0][0]).toBe(
    "https://viewer.example/v1/frames?tabId=tab",
  );
  expect(
    new Headers(send.mock.calls[0][1].headers).get("x-mcpjam-browserd-token"),
  ).toBe("stream-1");
});
