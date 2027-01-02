import { MCPClientManager } from "@mcpjam/sdk";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  verifyBenchmarkPreview,
  type BenchmarkLaunch,
} from "../benchmark-launch.js";

function lazy(url: string) {
  const authorizedServerConfigs = { orders: { url } };
  const manager = new MCPClientManager(authorizedServerConfigs, {
    lazyConnect: true,
  });
  expect(manager.getServerConfig("orders")).toBeUndefined();
  onTestFinished(() => manager.disconnectAllServers());
  const dial = vi.spyOn(manager, "connectToServer");
  const list = vi.spyOn(manager, "listTools");
  return { manager, authorizedServerConfigs, dial, list };
}

export function registerLazyPreviewTests(
  fixture: () => Promise<{ benchmark: BenchmarkLaunch; url: string }>,
) {
  it("connects lazy previews before verifying tools at launch and completion", async () => {
    const { benchmark, url } = await fixture();
    const initial = lazy(url);
    const fresh = lazy(url);
    await verifyBenchmarkPreview(benchmark, initial, async () => fresh);
    expect(initial.dial).toHaveBeenCalledBefore(initial.list);
    expect(fresh.dial).not.toHaveBeenCalled();
    await benchmark.verifyCompletion?.();
    expect(fresh.dial).toHaveBeenCalledBefore(fresh.list);
  });

  it.each(["launch", "completion"])(
    "refuses a moved lazy target before dialing at %s",
    async (phase) => {
      const { benchmark, url } = await fixture();
      const moved = lazy(url + "/moved");
      const verify = () =>
        verifyBenchmarkPreview(
          benchmark,
          phase === "launch" ? moved : lazy(url),
          async () => moved,
        );
      if (phase === "launch") {
        await expect(verify()).rejects.toThrow();
      } else {
        await verify();
        await expect(benchmark.verifyCompletion?.()).rejects.toThrow();
      }
      expect(moved.dial).not.toHaveBeenCalled();
      expect(moved.list).not.toHaveBeenCalled();
    },
  );
}
