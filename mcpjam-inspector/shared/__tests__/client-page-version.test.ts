import { describe, expect, it } from "vitest";
import {
  CLIENT_PAGE_CAPABILITY,
  CLIENT_PAGE_VERSION,
  clientPageVersionOf,
} from "../client-page-version";

describe("clientPageVersionOf", () => {
  it("reads back the version a run on the client page records", () => {
    expect(
      clientPageVersionOf(["harness-execution", CLIENT_PAGE_CAPABILITY]),
    ).toBe(CLIENT_PAGE_VERSION);
    expect(clientPageVersionOf(["client-page:7"])).toBe("7");
  });

  it("reads a run with no record as today's page", () => {
    expect(clientPageVersionOf(undefined)).toBeNull();
    expect(clientPageVersionOf([])).toBeNull();
    expect(
      clientPageVersionOf(["harness-execution", "local-harness:claude-code"]),
    ).toBeNull();
    // A record with no version names no page.
    expect(clientPageVersionOf(["client-page:"])).toBeNull();
  });
});
