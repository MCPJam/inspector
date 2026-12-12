import { beforeEach, describe, expect, it, vi } from "vitest";

const toastWarning = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { warning: toastWarning } }));

import {
  findHttpUrlGroups,
  showHttpUrlToast,
  showHttpUrlToastForFlow,
} from "../http-url-toast";

const HTTP_SERVER = {
  serverUrl: "http://localhost:3000/mcp",
  resourceMetadataUrl:
    "http://localhost:3000/.well-known/oauth-protected-resource/mcp",
  resource: "http://localhost:3000/mcp",
};
const HTTPS_SERVER = {
  serverUrl: "https://mcp.example.com/mcp",
  resource: "https://mcp.example.com/mcp",
};
const HTTP_AUTH_SERVER = {
  issuer: "http://localhost:3000",
  authorization_endpoint: "http://localhost:3000/authorize",
  token_endpoint: "http://localhost:3000/token",
};
const HTTPS_AUTH_SERVER = {
  issuer: "https://auth.example.com",
  authorization_endpoint: "https://auth.example.com/authorize",
  token_endpoint: "https://auth.example.com/token",
};

describe("http URL toast", () => {
  beforeEach(() => {
    sessionStorage.clear();
    toastWarning.mockClear();
  });

  it("names nothing when every URL uses https", () => {
    expect(
      findHttpUrlGroups({
        ...HTTPS_SERVER,
        authorizationServerMetadata: HTTPS_AUTH_SERVER,
      }),
    ).toEqual([]);
    expect(
      showHttpUrlToast({
        ...HTTPS_SERVER,
        authorizationServerMetadata: HTTPS_AUTH_SERVER,
      }),
    ).toBe(false);
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("names the server and the auth server when they use http", () => {
    expect(
      findHttpUrlGroups({
        ...HTTP_SERVER,
        authorizationServerMetadata: HTTP_AUTH_SERVER,
      }),
    ).toEqual(["server", "authServer"]);
    expect(
      findHttpUrlGroups({
        ...HTTPS_SERVER,
        authorizationServerMetadata: HTTP_AUTH_SERVER,
      }),
    ).toEqual(["authServer"]);
  });

  it("names the auth server when only its metadata URL uses http", () => {
    // The issuer is the auth server's address, so it is http too. Every
    // endpoint it lists is https.
    const metadata = {
      ...HTTPS_AUTH_SERVER,
      issuer: "http://auth.example.com",
      response_types_supported: ["code"],
    };
    expect(
      findHttpUrlGroups({
        ...HTTPS_SERVER,
        authorizationServerMetadata: metadata,
      }),
    ).toEqual([]);

    // Connect reads the address from its saved flow, as the Debugger does.
    expect(
      showHttpUrlToastForFlow(HTTPS_SERVER.serverUrl, {
        resourceMetadata: { resource: HTTPS_SERVER.resource },
        authorizationServerUrl: "http://auth.example.com",
        authorizationServerMetadata: metadata,
      }),
    ).toBe(true);
    expect(toastWarning.mock.calls[0]?.[1]).toMatchObject({
      description: expect.stringMatching(/^The server's sign-in server/),
    });
  });

  it("shows once per tab, not again for the same server", () => {
    expect(showHttpUrlToast(HTTP_SERVER)).toBe(true);
    expect(showHttpUrlToast(HTTP_SERVER)).toBe(false);

    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith(
      "This server uses http. MCP requires https for OAuth.",
      {
        id: "oauth-http-url",
        description:
          "The server address uses http. Serve it over https before other people use this server.",
      },
    );
  });

  it("shows again, under the same id, when the auth server turns out to use http too", () => {
    showHttpUrlToast(HTTP_SERVER);
    expect(
      showHttpUrlToast({
        ...HTTP_SERVER,
        authorizationServerMetadata: HTTP_AUTH_SERVER,
      }),
    ).toBe(true);

    expect(toastWarning).toHaveBeenCalledTimes(2);
    expect(toastWarning.mock.calls[1]?.[1]).toEqual({
      id: "oauth-http-url",
      description:
        "The server address and its sign-in server use http. Serve both over https before other people use this server.",
    });
  });

  it("still shows when the tab's storage throws", () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    try {
      expect(
        showHttpUrlToast({
          ...HTTPS_SERVER,
          authorizationServerMetadata: HTTP_AUTH_SERVER,
        }),
      ).toBe(true);
      expect(toastWarning.mock.calls[0]?.[1]).toMatchObject({
        description: expect.stringMatching(/^The server's sign-in server/),
      });
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });
});
