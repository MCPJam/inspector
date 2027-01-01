import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { preferredAttachmentId } from "../generate-target-recency";

// Every server connects at startup, in any order, so the last one connected says
// little about the last one used.
it("picks the group used last, else the one connected last, else none", async () => {
  const report = await checkProperty(
    (draw) => {
      const time = () => draw.pick([undefined, 1, 2, 3]);
      const connected = [time(), time(), time()];
      // Outside the app, no connection is known.
      const inApp = draw.choice(4) > 0;
      const written = draw.pick([
        (at: number) => at,
        (at: number) => new Date(at),
        (at: number) => new Date(at).toISOString(),
      ]);
      const servers = Object.fromEntries(
        connected.map((at, i) => [
          `server-${i}`,
          {
            lastConnectionTime: at
              ? written(at)
              : draw.pick([undefined, null, "not a date"]),
          },
        ]),
      );
      // Server 3 is one this app has not heard of.
      const members = [0, 1].map(() =>
        draw.pick([[], [0], [1], [0, 1], [2], [3]]),
      );
      const environments = Array.from({ length: draw.choice(2) }, () => ({
        serverAttachmentId: draw.pick(["group-0", "group-1", "deleted", null]),
        lastUsedAt: time(),
      }));
      const picked = preferredAttachmentId({
        attachments: members.map((names, i) => ({
          _id: `group-${i}`,
          resolvedServerNames: names.map((name) => `server-${name}`),
        })),
        environments,
        servers: inApp ? servers : undefined,
      });
      draw.note(
        JSON.stringify({ inApp, connected, members, environments, picked }),
      );

      const newest = (times: (number | undefined)[]) =>
        Math.max(0, ...times.map((at) => at ?? 0));
      const used = [0, 1].map((i) =>
        newest(
          environments
            .filter((setup) => setup.serverAttachmentId === `group-${i}`)
            .map((setup) => setup.lastUsedAt),
        ),
      );
      const joined = members.map((names) =>
        newest(inApp ? names.map((name) => connected[name]) : []),
      );
      const by = newest(used) > 0 ? used : joined;
      draw.saw(
        by === used ? "used" : newest(joined) > 0 ? "connected" : "none",
      );
      if (newest(by) === 0) return picked && "no signal picks nothing";
      const best = by.findIndex((at) => at === newest(by));
      if (by[0] !== by[1] && picked !== `group-${best}`)
        return "the latest wins";
      if (!picked) return "a tie still picks one";
      if (by === joined && picked !== `group-${best}`)
        return "a tie keeps the first";
    },
    { runs: 5_000, seed: 1 },
  );
  expect(report.saw.used).toBeGreaterThan(500);
  expect(report.saw.connected).toBeGreaterThan(500);
  expect(report.saw.none).toBeGreaterThan(50);
});
