import { vi } from "vitest";

// These suites exercise gateway-side WorkOS validation against a backend
// that predates POST /web/token-exchange.
vi.mock("../../services/token-exchange.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/token-exchange.js")>()),
  exchangeApiKey: async () => ({ kind: "unsupported" }),
}));
