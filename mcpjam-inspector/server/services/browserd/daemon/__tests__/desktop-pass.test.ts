import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it, vi } from "vitest";
import { readBrowserdConfig } from "../config";
import { BrowserdRequestHandler } from "../request-handler";
import { HandoffLease } from "../lease";

const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const { publicKey, privateKey } = pair();
const env = {
  MCPJAM_BROWSERD_PUBLIC_KEY: publicKey
    .export({ type: "spki", format: "pem" })
    .toString(),
  MCPJAM_DESKTOP_NAME: "box",
  MCPJAM_DESKTOP_UID: "a",
  MCPJAM_BROWSERD_TOKEN: "legacy",
  MCPJAM_BROWSERD_TOKEN_FILE: "unused",
};
const now = Math.floor(Date.now() / 1000);
function pass(claims = {}, header = {}, key = privateKey) {
  const input = [
    { alg: "RS256", kid: "desktop-access-1", ...header },
    {
      iss: "mcpjam:desktop-access",
      aud: "box:a",
      scope: "status",
      iat: now,
      exp: now + 300,
      jti: "unique",
      ...claims,
    },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return (
    input + "." + sign("sha256", Buffer.from(input), key).toString("base64url")
  );
}
const mint = vi.fn(() => "unexpected");
function handler(uid = "a") {
  return new BrowserdRequestHandler({
    token: readBrowserdConfig({ ...env, MCPJAM_DESKTOP_UID: uid }, mint).token,
    lease: new HandoffLease(),
    bootId: "boot",
    queue: { submit: vi.fn(), isIdle: () => true },
    driver: { health: async () => ({ ok: true }) },
  });
}
function request(browserdToken: string, path = "/v1/status") {
  return {
    method: "GET",
    path,
    browserdToken,
    authorization: undefined,
    origin: undefined,
    body: "",
  };
}
it("binds the pass to the local desktop and route", async () => {
  const a = handler();
  const status = pass();
  expect((await a.handle(request(status))).status).toBe(200);
  expect(handler("b").authorize(request(status))?.status).toBe(401);
  for (const [scope, path] of [
    ["cdp", "/v1/commands"],
    ["lifecycle", "/v1/lifecycle"],
    ["stream", "/v1/frames"],
    ["vnc", "/v1/vnc"],
  ]) {
    expect(a.authorize(request(status, path))?.status).toBe(401);
    expect(a.authorize(request(pass({ scope }), path))).toBeUndefined();
  }
  expect(
    (await a.handle(request(pass({ scope: "vnc" }), "/v1/vnc"))).body,
  ).toEqual({ ok: true, bootId: "boot", expiresAt: (now + 300) * 1000 });
  const expiry = vi.fn();
  a.authorize(request(pass({ scope: "stream" }), "/v1/frames"), expiry);
  expect(expiry).toHaveBeenCalledWith((now + 300) * 1000);
});
it("rejects invalid signatures, claims, validity windows and static tokens", () => {
  const a = handler();
  for (const value of [
    "legacy",
    "bad",
    pass({}, {}, pair().privateKey),
    pass({}, { alg: "RS512" }),
    pass({}, { kid: "other" }),
    pass({ iss: "other" }),
    pass({ aud: ["box:a"] }),
    pass({ jti: "" }),
    pass({ exp: now + 301 }),
    pass({ exp: undefined }),
    pass({ iat: now + 60 }),
    pass({ iat: now - 100, exp: now - 10 }),
  ]) {
    expect(a.authorize(request(value))?.status).toBe(401);
  }
});
it("never mints in signed mode and falls back only without a key", () => {
  expect(
    readBrowserdConfig({ ...env, MCPJAM_BROWSERD_TOKEN: undefined }, mint)
      .tokenFile,
  ).toBeUndefined();
  expect(mint).not.toHaveBeenCalled();
  expect(() =>
    readBrowserdConfig({ ...env, MCPJAM_DESKTOP_UID: "" }),
  ).toThrow();
  expect(() =>
    readBrowserdConfig({ ...env, MCPJAM_BROWSERD_PUBLIC_KEY: "" }),
  ).toThrow();
  expect(
    readBrowserdConfig({ ...env, MCPJAM_BROWSERD_PUBLIC_KEY: undefined }).token,
  ).toBe("legacy");
});
