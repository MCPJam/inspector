import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import evalIngest from "../eval-ingest.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(["6.4.1", "not-a-version"])(
  "keeps old CLI ingestion available despite an unapproved floor setting %s",
  async (minimum) => {
    vi.stubEnv("MCPJAM_MINIMUM_EVAL_CLI_VERSION", minimum);
    vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
    const fetcher = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetcher);
    const router = new Hono().route("/api/v1", evalIngest);
    for (const suffix of ["start-run", "report", "runs/start"]) {
      const response = await router.request(
        `/api/v1/projects/p/eval-ingest/${suffix}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer test-key",
            "user-agent": "mcpjam-cli/5.7.1",
          },
          body: JSON.stringify({ surface: "cli", clientVersion: "5.7.1" }),
        },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    }
    expect(fetcher).toHaveBeenCalledTimes(3);
  },
);
