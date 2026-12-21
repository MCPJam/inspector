import { describe, expect, it, vi } from "vitest";

// A build shipped to users: its release build stamped the time it ran.
vi.mock("@/generated/mcpjam-web-deployed-at", () => ({
  MCPJAM_WEB_DEPLOYED_AT: 1_766_318_400_000,
}));

import { CLIENT_PAGE_VERSION } from "@/shared/client-page-version";
import { CLIENT_APP_PAGE_STAMP, clientAppBuild } from "../client-page-stamp";

describe("the client app's client page stamp", () => {
  it("names a build shipped to users by its release and the time it ran", () => {
    // The test build's release is `test` on the `local` surface.
    expect(CLIENT_APP_PAGE_STAMP).toEqual({
      version: CLIENT_PAGE_VERSION,
      bundle: "test+local@1766318400000",
    });
  });

  it("keeps two deploys of one release apart", () => {
    expect(clientAppBuild(1_766_318_400_000)).not.toBe(
      clientAppBuild(1_766_404_800_000),
    );
  });

  it("names a build shipped to no one by its release alone", () => {
    expect(clientAppBuild(null)).toBe("test+local");
  });
});
