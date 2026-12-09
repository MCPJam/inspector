import { describe, expect, it } from "vitest";
import {
  decideTokenExchangeRoute,
  isCloudOAuthEndpoint,
} from "../token-exchange-route";

describe("decideTokenExchangeRoute", () => {
  it("always exchanges on the backend in hosted mode", () => {
    expect(
      decideTokenExchangeRoute({
        hosted: true,
        usesSavedSecret: false,
        backendCanExchange: false,
      })
    ).toBe("backend");
  });

  it("keeps local flows without a saved secret in the browser", () => {
    expect(
      decideTokenExchangeRoute({
        hosted: false,
        usesSavedSecret: false,
        backendCanExchange: true,
      })
    ).toBe("browser");
  });

  it("uses the backend for a saved secret whenever it can, even for the creator", () => {
    expect(
      decideTokenExchangeRoute({
        hosted: false,
        usesSavedSecret: true,
        backendCanExchange: true,
        canReadSavedSecret: true,
      })
    ).toBe("backend");
  });

  it("falls back to the browser when the user may read the secret", () => {
    expect(
      decideTokenExchangeRoute({
        hosted: false,
        usesSavedSecret: true,
        backendCanExchange: false,
        canReadSavedSecret: true,
      })
    ).toBe("browser");
  });

  it("blocks when neither the backend nor the user can use the secret", () => {
    expect(
      decideTokenExchangeRoute({
        hosted: false,
        usesSavedSecret: true,
        backendCanExchange: false,
        canReadSavedSecret: false,
      })
    ).toBe("blocked");
  });
});

describe("isCloudOAuthEndpoint", () => {
  it.each([
    "https://app.asana.com/-/oauth_token",
    "https://auth.example.com/token",
    "https://auth.example.com./token",
    "https://[2001:4860:4860::8888]/token",
  ])("accepts %s", (url) => {
    expect(isCloudOAuthEndpoint(url)).toBe(true);
  });

  it.each([
    "http://auth.example.com/token",
    "https://localhost:8443/token",
    "https://127.0.0.1:8443/realms/dev/protocol/openid-connect/token",
    "https://[::1]:8443/token",
    "https://10.0.0.5/token",
    "https://192.168.1.20/token",
    "https://100.64.0.5/token",
    "https://[::ffff:100.64.0.5]/token",
    "https://keycloak:8443/token",
    "https://host.docker.internal:8443/token",
    "https://auth.local/token",
    "not a url",
  ])("refuses %s", (url) => {
    expect(isCloudOAuthEndpoint(url)).toBe(false);
  });
});
