import { checkProperty } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import { expect, it } from "vitest";
import { createCatalogQueue } from "../catalog-queue";
import type { ServerEventCatalog } from "../PlaygroundEventsProvider";

it("reads each connection once across growing lists, retries on refresh and drops disconnected servers", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const size = draw.choice(9) === 0 ? 165 : 2 + draw.choice(20);
      const removed = draw.choice(size - 1);
      const retry = draw.pick([true, false]);
      const failed = draw.choice(size - 1);
      const connections = new Map<string, string>();
      let visible: ServerEventCatalog[] = [];
      let loading = false;
      const calls: string[] = [];
      const queue = createCatalogQueue((entries, busy) => {
        visible = entries;
        loading = busy;
      });
      const load = async (serverName: string) => {
        calls.push(serverName);
        return serverName === String(failed) && calls.length <= size
          ? { serverName, error: "unavailable" }
          : { serverName };
      };

      for (let i = 0; i < size; i++) {
        connections.set(String(i), "first");
        queue.update(connections, load);
        if (draw.pick([true, false])) await Promise.resolve();
      }
      await queue.idle();
      expect(calls).toEqual([...connections.keys()]);
      expect(visible[failed]?.error).toBe("unavailable");
      expect(loading).toBe(false);

      const name = String(removed);
      connections.delete(name);
      queue.update(connections, load);
      expect(visible.map((entry) => entry.serverName)).toEqual([
        ...connections.keys(),
      ]);
      connections.set(name, "first");
      queue.update(connections, load);
      await queue.idle();
      expect(calls.slice(size)).toEqual([name]);
      connections.set(name, "replacement");
      queue.update(connections, load, retry);
      await queue.idle();
      draw.saw(retry ? "manual" : "replacement");
      expect(calls.slice(size + 1)).toEqual(
        retry ? [...connections.keys()] : [name],
      );
      if (retry) expect(visible.every((entry) => !entry.error)).toBe(true);
    },
    { runs: 100, seed: 31 },
  );
  expect(saw.manual).toBeGreaterThan(20);
  expect(saw.replacement).toBeGreaterThan(20);
});

it("bounds outstanding reads across scope changes and ignores late replies", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const size = 5 + draw.choice(14);
      const connections = new Map<string, string>();
      for (let i = 0; i < size; i++) connections.set(String(i), "old");
      let scope = "old";
      const pending: Array<() => void> = [];
      const started: string[] = [];
      let visible: ServerEventCatalog[] = [];
      const queue = createCatalogQueue((entries) => {
        visible = entries;
      });
      function load(serverName: string) {
        const reply = deferred<ServerEventCatalog>();
        const serverId = scope;
        started.push(serverId + serverName);
        pending.push(() => reply.resolve({ serverName, serverId }));
        return reply.promise;
      }
      queue.update(connections, load);
      expect(pending).toHaveLength(4);
      queue.update(connections, load, true);
      pending.shift()!();
      await Promise.resolve();
      expect(started[4]).toBe("old4");
      const queuedAgent = queue.readFresh("0");
      queue.clear();
      scope = "new";
      connections.clear();
      connections.set("0", "old");
      queue.update(connections, load);
      expect(await queuedAgent).toBeUndefined();
      while (pending.length) {
        expect(pending.length).toBeLessThanOrEqual(4);
        const index = draw.choice(pending.length - 1);
        if (pending.length > 1) draw.saw(index === 0 ? "first" : "later");
        pending.splice(index, 1)[0]();
        await Promise.resolve();
        expect(visible.some((entry) => entry.serverId === "old")).toBe(false);
      }
      await queue.idle();
      expect(started).toEqual(["old0", "old1", "old2", "old3", "old4", "new0"]);
      expect(visible).toEqual([{ serverName: "0", serverId: "new" }]);
    },
    { runs: 80, seed: 17 },
  );
  expect(saw.first).toBeGreaterThan(20);
  expect(saw.later).toBeGreaterThan(20);
});
