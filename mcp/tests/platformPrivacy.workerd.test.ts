// @vitest-environment node
// Node's fetch accepts redirect modes that the Workers runtime rejects, so the
// options have to run inside workerd to be tested at all.
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { checkProperty } from "@mcpjam/testing/property";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_dev, type Unstable_DevWorker } from "wrangler";

type Seen = { path: string; dnt: string | undefined };

let seen: Seen[] = [];
let origin: string;
let worker: Unstable_DevWorker;

// A stand-in Platform API on loopback. The path names the status it answers.
const api = createServer((request, response) => {
  const path = request.url ?? "";
  seen.push({ path, dnt: request.headers.dnt as string | undefined });
  const status = Number(/^\/(\d+)\//.exec(path)?.[1] ?? 200);
  if (status >= 300 && status < 400) {
    response.writeHead(status, { location: `${origin}/elsewhere` }).end();
    return;
  }
  response
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify({ items: [] }));
});

beforeAll(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  worker = await unstable_dev(
    fileURLToPath(
      new URL("./fixtures/platformPrivacy.worker.ts", import.meta.url)
    ),
    {
      // Keep the deployed worker's config out of it: no bindings are needed.
      config: fileURLToPath(
        new URL("./fixtures/platformPrivacy.wrangler.jsonc", import.meta.url)
      ),
      ip: "127.0.0.1",
      logLevel: "error",
      experimental: { disableExperimentalWarning: true, watch: false },
    }
  );
}, 60_000);

afterAll(async () => {
  await worker?.stop();
  api.close();
});

async function call(optedOut: boolean, status: number) {
  seen = [];
  const response = await worker.fetch("/", {
    method: "POST",
    body: JSON.stringify({ optedOut, baseUrl: `${origin}/${status}/api/v1` }),
  });
  return {
    result: (await response.json()) as { ok: boolean; status?: number },
    seen,
  };
}

describe("platform privacy options in workerd", () => {
  it("delivers opted-out and normal calls; only the opted-out one sends DNT", async () => {
    for (const optedOut of [true, false]) {
      const { result, seen } = await call(optedOut, 200);
      expect(result).toEqual({ ok: true });
      expect(seen.map((request) => request.dnt)).toEqual([
        optedOut ? "1" : undefined,
      ]);
    }
  });

  it("never follows a redirect for an opted-out caller", async () => {
    const statuses = [301, 302, 303, 307, 308];
    await checkProperty(
      async (draw) => {
        const status = draw.pick(statuses);
        const { result, seen } = await call(true, status);
        if (result.ok) return "the redirect succeeded";
        if (result.status !== status) {
          return `expected the ${status} itself, got ${JSON.stringify(result)}`;
        }
        if (seen.length !== 1 || seen[0].path === "/elsewhere") {
          return `followed: ${JSON.stringify(seen)}`;
        }
      },
      { everyCase: true, maxCases: statuses.length }
    );
  });
});
