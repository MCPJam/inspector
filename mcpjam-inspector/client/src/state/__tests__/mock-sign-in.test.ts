import { describe, expect, it } from "vitest";
import { EMPTY_OAUTH_TEST_PROFILE } from "@/lib/oauth/profile";
import type { ServerWithName } from "../app-types";
import { mockSignInAgainTarget, mockSignInTarget } from "../mock-sign-in";

const HOSTED = "https://app.mcpjam.com/api/web/mock-mcp/mock1";
const server = (url: string): ServerWithName => ({
  name: "row",
  config: { url },
  lastConnectionTime: new Date(),
  connectionStatus: "disconnected",
  retryCount: 0,
  oauthFlowProfile: { ...EMPTY_OAUTH_TEST_PROFILE, scopes: "orders:read" },
});

describe("mockSignInTarget", () => {
  it("points a mock row's sign-in at the hosted address the backend named, with no saved scopes", () => {
    const target = mockSignInTarget(
      server("https://mock.mcpjam.invalid/mock1"),
      {
        oauthRequired: true,
        oauthServerUrl: HOSTED,
      },
    );
    expect(target).toMatchObject({
      useOAuth: true,
      oauthFlowProfile: undefined,
      config: { url: HOSTED },
    });
  });

  it("reads a row's address saved as a URL, as rows from the backend carry it", () => {
    const row = server("https://mock.mcpjam.invalid/mock1");
    row.config = { url: new URL("https://mock.mcpjam.invalid/mock1") } as never;
    expect(
      mockSignInTarget(row, { oauthRequired: true, oauthServerUrl: HOSTED }),
    ).toMatchObject({ config: { url: HOSTED } });
  });

  it("leaves every other failure and server alone", () => {
    expect(
      mockSignInTarget(server("https://real.example/mcp"), {
        oauthRequired: true,
        oauthServerUrl: HOSTED,
      }),
    ).toBeUndefined();
    expect(
      mockSignInTarget(server("https://mock.mcpjam.invalid/mock1"), {
        oauthRequired: true,
      }),
    ).toBeUndefined();
    expect(
      mockSignInTarget(server("https://mock.mcpjam.invalid/mock1"), {
        oauthServerUrl: HOSTED,
      }),
    ).toBeUndefined();
  });
});

describe("mockSignInAgainTarget", () => {
  it("signs in again at the mock's hosted address on this app, with no saved scopes", () => {
    expect(
      mockSignInAgainTarget(
        server("https://mock.mcpjam.invalid/mock1"),
        "https://app.mcpjam.com/",
      ),
    ).toMatchObject({
      useOAuth: true,
      oauthFlowProfile: undefined,
      config: { url: HOSTED },
    });
    // Rows read from the backend carry the address as a URL.
    const fromBackend = server("https://mock.mcpjam.invalid/mock1");
    Object.assign(fromBackend.config, {
      url: new URL("https://mock.mcpjam.invalid/mock1"),
    });
    expect(
      mockSignInAgainTarget(fromBackend, "https://app.mcpjam.com")?.config,
    ).toMatchObject({ url: HOSTED });
    expect(
      mockSignInAgainTarget(
        server("https://real.example/mcp"),
        "https://app.mcpjam.com",
      ),
    ).toBeUndefined();
  });
});
