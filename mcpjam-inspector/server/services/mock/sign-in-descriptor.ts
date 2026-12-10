/**
 * How each mock asks for sign-in, kept for 30 s per mock, so unauthenticated
 * requests to the door and the issuer do not each cost a backend call. A flag
 * turned off, or a version saved, reaches them within the 30 s. A refusal is
 * kept; an answer saying the backend could not be asked is not.
 */
import { mockAuthUrls, readMockAuth, type MockAuthSettings, type MockAuthUrls } from "@mcpjam/sdk/mocks";
import { mockServerBaseUrl } from "./address.js";
import { fetchSignInDescriptor, resolveAnonymous, type MockSignInDescriptor } from "./auth-backend.js";
import { MockRefusal } from "./refusal.js";

const TTL_MS = 30_000;
const MAX_ENTRIES = 5_000;

function ttlCache<T>(load: (mockId: string) => Promise<T>) {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  const get = (mockId: string): Promise<T> => {
    const kept = entries.get(mockId);
    if (kept && Date.now() - kept.at < TTL_MS) return kept.value;
    if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
    const value = load(mockId);
    entries.set(mockId, { at: Date.now(), value });
    value.catch((error: unknown) => {
      if (!(error instanceof MockRefusal) || error.kind === "unavailable") entries.delete(mockId);
    });
    return value;
  };
  return { get, clear: () => entries.clear() };
}

const descriptors = ttlCache(fetchSignInDescriptor);
const anonymous = ttlCache(resolveAnonymous);

/** The unauthenticated descriptor, for the well-known documents; undefined for no such mock. */
export const signInDescriptor = descriptors.get;
/** The anonymous door's answer, for a request with no bearer. */
export const anonymousSignIn = anonymous.get;

export function resetSignInDescriptorsForTests(): void {
  descriptors.clear();
  anonymous.clear();
}

/** The mock's sign-in addresses on this Inspector, or undefined when it configures no public URL. */
export function mockSignInUrls(mockId: string): MockAuthUrls | undefined {
  const origin = mockServerBaseUrl();
  return origin ? mockAuthUrls(origin, mockId) : undefined;
}

/** Settings enough for the metadata documents and the door's on-connect answer. */
export function descriptorSettings(descriptor: Extract<MockSignInDescriptor, { signIn: true }>): MockAuthSettings {
  const { ask, challenge, scopes, baseScopes, registration, refreshTokens, faults } = descriptor;
  const settings = readMockAuth({
    auth: {
      ask,
      challenge,
      scopes: scopes.map((name) => ({ name, description: name })),
      baseScopes,
      registration,
      tokens: { refreshTokens },
      faults,
    },
  });
  if (!settings) throw new Error("A sign-in descriptor read as no sign-in.");
  return settings;
}
