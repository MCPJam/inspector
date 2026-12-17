/**
 * Serves the trace context fixture on localhost for a QA run, logging each
 * `tools/call`'s `traceparent` as it arrives (a stopped turn never gets the
 * answer). Usage: `npx tsx sdk/tests/support/serve-trace-context-fixture.ts
 * [port]`; the URL is `http://127.0.0.1:<port>/mcp`.
 */
import http from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createTraceContextFixtureHandler } from "./trace-context-fixture.js";

const port = Number(process.argv[2] ?? 3917);
const handler = createTraceContextFixtureHandler({
  onCall: ({ tool, meta, envelopeKeys }) =>
    process.stdout.write(
      `${JSON.stringify({
        at: new Date().toISOString(),
        tool,
        traceparent: meta.traceparent ?? null,
        metaKeys: Object.keys(meta).sort(),
        envelopeKeys,
      })}\n`
    ),
});
http
  .createServer(toNodeHandler(handler))
  .listen(port, "127.0.0.1", () =>
    process.stdout.write(`listening http://127.0.0.1:${port}/mcp\n`)
  );
