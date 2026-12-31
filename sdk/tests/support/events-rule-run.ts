/**
 * Runs Events rule checks against the dual-era fixture, the way the CLI and
 * the Inspector do: a real `MCPClientManager` over HTTP, one switch URL, and
 * the local webhook receiver.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { isMissingInputCheck } from "../../src/conformance-input.js";
import { BETA_PROFILE_ID } from "../../src/events/profiles.js";
import {
  startEventsConformanceReceiver,
  type EventsConformanceReceiver,
} from "../../src/events-conformance/receiver.js";
import { runEventsRuleConformance } from "../../src/events-conformance/rule-runner.js";
import type { EventsRuleCheck } from "../../src/events-conformance/rules/types.js";
import type { EventsConformanceConfig } from "../../src/events-conformance/runner.js";
import type { EventsCheckResult } from "../../src/events-conformance/types.js";
import {
  MCPClientManager,
  type HttpServerConfig,
} from "../../src/mcp-client-manager/index.js";
import { recordingFetch, type WireRequest } from "../client-rules/harness.js";
import {
  FixtureEventsHub,
  type FixtureEventsOptions,
} from "./dual-era-events.js";
import { createFixtureHandler } from "./dual-era-fixture.js";
import { mintTestCertificate, trustingFetch } from "./events-tls.js";

export interface RuleRunOptions {
  /** The switch URL's query, for example `?off=events`. */
  query?: string;
  /** The checks to run in place of the registered ones. */
  checks?: readonly EventsRuleCheck[];
  protocolVersion?: "2026-07-28" | "2025-11-25";
  /** Send this bearer token. The fixture takes any, so it only marks a login. */
  accessToken?: string;
  /** More settings of the client's connection. */
  connection?: Partial<HttpServerConfig>;
  /** Run with no webhook receiver. */
  withoutReceiver?: boolean;
  config?: Partial<EventsConformanceConfig>;
  events?: FixtureEventsOptions;
  /** Collects every request the client sends, as it goes on the wire. */
  sent?: WireRequest[];
}

interface FixtureRun {
  manager: MCPClientManager;
  serverId: string;
  receiver: EventsConformanceReceiver | undefined;
}

const certificate = mintTestCertificate();

/** How the fixture's webhooks reach the run's receiver. */
export const deliverToReceiver = trustingFetch(certificate);

/** The fixture with some requests answered by hand: undefined leaves one to it. */
export function answering(
  answer: (request: {
    method?: string;
    params?: Record<string, unknown>;
  }) => { result: object } | { error: object } | undefined
): Partial<HttpServerConfig> {
  return {
    baseFetch: async (input, init) => {
      const request = JSON.parse(String(init?.body ?? "{}"));
      const mine = answer(request);
      return mine
        ? Response.json({ jsonrpc: "2.0", id: request.id, ...mine })
        : fetch(input, init);
    },
  };
}

/** Connect MCPJam's client to a fresh fixture, and take both down after `use`. */
export async function withEventsFixture<T>(
  options: Omit<RuleRunOptions, "checks" | "config">,
  use: (run: FixtureRun) => Promise<T>
): Promise<T> {
  const hub = new FixtureEventsHub({
    deliveryFetch: deliverToReceiver,
    ...options.events,
  });
  const server = http.createServer(
    toNodeHandler(createFixtureHandler({ events: hub }))
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const receiver = options.withoutReceiver
    ? undefined
    : await startEventsConformanceReceiver({ tls: certificate });
  // Named, as in the CLI: without a name each connection sends its own id.
  const manager = new MCPClientManager({}, { defaultClientName: "mcpjam" });
  try {
    await manager.connectToServer("fixture", {
      url: `http://127.0.0.1:${port}/mcp${options.query ?? ""}`,
      mcpProtocolVersion: options.protocolVersion ?? "2026-07-28",
      timeout: 10_000,
      ...(options.accessToken ? { accessToken: options.accessToken } : {}),
      ...(options.sent
        ? { baseFetch: recordingFetch(fetch, options.sent, () => "client") }
        : {}),
      ...options.connection,
    });
    return await use({ manager, serverId: "fixture", receiver });
  } finally {
    await manager.disconnectAllServers();
    await receiver?.close();
    hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export function runRulesOnFixture({
  checks,
  config,
  ...options
}: RuleRunOptions = {}) {
  return withEventsFixture(options, ({ manager, serverId, receiver }) =>
    runEventsRuleConformance(
      {
        manager,
        serverId,
        profile: BETA_PROFILE_ID,
        // These tests are about the checks, so none is held back. The tests of
        // the switch turn it off themselves.
        pushAndShoulds: true,
        ...(receiver ? { receiver } : {}),
        ...config,
      },
      checks
    )
  );
}

/**
 * The rubric's word for a result: a run that showed nothing is a Warning,
 * unless it only lacked setup, like a login or a webhook receiver.
 */
export function rubricStatus(
  check: EventsCheckResult
): "Pass" | "Fail" | "Skip" | "Warning" {
  if (check.status === "passed") return "Pass";
  if (check.status === "failed") return "Fail";
  return check.skipReason === "not-applicable" || isMissingInputCheck(check)
    ? "Skip"
    : "Warning";
}
