import { describe, expect, it } from "vitest";
import {
  describeAgentConnectionError,
  isAgentConnectionError,
} from "../connection-error";

describe("isAgentConnectionError", () => {
  it.each([
    "fetch failed",
    "terminated",
    "Failed to fetch",
    "network error",
    "Load failed",
    "NetworkError when attempting to fetch resource.",
    JSON.stringify({ code: "INTERNAL_ERROR", message: "fetch failed" }),
  ])("matches %s", (message) => {
    expect(isAgentConnectionError(new Error(message))).toBe(true);
  });

  it.each([
    undefined,
    new Error("Boom"),
    new Error("Failed to fetch chat transcript (500)"),
    new Error(JSON.stringify({ code: "guest_input_too_large" })),
  ])("ignores %s", (error) => {
    expect(isAgentConnectionError(error)).toBe(false);
  });
});

describe("describeAgentConnectionError", () => {
  it("keeps only the transport text, not the route body", () => {
    const body = JSON.stringify({
      code: "INTERNAL_ERROR",
      message: "fetch failed",
      details: { url: "https://internal.example/path?token=secret" },
    });
    const card = describeAgentConnectionError(new Error(body), true);
    expect(card.rawMessage).toBe("fetch failed");
  });
});
