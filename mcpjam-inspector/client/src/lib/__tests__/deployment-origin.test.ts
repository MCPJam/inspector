import { afterEach, describe, expect, it } from "vitest";
import {
  getSelfHostedBaseUrl,
  resolveDeploymentOrigin,
} from "../deployment-origin";

afterEach(() => {
  delete window.__MCP_RUNTIME_CONFIG__;
});

describe("resolveDeploymentOrigin", () => {
  it("classifies self-hosted https installs and derives apiUrl", () => {
    expect(
      resolveDeploymentOrigin({
        publicOrigin: null,
        windowOrigin: "https://gcp.mcpjam.com",
      }),
    ).toEqual({
      kind: "self-hosted-https",
      origin: "https://gcp.mcpjam.com",
      apiUrl: "https://gcp.mcpjam.com/api/v1",
    });
    expect(
      getSelfHostedBaseUrl({
        publicOrigin: null,
        windowOrigin: "https://gcp.mcpjam.com",
      }),
    ).toBe("https://gcp.mcpjam.com");
  });

  it("classifies self-hosted http installs without an apiUrl", () => {
    expect(
      resolveDeploymentOrigin({
        publicOrigin: null,
        windowOrigin: "http://mcpjam.internal:6274",
      }),
    ).toEqual({
      kind: "self-hosted-http",
      origin: "http://mcpjam.internal:6274",
    });
    expect(
      getSelfHostedBaseUrl({
        publicOrigin: null,
        windowOrigin: "http://mcpjam.internal:6274",
      }),
    ).toBe("http://mcpjam.internal:6274");
  });

  it("treats app.mcpjam.com as cloud and omits MCPJAM_BASE_URL", () => {
    expect(
      resolveDeploymentOrigin({
        publicOrigin: null,
        windowOrigin: "https://app.mcpjam.com",
      }),
    ).toEqual({ kind: "cloud" });
    expect(
      getSelfHostedBaseUrl({
        publicOrigin: null,
        windowOrigin: "https://app.mcpjam.com",
      }),
    ).toBeUndefined();
  });

  it.each([
    "http://localhost:6274",
    "https://localhost:5173",
    "http://127.0.0.1:6274",
    "http://[::1]:6274",
    "http://inspector.localhost:6274",
    "http://0.0.0.0:6274",
  ])("treats loopback %s as local and omits MCPJAM_BASE_URL", (origin) => {
    expect(
      resolveDeploymentOrigin({ publicOrigin: null, windowOrigin: origin }),
    ).toEqual({ kind: "local" });
    expect(
      getSelfHostedBaseUrl({ publicOrigin: null, windowOrigin: origin }),
    ).toBeUndefined();
  });

  it("prefers server publicOrigin from runtime config over browser origin", () => {
    window.__MCP_RUNTIME_CONFIG__ = {
      publicOrigin: "https://gcp.mcpjam.com/",
    };
    expect(
      resolveDeploymentOrigin({ windowOrigin: "http://localhost:6274" }),
    ).toEqual({
      kind: "self-hosted-https",
      origin: "https://gcp.mcpjam.com",
      apiUrl: "https://gcp.mcpjam.com/api/v1",
    });
    expect(
      getSelfHostedBaseUrl({ windowOrigin: "http://localhost:6274" }),
    ).toBe("https://gcp.mcpjam.com");
  });

  it("falls back to browser origin when server publicOrigin is unset", () => {
    window.__MCP_RUNTIME_CONFIG__ = {};
    expect(
      resolveDeploymentOrigin({ windowOrigin: "https://staging.example.com" }),
    ).toEqual({
      kind: "self-hosted-https",
      origin: "https://staging.example.com",
      apiUrl: "https://staging.example.com/api/v1",
    });
  });
});
