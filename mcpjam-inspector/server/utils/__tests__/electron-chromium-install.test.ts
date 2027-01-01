import { describe, expect, it, vi } from "vitest";
import { sep } from "node:path";
import {
  UtilityForkAdapter,
  withDownloadForkInUtilityProcess,
  type UtilityChild,
  type UtilityProcessApi,
} from "../electron-chromium-install";

const DOWNLOAD_ENTRY = ["", "pw", "lib", "entry", "oopBrowserDownload.js"].join(sep);

function fakeChild() {
  const handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
  const posted: unknown[] = [];
  const child = {
    on(event: string, listener: (...args: unknown[]) => void) {
      (handlers[event] ??= []).push(listener);
      return child;
    },
    postMessage: (message: unknown) => posted.push(message),
    kill: vi.fn(() => true),
  } as unknown as UtilityChild;
  const fire = (event: string, ...args: unknown[]) =>
    (handlers[event] ?? []).forEach((listener) => listener(...args));
  return { child, posted, fire };
}

describe("UtilityForkAdapter", () => {
  it("relays messages, reports progress and maps exit to Node's shape", () => {
    const { child, posted, fire } = fakeChild();
    const progress = vi.fn();
    const adapter = new UtilityForkAdapter(child, progress);
    const messages: unknown[] = [];
    const exits: unknown[][] = [];
    adapter.on("message", (m) => messages.push(m));
    adapter.on("exit", (...args) => exits.push(args));

    expect(adapter.send({ method: "download", params: {} })).toBe(true);
    fire("message", { method: "progress", params: { done: 50, total: 200 } });
    fire("message", { method: "log", params: { message: "hi" } });
    fire("exit", 0);

    expect(posted).toEqual([{ method: "download", params: {} }]);
    expect(progress).toHaveBeenCalledWith(50, 200);
    expect(progress).toHaveBeenCalledTimes(1);
    expect(messages).toHaveLength(2);
    expect(exits).toEqual([[0, null]]);
  });

  it("emits error when the message can't be posted", () => {
    const { child } = fakeChild();
    child.postMessage = () => {
      throw new Error("process gone");
    };
    const adapter = new UtilityForkAdapter(child, () => {});
    const errors: unknown[] = [];
    adapter.on("error", (e) => errors.push(e));
    expect(adapter.send({})).toBe(false);
    expect((errors[0] as Error).message).toBe("process gone");
  });
});

describe("withDownloadForkInUtilityProcess", () => {
  it("sends only Playwright's download fork to the utility process", async () => {
    const realFork = vi.fn(() => "real");
    const childProcess = { fork: realFork as (p: string, ...r: unknown[]) => unknown };
    const { child } = fakeChild();
    const utility: UtilityProcessApi = { fork: vi.fn(() => child) };

    await withDownloadForkInUtilityProcess(
      childProcess,
      utility,
      "/tmp/shim.cjs",
      () => {},
      async () => {
        expect(childProcess.fork(DOWNLOAD_ENTRY, [], {})).toBeInstanceOf(
          UtilityForkAdapter,
        );
        expect(childProcess.fork("/other/worker.js")).toBe("real");
      },
    );

    expect(utility.fork).toHaveBeenCalledWith("/tmp/shim.cjs", [DOWNLOAD_ENTRY], {
      serviceName: "MCPJam Chromium download",
      stdio: "pipe",
    });
    expect(realFork).toHaveBeenCalledTimes(1);
    expect(childProcess.fork).toBe(realFork);
  });

  it("restores the real fork when the install throws", async () => {
    const realFork = vi.fn();
    const childProcess = { fork: realFork as (p: string, ...r: unknown[]) => unknown };
    await expect(
      withDownloadForkInUtilityProcess(
        childProcess,
        { fork: vi.fn() },
        "/tmp/shim.cjs",
        () => {},
        async () => {
          throw new Error("download failed");
        },
      ),
    ).rejects.toThrow("download failed");
    expect(childProcess.fork).toBe(realFork);
  });
});
