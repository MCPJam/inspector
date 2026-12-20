export const INVALID_AUTHORIZATION_URL =
  "Sign-in stopped. Set the authorization URL in the server's OAuth metadata to an HTTP or HTTPS address, then try again.";

export function isWebUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

export function requireWebAuthorizationUrl(raw: string): void {
  if (!isWebUrl(raw)) throw new Error(INVALID_AUTHORIZATION_URL);
}
