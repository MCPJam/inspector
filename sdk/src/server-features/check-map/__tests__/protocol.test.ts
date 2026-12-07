import { describe, expect, it } from "vitest";
import { checksForFeature, featuresForCheck } from "../index.js";

describe("protocol check map", () => {
  // Audit-36 grades the "Custom URI Schemes" rule. The catalog's "Resource URI
  // schemes" row owns it, so a bad scheme must not mark resources/list failed.
  it("maps Resource URI Scheme to the URI schemes feature", () => {
    const ref = "protocol:resource-custom-uri-scheme-rfc3986";
    expect(featuresForCheck(ref)).toEqual(["resources.uri-schemes"]);
    expect(checksForFeature("resources.uri-schemes")).toContain(ref);
    expect(checksForFeature("resources.list")).not.toContain(ref);
  });
});
