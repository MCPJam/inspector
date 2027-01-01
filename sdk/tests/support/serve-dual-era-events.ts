/**
 * Keeps the dual-era fixture's Events server running, for QA of the Events
 * rule checks with the CLI or the Inspector:
 *
 *   node --import tsx sdk/tests/support/serve-dual-era-events.ts [port]
 *
 * It prints one JSON line and runs until it is stopped. Every switch
 * (`dual-era-events-switches.ts`) is a query on `url`, for example
 * `<url>?eventsCaller=trusted`, and each such URL has its own state.
 *
 * Webhook deliveries need an https receiver. The server mints a throwaway
 * certificate for 127.0.0.1 and trusts only that one, so start the receiver
 * with it: `mcpjam events conformance … --tls-cert <tlsCert> --tls-key <tlsKey>`.
 * GET /state, POST /reset, and POST /emit take the same switches as /mcp.
 * With EVENTS_QA_HOSTED=1, set PORT, EVENTS_QA_TOKEN (Bearer), and the exact
 * HTTPS EVENTS_QA_RECEIVER_BASE including the trailing slash. Without a base,
 * all hosted callbacks are denied. For events-8, POST /probe first and use
 * the returned temporary path with the same query instead of /mcp.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  FIXTURE_SWITCHES,
  FIXTURE_TIMINGS,
} from "./dual-era-events-switches.js";
import {
  createEventsQaServer,
  receiverFetch,
} from "./dual-era-events-server.js";

async function localReceiver() {
  const { mintTestCertificate, trustingFetch } =
    await import("./events-tls.js");
  const { EVENTS_QA_TLS_CERT: cert, EVENTS_QA_TLS_KEY: key } = process.env;
  if (cert && key) {
    const send = trustingFetch({
      cert: readFileSync(cert, "utf8"),
      key: readFileSync(key, "utf8"),
    });
    return {
      deliveryFetch: receiverFetch("local", send),
      files: { tlsCert: cert, tlsKey: key },
    };
  }
  const certificate = mintTestCertificate();
  const dir = mkdtempSync(join(tmpdir(), "mcpjam-dual-era-events-"));
  const tlsCert = join(dir, "cert.pem");
  const tlsKey = join(dir, "key.pem");
  writeFileSync(tlsCert, certificate.cert);
  writeFileSync(tlsKey, certificate.key, { mode: 0o600 });
  return {
    deliveryFetch: receiverFetch("local", trustingFetch(certificate)),
    files: { tlsCert, tlsKey },
  };
}

function hostedReceiver() {
  const base = process.env.EVENTS_QA_RECEIVER_BASE;
  const url = base ? new URL(base) : undefined;
  if (
    url &&
    (url.protocol !== "https:" ||
      !url.pathname.endsWith("/") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash)
  ) {
    throw new Error("Expected an HTTPS receiver base ending in /");
  }
  return { deliveryFetch: receiverFetch(url), files: {} };
}

const hosted = process.env.EVENTS_QA_HOSTED === "1";
const receiver = hosted ? hostedReceiver() : await localReceiver();
const app = createEventsQaServer(
  receiver.deliveryFetch,
  hosted ? { token: process.env.EVENTS_QA_TOKEN } : undefined
);
const server = http.createServer(toNodeHandler(app));
const port = Number(hosted ? process.env.PORT : (process.argv[2] ?? 0));
await new Promise<void>((resolve) =>
  server.listen(port, hosted ? "0.0.0.0" : "127.0.0.1", resolve)
);
server.on("close", app.close);

console.log(
  JSON.stringify({
    ...(hosted
      ? { hosted }
      : {
          url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
        }),
    switches: FIXTURE_SWITCHES,
    timings: FIXTURE_TIMINGS,
    ...receiver.files,
  })
);
