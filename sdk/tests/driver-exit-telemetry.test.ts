import { afterEach, expect, it, vi } from "vitest";

const closeListeners: Array<() => void> = [];

vi.mock("../src/driver/rpc.js", () => ({
  RpcConnection: class {
    onClose(listener: () => void) {
      closeListeners.push(listener);
    }
  },
}));
vi.mock("../src/driver/server.js", () => ({ serveDriver: vi.fn() }));

const { log, info, debug } = console;

afterEach(() => {
  Object.assign(console, { log, info, debug });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("exits on a closed stdin only after its usage event has been sent", async () => {
  vi.stubEnv("DO_NOT_TRACK", "");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "");
  let deliver = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          deliver = () => resolve(new Response("{}"));
        })
    )
  );
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  const telemetry = await import("../src/telemetry.js");
  await import("../src/driver/main.js");

  telemetry.captureSdkRun(1, 1);
  closeListeners[0]();
  await new Promise((resolve) => setImmediate(resolve));
  expect(exit).not.toHaveBeenCalled();

  deliver();
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
});
