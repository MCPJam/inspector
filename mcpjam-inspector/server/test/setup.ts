/**
 * Global test setup for server-side tests.
 *
 * Console output is suppressed locally for cleaner test output,
 * but preserved in CI for debugging failed tests.
 *
 * Set VERBOSE_TESTS=1 to see console output locally.
 */
import { vi, afterEach, beforeAll, afterAll } from "vitest";

// The default guest authority is the hosted Inspector (`app.mcpjam.com`). A
// test that reaches a guest route without stubbing `fetch` must never mint a
// real guest in production, so the default points at a name that cannot
// resolve. Tests that assert the real default delete this first.
process.env.MCPJAM_GUEST_AUTHORITY_ORIGIN ??= "https://guest-authority.invalid";

// The local-harness installer refreshes the signed revocation list before an
// install. Keep unit tests off the network: a closed loopback port fails fast,
// which the refresh treats as "offline, keep the cache". Tests that exercise
// the list inject their own fetch.
process.env.MCPJAM_LOCAL_HARNESS_REVOCATIONS_URL ??= "http://127.0.0.1:9/revocations.json";

// Tests run the real SDK conformance runners, which send a usage ping to the
// production PostHog project. Keep both SDK and Inspector opted out by
// default. Mocked positive controls explicitly clear their own switches.
process.env.MCPJAM_TELEMETRY_DISABLED = "1";
// A test can enable a mocked transport while another sender is real.
// Unit tests provide their own fixture configuration after setup.
delete process.env.AXIOM_TOKEN;
delete process.env.JAMOS_INSPECTOR_KEY;
delete process.env.SENTRY_DSN;
delete process.env.POSTHOG_KEY;

// Never create or read the developer's local replay key in unit tests.
process.env.MCPJAM_LOCAL_APP_REPLAY_SECRET = "test-model-app-replay".repeat(2);

const isCI = process.env.CI === "true";
const isVerbose = process.env.VERBOSE_TESTS === "1";
const shouldSuppressConsole = !isCI && !isVerbose;

// Store original console methods
const originalConsole = {
  log: console.log,
  debug: console.debug,
  error: console.error,
  warn: console.warn,
};

// Suppress console output during tests (only locally)
// In CI, we want to see all output for debugging failures
if (shouldSuppressConsole) {
  beforeAll(() => {
    console.log = vi.fn();
    console.debug = vi.fn();
    console.error = vi.fn();
    console.warn = vi.fn();
  });

  afterAll(() => {
    console.log = originalConsole.log;
    console.debug = originalConsole.debug;
    console.error = originalConsole.error;
    console.warn = originalConsole.warn;
  });
}

afterEach(() => {
  vi.clearAllMocks();
});
