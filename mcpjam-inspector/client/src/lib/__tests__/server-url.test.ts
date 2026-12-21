import { describe, expect, it } from "vitest";
import { normalizeServerUrl } from "../server-url";

describe("normalizeServerUrl", () => {
  it.each([
    [" localhost:3000/mcp ", "http://localhost:3000/mcp"],
    ["127.0.0.1:3000/mcp", "http://127.0.0.1:3000/mcp"],
    ["[::1]:3000/mcp", "http://[::1]:3000/mcp"],
    [
      "localhost.example:8443/mcp?q=1",
      "https://localhost.example:8443/mcp?q=1",
    ],
    ["foo", "https://foo"],
    ["example.com/mcp", "https://example.com/mcp"],
    ["http://example.com", "http://example.com"],
    ["https://localhost", "https://localhost"],
  ])("resolves %s", (input, expected) => {
    expect(normalizeServerUrl(input)).toBe(expected);
  });

  it.each([
    "",
    "/mcp",
    "../mcp",
    "ftp://example.com",
    "mailto:user@example.com",
  ])("rejects %s", (input) => expect(normalizeServerUrl(input)).toBeNull());
});
