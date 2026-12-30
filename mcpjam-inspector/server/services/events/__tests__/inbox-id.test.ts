import { expect, it } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { isInboxId, randomInboxId, relayInboxId } from "../inbox-id.js";

const KEY = "relay-inbox-key-0123456789abcdef0123456789";
/** Parts that would run together under a plain join. */
const PARTS = ["a", "b", "", "a:b", ":", '","', "a\nb", "é"];

it("gives each person, project, session and scope an inbox of its own", async () => {
  const report = await checkProperty(
    (draw) => {
      const owner = () => ({
        scope: draw.pick(["feed", "run"] as const),
        userId: draw.pick(PARTS),
        projectId: draw.pick(PARTS),
        sessionId: draw.pick(PARTS),
      });
      const [one, other] = [owner(), owner()];
      draw.note(JSON.stringify([one, other]));
      const id = relayInboxId(one, KEY);
      if (!isInboxId(id)) return "the inbox Worker accepts the id";
      const same = JSON.stringify(one) === JSON.stringify(other);
      if (same) draw.saw("same");
      if ((relayInboxId(other, KEY) === id) !== same) {
        return "two owners share an inbox exactly when they are the same";
      }
      if (relayInboxId(one, `${KEY}!`) === id) {
        return "nobody without the key can compute an id";
      }
    },
    { runs: 5_000, seed: 20261230 },
  );
  expect(report.saw.same).toBeGreaterThan(0);
});

it("makes session ids the relay accepts", () => {
  const ids = Array.from({ length: 200 }, randomInboxId);
  expect(ids.every(isInboxId)).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
});
