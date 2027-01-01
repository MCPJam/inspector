import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import {
  assessCloudServerReadiness,
  describeCloudServerBlock,
  serversAreRunnable,
  unrunnableServers,
  type CloudLaunchTarget,
} from "../cloud-server-readiness";

const REMOTE = { _id: "r1", name: "Notion", url: "https://mcp.notion.com/mcp" };
const REMOTE_2 = {
  _id: "r2",
  name: "Linear",
  url: "https://mcp.linear.app/mcp",
};
const STDIO = { _id: "s", name: "Fetch", command: "uvx" };
const LOOPBACK = {
  _id: "l",
  name: "Local HTTP",
  url: "http://localhost:8001/mcp",
};
const SERVERS = [REMOTE, STDIO, LOOPBACK, REMOTE_2];

// Two failures arrive from the resolver as one: no servers at all, and servers
// the cloud cannot reach. Just as important is what must not be blocked: a
// false block stops someone with a setup that runs, and the resolver still
// catches whatever is let through here.
it("blocks a launch only when the cloud cannot run it, and says what would fix it", async () => {
  const report = await checkProperty(
    (draw) => {
      const servers =
        draw.choice(4) > 0
          ? SERVERS.filter(() => draw.choice(1) === 1)
          : undefined;
      const catalog = servers ?? [];
      const targets = Array.from(
        { length: draw.choice(3) },
        (_, at): CloudLaunchTarget => {
          const named = draw.choice(1) === 1;
          const ids = named
            ? SERVERS.filter(() => draw.choice(1)).map(({ _id }) => _id)
            : null;
          return {
            label: `t${at}`,
            serverIds: ids,
            serverCount: ids ? ids.length : draw.pick([null, 0, 2]),
            ...(draw.choice(3) === 3 ? { opaque: true } : {}),
            ...(draw.choice(3) === 3 ? { localExecution: true } : {}),
          };
        },
      );
      draw.note(
        JSON.stringify({ servers: servers?.map(({ name }) => name), targets }),
      );
      const result = assessCloudServerReadiness({ targets, servers });
      draw.note(JSON.stringify(result));

      // Any stdio server sinks a run. A local address does only when the run has
      // no server the cloud can reach.
      const reachable = catalog.some(
        (one) => one === REMOTE || one === REMOTE_2,
      );
      const sinks = catalog.filter(
        (one) => one === STDIO || (one === LOOPBACK && !reachable),
      );
      if (
        serversAreRunnable(catalog) !==
        (catalog.length > 0 && sinks.length === 0)
      ) {
        return "runs with servers, and none that sinks it";
      }
      const found = unrunnableServers(catalog);
      if (
        found.length !== sinks.length ||
        found.some((one, at) => one !== sinks[at])
      )
        return "finds what sinks it";

      const empty = targets.filter(
        (one) => !one.opaque && one.serverCount === 0,
      );
      /** The servers a target is known to run, or none when we cannot tell. */
      const known = ({
        opaque,
        localExecution,
        serverIds,
        serverCount,
      }: CloudLaunchTarget) => {
        if (opaque || localExecution || !serverCount) return [];
        if (!serverIds) return catalog;
        const found = catalog.filter(({ _id }) => serverIds.includes(_id));
        return found.length === serverIds.length ? found : [];
      };
      const sunk = targets.filter((one) => {
        const mine = known(one);
        return mine.length > 0 && !serversAreRunnable(mine);
      });
      const status = empty.length
        ? "no_servers"
        : sunk.length
          ? "unrunnable_servers"
          : "ok";
      draw.saw(status);
      if (result.status !== status) return `is ${status}`;
      const copy = describeCloudServerBlock(result);
      if (result.status === "ok") return copy !== null && "says nothing";
      const blamed = (status === "no_servers" ? empty : sunk).map(
        ({ label }) => label,
      );
      if (result.labels.join() !== blamed.join())
        return "names every blocked target, only those";
      if (result.status === "no_servers") {
        const usable = catalog.filter(
          (one) => one === REMOTE || one === REMOTE_2,
        );
        if (
          result.attachable.join() !== usable.map(({ name }) => name).join()
        ) {
          return "offers only servers the cloud can reach";
        }
        if (result.poolSize !== (servers ? servers.length : null))
          return "knows an unread catalog";
        const connect = servers?.length === 0;
        if (!!copy?.action !== connect)
          return "sends only an empty project to connect a server";
        return copy?.tone !== "guidance" && "is a step in setup, not an alarm";
      }
      const offenders = new Set(
        sunk.flatMap((one) => unrunnableServers(known(one))),
      );
      const names = [...offenders].map(({ name }) => name).sort();
      if ([...result.serverNames].sort().join() !== names.join())
        return "names the offenders once";
      return copy?.tone !== "warning" && "warns";
    },
    { runs: 5_000, seed: 1 },
  );
  for (const status of ["ok", "no_servers", "unrunnable_servers"]) {
    expect(report.saw[status], status).toBeGreaterThan(300);
  }
});
