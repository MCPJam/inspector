import { expect, it } from "vitest";
import { checkProperty, type Draw } from "../property";
import { deferred, jsonResponse, sseResponse, stripAnnotations } from "../unit";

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

function fixture(draw: Draw, depth = 3): { written: unknown; meant: unknown } {
  const kind = draw.pick(["scalar", "list", "object"]);
  if (kind === "scalar" || depth === 0) {
    const value = draw.pick([null, "", "__x", 0, false]);
    return { written: value, meant: value };
  }
  if (kind === "list") {
    const items = draw.list(3, () => fixture(draw, depth - 1));
    return {
      written: items.map((item) => item.written),
      meant: items.map((item) => item.meant),
    };
  }
  const written: Record<string, unknown> = {};
  const meant: Record<string, unknown> = {};
  for (const key of draw.list(4, (n) => draw.pick(["", "_", "__"]) + n)) {
    const item = fixture(draw, depth - 1);
    written[key] = item.written;
    if (!key.startsWith("__")) meant[key] = item.meant;
    else draw.saw("annotation");
  }
  return { written, meant };
}

it("drops annotations at every depth and nothing else", async () => {
  const report = await checkProperty(
    (draw) => {
      const { written, meant } = fixture(draw);
      const before = JSON.stringify(written);
      expect(stripAnnotations(written)).toStrictEqual(meant);
      if (JSON.stringify(written) !== before) return "the fixture is untouched";
    },
    { runs: 1_000, seed: 1 },
  );
  expect(report.saw.annotation).toBeGreaterThan(200);
});

it("answers with JSON", async () => {
  const plain = jsonResponse({ a: 1 });
  expect(plain.status).toBe(200);
  expect(plain.headers.get("content-type")).toBe("application/json");
  expect(await plain.json()).toEqual({ a: 1 });

  const refused = jsonResponse(null, 429, { "Retry-After": "3" });
  expect(refused.status).toBe(429);
  expect(refused.headers.get("retry-after")).toBe("3");
  expect(await refused.text()).toBe("null");
});

it("streams events in order, then says it is done", async () => {
  const response = sseResponse([{ a: "x\ny" }, 2]);
  expect(response.body).toBeInstanceOf(ReadableStream);
  expect(await response.text()).toBe(
    'data: {"a":"x\\ny"}\n\ndata: 2\n\ndata: [DONE]\n\n',
  );
});
