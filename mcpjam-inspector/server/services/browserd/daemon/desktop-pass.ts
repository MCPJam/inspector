import { createPublicKey, verify } from "node:crypto";
import type { ServerResponse } from "node:http";

export function disconnectAtExpiry(res: ServerResponse) {
  return (expiresAt: number) => {
    const timer = setTimeout(() => res.destroy(), Math.max(0, expiresAt - Date.now()));
    res.once("close", () => clearTimeout(timer));
  };
}

export type Credential =
  | string
  | ((pass: string, path: string) => number | false);

function scopeFor(path: string) {
  switch (path) {
    case "/v1/status":
      return "status";
    case "/v1/lifecycle":
      return "lifecycle";
    case "/v1/vnc":
      return "vnc";
    case "/v1/frames":
      return "stream";
    case "/v1/commands":
    case "/v1/lease":
    case "/v1/policy":
    case "/v1/record":
    case "/v1/profile/export":
    case "/v1/input":
    case "/v1/trace":
    case "/v1/artifact":
    case "/v1/state":
    case "/v1/pane-command":
    case "/v1/viewport":
    case "/v1/preview":
      return "cdp";
    default:
      return null;
  }
}

export function desktopVerifier(env: NodeJS.ProcessEnv) {
  const pem = env.MCPJAM_BROWSERD_PUBLIC_KEY;
  if (pem === undefined) return;
  const name = env.MCPJAM_DESKTOP_NAME?.trim();
  const uid = env.MCPJAM_DESKTOP_UID?.trim();
  if (!name || !uid || !pem.trim().startsWith("-----BEGIN PUBLIC KEY-----"))
    throw new Error("Expected a desktop identity and pinned public key");
  const key = createPublicKey(pem);
  if (
    key.asymmetricKeyType !== "rsa" ||
    (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    throw new Error("Expected an RSA public key of at least 2048 bits");

  return (pass: string, path: string): number | false => {
    const scope = scopeFor(path);
    if (!scope || pass.length > 4096 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(pass))
      return false;
    const [header, payload, signature] = pass.split(".");
    try {
      if (
        !verify(
          "RSA-SHA256",
          Buffer.from(header + "." + payload),
          key,
          Buffer.from(signature, "base64url"),
        )
      )
        return false;
      const h = JSON.parse(Buffer.from(header, "base64url").toString());
      const p = JSON.parse(Buffer.from(payload, "base64url").toString());
      const now = Math.floor(Date.now() / 1000);
      const skew = 5;
      const valid =
        h.alg === "RS256" &&
        h.kid === "desktop-access-1" &&
        h.crit === undefined &&
        p.iss === "mcpjam:desktop-access" &&
        p.aud === name + ":" + uid &&
        p.scope === scope &&
        typeof p.jti === "string" &&
        p.jti.trim().length > 0 &&
        Number.isSafeInteger(p.iat) &&
        Number.isSafeInteger(p.exp) &&
        p.iat <= now + skew &&
        p.exp > now - skew &&
        p.exp > p.iat &&
        p.exp - p.iat <= 300 &&
        (p.nbf === undefined ||
          (Number.isSafeInteger(p.nbf) && p.nbf <= now + skew));
      return valid ? p.exp * 1000 : false;
    } catch {
      return false;
    }
  };
}
