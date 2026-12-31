import { checkProperty } from "@mcpjam/testing/property";
import { describe, expect, it } from "vitest";
import {
  isLocalOnlyMcpServerConfig,
  isUnsafeHostedOutboundUrl,
  runsOnThisMachine,
} from "../local-only-mcp";

describe("isLocalOnlyMcpServerConfig", () => {
  it("treats stdio configs as local-only", () => {
    expect(isLocalOnlyMcpServerConfig({ command: "npx" })).toBe(true);
  });

  it.each([
    "http://localhost:6277/mcp",
    "http://localhost./mcp",
    "http://localhost../mcp",
    "http://foo.localhost/mcp",
    "http://foo.localhost./mcp",
    "http://foo.localhost../mcp",
    "http://127.0.0.1:6277/mcp",
    "http://0.0.0.0:6277/mcp",
    "http://10.0.0.5/mcp",
    "http://172.16.0.5/mcp",
    "http://172.31.255.255/mcp",
    "http://192.168.1.5/mcp",
    "http://169.254.169.254/mcp",
    "http://metadata.goog/mcp",
    "http://metadata.google.internal../mcp",
    "http://metadata.goog../mcp",
    "http://host.docker.internal:6277/mcp",
    "http://gateway.docker.internal/mcp",
    "http://host.docker.internal./mcp",
    "http://[::1]/mcp",
    "http://[fe80::1]/mcp",
    "http://[fc00::1]/mcp",
    "http://[fd12:3456::1]/mcp",
  ])("treats private HTTP targets as local-only: %s", (url) => {
    expect(isLocalOnlyMcpServerConfig({ url })).toBe(true);
  });

  it.each([
    "https://mcp.example.com/mcp",
    "https://api.githubcopilot.com/mcp",
    "https://8.8.8.8/mcp",
    "https://[2001:db8::1]/mcp",
  ])("keeps public HTTP targets cloud-reachable: %s", (url) => {
    expect(isLocalOnlyMcpServerConfig({ url })).toBe(false);
  });

  it("does not force unknown configs to local runtime", () => {
    expect(isLocalOnlyMcpServerConfig(undefined)).toBe(false);
    expect(isLocalOnlyMcpServerConfig({})).toBe(false);
  });
});

describe("isUnsafeHostedOutboundUrl", () => {
  it("fails closed for malformed or non-http URLs", () => {
    expect(isUnsafeHostedOutboundUrl("not a url")).toBe(true);
    expect(isUnsafeHostedOutboundUrl("file:///tmp/server.sock")).toBe(true);
  });
});

describe("runsOnThisMachine", () => {
  it("knows this machine from any other, also from one on the same network", async () => {
    const report = await checkProperty(
      (draw) => {
        const where = draw.pick(["here", "network", "internet"] as const);
        const rest = `${draw.choice(255)}.${draw.choice(255)}`;
        const host = {
          here: () =>
            draw.pick([
              "localhost",
              "LocalHost.",
              "shop.localhost",
              "host.docker.internal",
              `127.${draw.choice(255)}.${rest}`,
              "0.0.0.0",
              "[::1]",
            ]),
          network: () =>
            draw.pick([
              `10.${draw.choice(255)}.${rest}`,
              `172.${16 + draw.choice(15)}.${rest}`,
              `192.168.${rest}`,
              `169.254.${rest}`,
              "[fe80::1]",
              "[fd12:3456::1]",
              "shop.local",
            ]),
          internet: () =>
            draw.pick([
              `${128 + draw.choice(40)}.${draw.choice(255)}.${rest}`,
              "shop.example",
              "localhost.example",
              "mylocalhost",
              "127.0.0.1.shop.example",
              "[2001:db8::1]",
            ]),
        }[where]();
        draw.saw(where);
        const url = `${draw.pick(["http", "https"])}://${host}:3000/mcp`;
        for (const config of [{ url }, { url: new URL(url) }]) {
          if (runsOnThisMachine(config) !== (where === "here")) {
            return `${url} was taken for ${where === "here" ? "another machine" : "this one"}`;
          }
        }
      },
      { runs: 500, seed: 1, maxMs: 1_000 },
    );
    expect(report.saw.here).toBeGreaterThan(50);
    expect(report.saw.network).toBeGreaterThan(50);
    expect(report.saw.internet).toBeGreaterThan(50);
  });

  it("holds for a command, and not for a server with no address", () => {
    expect(runsOnThisMachine({ command: "npx" })).toBe(true);
    expect(runsOnThisMachine({ url: "not a url" })).toBe(false);
    expect(runsOnThisMachine({})).toBe(false);
    expect(runsOnThisMachine(undefined)).toBe(false);
  });
});
