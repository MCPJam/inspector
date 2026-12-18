import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getSelfHostedBaseUrl,
  resolveDeploymentOrigin,
} from "../deployment-origin";

afterEach(() => {
  vi.unstubAllGlobals();
  delete window.__MCP_RUNTIME_CONFIG__;
});

describe("resolveDeploymentOrigin", () => {
  it("classifies self-hosted https installs and derives apiUrl in hosted mode", () => {
    expect(
      resolveDeploymentOrigin({
        publicOrigin: null,
        windowOrigin: "https://gcp.mcpjam.com",
        hostedMode: true,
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
        hostedMode: true,
      }),
    ).toBe("https://gcp.mcpjam.com");
  });

  it("classifies self-hosted http installs without an apiUrl in hosted mode", () => {
    expect(
      resolveDeploymentOrigin({
        publicOrigin: null,
        windowOrigin: "http://mcpjam.internal:6274",
        hostedMode: true,
      }),
    ).toEqual({
      kind: "self-hosted-http",
      origin: "http://mcpjam.internal:6274",
    });
    expect(
      getSelfHostedBaseUrl({
        publicOrigin: null,
        windowOrigin: "http://mcpjam.internal:6274",
        hostedMode: true,
      }),
    ).toBe("http://mcpjam.internal:6274");
  });

  it("treats non-hosted OSS installs as local even at a LAN or public hostname", () => {
    for (const origin of [
      "http://10.0.0.5:6274",
      "https://inspector.corp.example.com",
    ]) {
      expect(
        resolveDeploymentOrigin({
          publicOrigin: origin,
          windowOrigin: origin,
          hostedMode: false,
        }),
      ).toEqual({ kind: "local" });
      expect(
        getSelfHostedBaseUrl({
          publicOrigin: origin,
          windowOrigin: origin,
          hostedMode: false,
        }),
      ).toBeUndefined();
    }
  });

  it("treats app.mcpjam.com as cloud and omits MCPJAM_BASE_URL", () => {
    expect(
      resolveDeploymentOrigin({
        publicOrigin: null,
        windowOrigin: "https://app.mcpjam.com",
        hostedMode: true,
      }),
    ).toEqual({ kind: "cloud" });
    expect(
      getSelfHostedBaseUrl({
        publicOrigin: null,
        windowOrigin: "https://app.mcpjam.com",
        hostedMode: true,
      }),
    ).toBeUndefined();
  });

  it.each([
    "http://localhost:6274",
    "https://localhost:5173",
    "http://127.0.0.1:6274",
    "http://127.0.0.2:6274",
    "http://[::1]:6274",
    "http://inspector.localhost:6274",
    "http://0.0.0.0:6274",
  ])("treats loopback %s as local and omits MCPJAM_BASE_URL", (origin) => {
    expect(
      resolveDeploymentOrigin({
        publicOrigin: null,
        windowOrigin: origin,
        hostedMode: true,
      }),
    ).toEqual({ kind: "local" });
    expect(
      getSelfHostedBaseUrl({
        publicOrigin: null,
        windowOrigin: origin,
        hostedMode: true,
      }),
    ).toBeUndefined();
  });

  it("does not misclassify DNS names starting with 127. as loopback", () => {
    expect(
      resolveDeploymentOrigin({
        publicOrigin: null,
        windowOrigin: "https://127.example.com",
        hostedMode: true,
      }),
    ).toEqual({
      kind: "self-hosted-https",
      origin: "https://127.example.com",
      apiUrl: "https://127.example.com/api/v1",
    });
  });

  it("prefers server publicOrigin from runtime config over browser origin", () => {
    window.__MCP_RUNTIME_CONFIG__ = {
      publicOrigin: "https://gcp.mcpjam.com/",
    };
    expect(
      resolveDeploymentOrigin({
        windowOrigin: "http://localhost:6274",
        hostedMode: true,
      }),
    ).toEqual({
      kind: "self-hosted-https",
      origin: "https://gcp.mcpjam.com",
      apiUrl: "https://gcp.mcpjam.com/api/v1",
    });
    expect(
      getSelfHostedBaseUrl({
        windowOrigin: "http://localhost:6274",
        hostedMode: true,
      }),
    ).toBe("https://gcp.mcpjam.com");
  });

  it("falls back to window.location.origin when server publicOrigin is unset", () => {
    window.__MCP_RUNTIME_CONFIG__ = {};
    vi.stubGlobal("location", { origin: "https://staging.example.com" });
    expect(resolveDeploymentOrigin({ hostedMode: true })).toEqual({
      kind: "self-hosted-https",
      origin: "https://staging.example.com",
      apiUrl: "https://staging.example.com/api/v1",
    });
    expect(getSelfHostedBaseUrl({ hostedMode: true })).toBe(
      "https://staging.example.com",
    );
  });
});
