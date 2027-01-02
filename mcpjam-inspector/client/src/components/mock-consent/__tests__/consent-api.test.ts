import { describe, expect, it } from "vitest";
import { httpUrl, readRefusal } from "../consent-api";

describe("readRefusal", () => {
  it("reads a known reason from the error envelope's details", () => {
    const details = { reason: "browser_mismatch", clientName: "Claude" };
    expect(
      readRefusal(403, { code: "FORBIDDEN", message: "x", details }),
    ).toEqual(details);
  });

  it("reads a 401 with no reason as a sign-in request", () => {
    expect(readRefusal(401, { code: "UNAUTHORIZED" })).toEqual({
      reason: "sign_in_required",
    });
  });

  it("leaves unknown reasons and other failures to the retry path", () => {
    expect(
      readRefusal(403, { details: { reason: "something_new" } }),
    ).toBeNull();
    expect(readRefusal(500, null)).toBeNull();
  });
});

describe("httpUrl", () => {
  it("accepts only http and https addresses", () => {
    expect(
      httpUrl("https://claude.ai/api/mcp/auth_callback?code=c")?.host,
    ).toBe("claude.ai");
    expect(httpUrl("http://127.0.0.1:33418/callback")).not.toBeNull();
    expect(httpUrl("javascript:alert(1)")).toBeNull();
    expect(httpUrl("not a url")).toBeNull();
    expect(httpUrl(42)).toBeNull();
  });
});
