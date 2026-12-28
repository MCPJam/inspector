import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectionSettings,
  resetOperatorSettingsForTests,
} from "../connection-settings.js";

const target = { providerComputerId: "box-a", pool: "e2b" };
const descriptor = {
  ...target,
  provider: "e2b",
  apiKey: "descriptor-key",
  apiUrl: "https://control.example.test",
  domain: "boxes.example.test",
};

beforeEach(() => {
  resetOperatorSettingsForTests();
  for (const key of ["E2B_API_KEY", "E2B_API_URL", "E2B_DOMAIN"])
    vi.stubEnv(key, undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("Computer connection settings", () => {
  it("uses one complete operator pair without inheriting a descriptor domain", () => {
    vi.stubEnv("E2B_API_KEY", "operator-key");
    vi.stubEnv("E2B_API_URL", "https://operator.example.test");
    expect(connectionSettings(descriptor, target)).toEqual({
      apiKey: "operator-key",
      apiUrl: "https://operator.example.test",
      domain: "e2b.app",
    });
  });

  it("derives the endpoint from an operator domain, not the descriptor URL", () => {
    vi.stubEnv("E2B_API_KEY", "operator-key");
    vi.stubEnv("E2B_DOMAIN", "operator.example.test");
    expect(connectionSettings(descriptor, target).apiUrl).toBe(
      "https://api.operator.example.test",
    );
  });

  it("uses the default endpoint with an operator key alone", () => {
    vi.stubEnv("E2B_API_KEY", "operator-key");
    expect(connectionSettings(descriptor, target)).toEqual({
      apiKey: "operator-key",
      apiUrl: "https://api.e2b.app",
      domain: "e2b.app",
    });
  });

  it("does not re-read operator settings during reconnect", () => {
    vi.stubEnv("E2B_API_KEY", "operator-key");
    const first = connectionSettings(descriptor, target);
    vi.stubEnv("E2B_API_URL", "https://changed.example.test");
    expect(connectionSettings(descriptor, target)).toEqual(first);
  });

  it.each(["apiUrl", "domain"])("requires %s outside E2B", (key) => {
    const other = { ...target, pool: "other" };
    expect(() =>
      connectionSettings({ ...descriptor, ...other, [key]: null }, other),
    ).toThrow("explicit");
  });

  it("keeps identical vendor IDs in different pools isolated", () => {
    vi.stubEnv("E2B_API_KEY", "operator-key");
    vi.stubEnv("E2B_API_URL", "https://operator.example.test");
    const other = { ...target, pool: "other" };
    const value = { ...descriptor, ...other };
    expect(connectionSettings(value, other)).toEqual({
      apiKey: descriptor.apiKey,
      apiUrl: descriptor.apiUrl,
      domain: descriptor.domain,
    });
    expect(() => connectionSettings(value, target)).toThrow("does not match");
    expect(() => connectionSettings({ ...value, apiKey: null }, other)).toThrow(
      "no connection key",
    );
  });

  it("rejects mismatched IDs and malformed settings without echoing secrets", () => {
    expect(() =>
      connectionSettings(
        { ...descriptor, providerComputerId: "box-b" },
        target,
      ),
    ).toThrow("does not match");
    expect(() =>
      connectionSettings({ ...descriptor, apiUrl: "invalid-secret" }, target),
    ).toThrow(/^Invalid Computer API endpoint\.$/);
  });
});