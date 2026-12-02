/**
 * The two MCPJam endpoints every eval run calls: start-run once per run and
 * pay-iteration once per iteration. Point the driver at it with
 * `MCPJAM_BASE_URL` and an `sk_` key in `MCPJAM_API_KEY`.
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

export async function startFakeMcpjam() {
  const calls = { startRuns: 0, payments: 0, other: [] as string[] };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      if (req.method === "GET" && req.url === "/__calls") {
        json(200, calls);
        return;
      }
      const project =
        /\/projects\/([^/]+)\//.exec(req.url ?? "")?.[1] ?? "default";
      if (req.url?.endsWith("/eval-ingest/start-run")) {
        calls.startRuns += 1;
        json(200, {
          ok: true,
          runStartId: parsed.runStartId,
          organizationId: "fixture-org",
          projectId: decodeURIComponent(project),
        });
        return;
      }
      if (req.url?.endsWith("/eval-ingest/pay-iteration")) {
        calls.payments += 1;
        json(200, {
          ok: true,
          runStartId: parsed.runStartId,
          iterationKey: parsed.iterationKey,
          paymentId: `pay_${randomUUID()}`,
          billableSteps: parsed.billableSteps,
        });
        return;
      }
      calls.other.push(`${req.method} ${req.url}`);
      json(404, { ok: false, error: "Not served by the fixture" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
