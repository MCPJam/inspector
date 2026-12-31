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
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { FixtureEventsHub } from "./dual-era-events.js";
import { FIXTURE_SWITCHES } from "./dual-era-events-switches.js";
import { createFixtureHandler } from "./dual-era-fixture.js";
import { mintTestCertificate, trustingFetch } from "./events-tls.js";

const certificate = mintTestCertificate();
const dir = mkdtempSync(join(tmpdir(), "mcpjam-dual-era-events-"));
const tlsCert = join(dir, "cert.pem");
const tlsKey = join(dir, "key.pem");
writeFileSync(tlsCert, certificate.cert);
writeFileSync(tlsKey, certificate.key, { mode: 0o600 });

const hub = new FixtureEventsHub({ deliveryFetch: trustingFetch(certificate) });
const server = http.createServer(
  toNodeHandler(createFixtureHandler({ events: hub }))
);
const port = Number(process.argv[2] ?? 0);
await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

console.log(
  JSON.stringify({
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    switches: FIXTURE_SWITCHES,
    tlsCert,
    tlsKey,
  })
);
