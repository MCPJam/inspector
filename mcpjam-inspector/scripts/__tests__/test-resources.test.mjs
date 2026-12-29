import assert from "node:assert/strict";
import { test } from "node:test";
import { checkProperty } from "@mcpjam/testing/property";
import { watchListeners } from "../test-resources.mjs";

test("listener diagnostics agree with event delivery and restore the target", async () => {
  const report = await checkProperty(
    (draw) => {
      const target = new EventTarget();
      const stop = watchListeners(target);
      const controller = new AbortController();
      let calls = 0;
      const listener = () => calls++;
      for (let i = 0; i < 4; i++) {
        const capture = draw.pick([false, true]);
        if (draw.pick([false, true])) {
          target.addEventListener("change", listener, {
            capture,
            signal: controller.signal,
          });
        } else {
          target.removeEventListener("change", listener, { capture });
        }
      }
      if (draw.pick([false, true])) controller.abort();
      target.addEventListener("change", () => {}, { once: true });
      const retained = stop();
      target.dispatchEvent(new Event("change"));
      draw.saw(String(calls));
      if (retained !== calls)
        return "only counts outstanding persistent listeners";
      if (
        Object.hasOwn(target, "addEventListener") ||
        Object.hasOwn(target, "removeEventListener")
      )
        return "restores inherited methods";
    },
    { everyCase: true, maxCases: 512 },
  );
  assert.deepEqual(Object.keys(report.saw).sort(), ["0", "1", "2"]);
});

test("duplicate registrations keep the first options until removal or dispatch", async () => {
  await checkProperty(
    (draw) => {
      const target = new EventTarget();
      const stop = watchListeners(target);
      let calls = 0;
      const listener = () => calls++;
      for (let i = 0; i < 3; i++) {
        const action = draw.pick(["once", "persist", "remove", "dispatch"]);
        if (action === "dispatch") target.dispatchEvent(new Event("change"));
        else if (action === "remove")
          target.removeEventListener("change", listener);
        else
          target.addEventListener("change", listener, {
            once: action === "once",
          });
      }
      const retained = stop();
      target.dispatchEvent(new Event("change"));
      calls = 0;
      target.dispatchEvent(new Event("change"));
      if (calls !== retained) return "only persistent listeners fire twice";
    },
    { everyCase: true, maxCases: 64 },
  );
});
