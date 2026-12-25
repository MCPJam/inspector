export const INVALID_SERVER_URL =
  "Enter a valid server URL starting with http:// or https://.";

export function normalizeServerUrl(input: string): string | null {
  const value = input.trim();
  if (!value || /^[\\/]/.test(value)) return null;

  // A numeric port makes localhost:3000 a host, not a custom URL scheme.
  const hasScheme = /^[a-z][a-z\d+.-]*:(?!\d+(?:[/?#]|$))/i.test(value);
  const candidate = hasScheme ? value : `https://${value}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (/^\.+$/.test(parsed.hostname)) return null;
  if (hasScheme) {
    return /^https?:\/\//i.test(value) ? value : parsed.href;
  }
  return ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
    ? `http://${value}`
    : candidate;
}
