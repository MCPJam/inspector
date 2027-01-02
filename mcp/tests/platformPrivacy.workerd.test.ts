// @vitest-environment node
// Node's fetch accepts redirect modes that the Workers runtime rejects, so the
// options have to run inside workerd to be tested at all.
import { fileURLToPath } from "node:url";
import { checkProperty } from "@mcpjam/testing/property";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const API_ORIGIN = "https://platform.test";
const ELSEWHERE = "https://elsewhere.test/";

const WORKER = `
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import { platformPrivacyOptions } from "./src/platformPrivacy.js";

export default {
  async fetch(request) {
    const { optedOut, status } = await request.json();
    const client = new PlatformApiClient({
      baseUrl: "${API_ORIGIN}/api/v1/" + status,
      getAuth: () => "sk_synthetic",
      rateLimitRetries: 0,
      ...platformPrivacyOptions(optedOut),
    });
    try {
      await client.listProjects({});
      return Response.json({ ok: true });
    } catch (error) {
      return Response.json({ ok: false, code: error.code, status: error.status });
    }
  },
};
`;

type Seen = { url: string; dnt: string | null };

let miniflare: Miniflare;
let seen: Seen[] = [];

beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: WORKER,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "neutral",
    conditions: ["workerd", "worker", "import"],
    mainFields: ["module", "main"],
    external: ["node:*"],
    write: false,
  });
  miniflare = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: "2025-03-10",
    compatibilityFlags: ["nodejs_compat"],
    // Every outbound request from the worker lands here, never on a network.
    // The path names the status the Platform API answers with.
    outboundService: (request) => {
      seen.push({ url: request.url, dnt: request.headers.get("dnt") });
      const status = Number(/\/api\/v1\/(\d+)\//.exec(request.url)?.[1]);
      return status >= 300 && status < 400
        ? new Response(null, { status, headers: { location: ELSEWHERE } })
        : Response.json({ items: [] });
    },
  }));
}, 60_000);

afterAll(async () => {
  await miniflare?.dispose();
});

async function call(optedOut: boolean, status: number) {
  seen = [];
  const response = await miniflare.dispatchFetch("https://worker.test/", {
    method: "POST",
    body: JSON.stringify({ optedOut, status }),
  });
  return { result: await response.json(), seen };
}

describe("platform privacy options in workerd", () => {
  it("delivers opted-out and normal calls; only the opted-out one sends DNT", async () => {
    for (const optedOut of [true, false]) {
      const { result, seen } = await call(optedOut, 200);
      expect(result).toEqual({ ok: true });
      expect(seen.map((request) => request.dnt)).toEqual([
        optedOut ? "1" : null,
      ]);
    }
  });

  it("never follows a redirect for an opted-out caller", async () => {
    const statuses = [301, 302, 303, 307, 308];
    await checkProperty(
      async (draw) => {
        const status = draw.pick(statuses);
        const { result, seen } = await call(true, status);
        if ((result as { ok: boolean }).ok) return "the redirect succeeded";
        if ((result as { status: number }).status !== status) {
          return `expected the ${status} itself, got ${JSON.stringify(result)}`;
        }
        if (seen.length !== 1 || seen[0].url === ELSEWHERE) {
          return `followed: ${JSON.stringify(seen)}`;
        }
      },
      { everyCase: true, maxCases: statuses.length }
    );
  });
});
