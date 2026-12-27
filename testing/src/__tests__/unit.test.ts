import { expect, it } from "vitest";
import { deferred } from "../unit";

it("settles only when the test says so", async () => {
  const reply = deferred<string>();
  let got = "nothing yet";
  const waiting = reply.promise.then((value) => (got = value));
  await Promise.resolve();
  expect(got).toBe("nothing yet");
  reply.resolve("hello");
  await waiting;
  expect(got).toBe("hello");
});

it("can fail", async () => {
  const reply = deferred();
  reply.reject(new Error("offline"));
  await expect(reply.promise).rejects.toThrow("offline");
});
