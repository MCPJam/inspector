/**
 * Runs Events rule checks against the dual-era fixture, the way the CLI and
 * the Inspector do: a real `MCPClientManager` over HTTP, one switch URL, and
 * the local webhook receiver.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { BETA_PROFILE_ID } from "../../src/events/profiles.js";
import { startEventsConformanceReceiver } from "../../src/events-conformance/receiver.js";
import { runEventsRuleConformance } from "../../src/events-conformance/rule-runner.js";
import type { EventsRuleCheck } from "../../src/events-conformance/rules/types.js";
import type { EventsConformanceConfig } from "../../src/events-conformance/runner.js";
import type { EventsCheckResult } from "../../src/events-conformance/types.js";
import { MCPClientManager } from "../../src/mcp-client-manager/index.js";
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
  /** Run with no webhook receiver. */
  withoutReceiver?: boolean;
  config?: Partial<EventsConformanceConfig>;
  events?: FixtureEventsOptions;
}

const certificate = mintTestCertificate();

export async function runRulesOnFixture(options: RuleRunOptions = {}) {
  const hub = new FixtureEventsHub({
    deliveryFetch: trustingFetch(certificate),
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
  const manager = new MCPClientManager();
  try {
    await manager.connectToServer("fixture", {
      url: `http://127.0.0.1:${port}/mcp${options.query ?? ""}`,
      mcpProtocolVersion: options.protocolVersion ?? "2026-07-28",
      timeout: 10_000,
    });
    return await runEventsRuleConformance(
      {
        manager,
        serverId: "fixture",
        profile: BETA_PROFILE_ID,
        ...(receiver ? { receiver } : {}),
        ...options.config,
      },
      options.checks
    );
  } finally {
    await manager.disconnectAllServers();
    await receiver?.close();
    hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** The rubric's word for a result: a run that showed nothing is a Warning. */
export function rubricStatus(
  check: EventsCheckResult
): "Pass" | "Fail" | "Skip" | "Warning" {
  if (check.status === "passed") return "Pass";
  if (check.status === "failed") return "Fail";
  return check.skipReason === "not-applicable" ? "Skip" : "Warning";
}
