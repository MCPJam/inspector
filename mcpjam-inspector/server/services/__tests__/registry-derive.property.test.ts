/**
 * An organization's registry reads a server's name, version and sign-in from
 * the server itself. The server may be a stranger's and send any JSON, so each
 * detail is short text it really sent, or it is left out.
 */
import { it } from "vitest";
import { probeMcpServer, type ProbeMcpServerResult } from "@mcpjam/sdk";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { deriveRegistryEntry } from "../registry-derive.js";

/** A name as a stranger's server may send it, and what the card may show. */
const field = (draw: Draw): [unknown, string | undefined] => {
  const text = draw.pick(["x", "é ", "x".repeat(200), "x".repeat(5_000)]);
  return draw.pick([
    [text, text.trim().slice(0, 200)],
    [`\n ${text} `, text.trim().slice(0, 200)],
    ...[undefined, null, 7, "", " \n ", [text], { name: text }].map(
      (junk): [unknown, undefined] => [junk, undefined],
    ),
  ]);
};

it("shows only what a server's answer proves, whatever JSON it sends", async () => {
  await checkProperty(
    async (draw) => {
      const status = draw.pick([
        "ready",
        "oauth_required",
        "reachable",
        "error",
      ] as const);
      const [name, version, title] = [field(draw), field(draw), field(draw)];
      const serverInfo = draw.pick([
        { name: name[0], version: version[0], title: title[0], more: 1 },
        undefined,
        null,
        "example",
        7,
      ]);
      const whole = Object(serverInfo).more === 1;
      const required = draw.pick([false, true]);
      const probe: ProbeMcpServerResult = {
        url: "https://example.com/mcp/v1",
        protocolVersion: "2025-11-25",
        status,
        transport: { attempts: [] },
        initialize: draw.pick([{ serverInfo }, { serverInfo }, undefined]),
        oauth: {
          required,
          optional: false,
          registrationStrategies: draw.pick([[], ["dcr", "cimd"]]),
        },
        error: draw.pick([undefined, "why"]),
      };
      const probeServer: typeof probeMcpServer = async () => probe;
      const outcome = await deriveRegistryEntry(
        { url: "https://example.com/mcp" },
        { probeServer },
      );
      draw.note(`${JSON.stringify(probe)}: ${JSON.stringify(outcome)}`);
      if (status === "reachable" || status === "error") {
        const kind = status === "error" ? "unreachable" : "not-mcp";
        if (outcome.kind !== kind) return `${status} is ${kind}`;
        if (!outcome.detail) return "the reader is told something";
        return probe.error && outcome.detail !== probe.error
          ? "the probe's own words are kept"
          : undefined;
      }
      if (outcome.kind !== "derived") return "an MCP server gives an entry";
      const seen = (value: string | undefined) =>
        whole && probe.initialize ? value : undefined;
      const expected = {
        status,
        serverName: seen(name[1]),
        serverVersion: seen(version[1]),
        title: seen(title[1]),
        authRequired: required,
        registrationStrategies: probe.oauth.registrationStrategies,
        endpointUrl: probe.url,
      };
      if (JSON.stringify(outcome.facts) !== JSON.stringify(expected)) {
        return "a card shows short text or nothing";
      }
    },
    { runs: 5_000, seed: 20261232 },
  );
});
