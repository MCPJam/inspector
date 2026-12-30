import { describe, expect, it } from "vitest";
import {
  formatUserError,
  isNetworkFetchError,
  NETWORK_UNREACHABLE_MESSAGE,
  sanitizeUserErrorText,
} from "../user-error";

describe("user-error", () => {
  it("maps raw browser network failures to plain MCPJam copy", () => {
    expect(formatUserError(new TypeError("Failed to fetch"), "Fallback")).toBe(
      NETWORK_UNREACHABLE_MESSAGE,
    );
    expect(formatUserError("Load failed", "Fallback")).toBe(
      NETWORK_UNREACHABLE_MESSAGE,
    );
    expect(isNetworkFetchError(new Error("Failed to fetch"))).toBe(true);
  });

  it("strips [CONVEX ...] prefixes and Called by client suffixes", () => {
    expect(
      sanitizeUserErrorText(
        "[CONVEX A(orgModelConfigs:addCustom)] [Request ID: abc123] Base URL must use HTTPS\nCalled by client",
      ),
    ).toBe("Base URL must use HTTPS");
    expect(sanitizeUserErrorText("Called by client")).toBe("");
    expect(formatUserError(new Error("Called by client"), "Couldn't save.")).toBe(
      "Couldn't save.",
    );
  });

  it("preserves plain human sentences", () => {
    expect(
      formatUserError("Couldn't save the organization name. Try again.", "Fallback"),
    ).toBe("Couldn't save the organization name. Try again.");
  });
});
