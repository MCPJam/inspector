import { createPublicKey, verify } from "node:crypto";

// Stamped in the staging upload only, never read from a client or runtime override.
export const stagingBuild = { sha: "", verifier: "" };

export function verifiedStagingAttempt(proof: string): string | undefined {
  const { sha, verifier } = stagingBuild;
  if (
    process.env.VITE_ENVIRONMENT !== "staging" ||
    process.env.MCPJAM_INSPECTOR_PUBLIC_URL !== "https://staging.mcpjam.com" ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    !/^[A-Za-z0-9+/]{59}=$/.test(verifier)
  )
    return;
  const match = /^([1-9]\d{0,19}:[1-9]\d{0,5}):(\d{13}):([\w-]{86})$/.exec(
    proof,
  );
  if (!match) return;
  const [, attempt, issued, signature] = match;
  const age = Date.now() - Number(issued);
  if (age < -30_000 || age > 120_000) return;
  const key = createPublicKey({
    key: Buffer.from(verifier, "base64"),
    type: "spki",
    format: "der",
  });
  if (key.asymmetricKeyType !== "ed25519") return;
  const message = Buffer.from(`staging-guest:${sha}:${attempt}:${issued}`);
  return verify(null, message, key, Buffer.from(signature, "base64"))
    ? attempt
    : undefined;
}
