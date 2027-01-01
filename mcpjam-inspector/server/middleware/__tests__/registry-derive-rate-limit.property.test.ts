/**
 * How many servers one person can add to their organization's registry. Drives
 * the real route. The backend's yes and the probe of the server are stand-ins.
 *
 * A network will get its own, much higher limit. That number isn't decided, so
 * no case here sends more than 60 requests in ten minutes from one network.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { checkProperty } from "@mcpjam/testing/property";
import registry from "../../routes/web/registry.js";
import { resetRegistryDeriveRateLimitForTests } from "../registry-derive-rate-limit.js";

vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  HOSTED_MODE: true,
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query = async () => ({ organizationId: "org", canAdd: true });
  },
}));
const probe = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../../services/registry-derive.js", () => ({
  EGRESS_REFUSAL_MESSAGE: "refused",
  deriveRegistryEntry: async () => {
    probe.calls++;
    return { kind: "derived", facts: {} };
  },
}));

const ALLOWANCE = 20;
const MINUTE = 60_000;
const WINDOW = 10 * MINUTE;

const app = new Hono().route("/registry", registry);

let renewals = 0;
/** A session renews its token, so one person sends many. */
function tokenOf(person: string): string {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part({ sub: person, jti: ++renewals })}.x`;
}

/** Adds one server. Only an accepted request probes it. */
async function addServer(person: string, network: string) {
  const before = probe.calls;
  const reply = await app.request("/registry/derive", {
    method: "POST",
    headers: {
      authorization: `Bearer ${tokenOf(person)}`,
      "x-real-ip": network,
    },
    body: JSON.stringify({ url: "https://example.com/mcp", projectId: "p" }),
  });
  return { reply, accepted: probe.calls > before };
}

beforeAll(() => {
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
beforeEach(() => {
  resetRegistryDeriveRateLimitForTests();
  renewals = 0;
});

const checkAllowance = (networkOf: Record<string, string>) =>
  checkProperty(
    async (draw) => {
      resetRegistryDeriveRateLimitForTests();
      const people = Object.keys(networkOf).map((name) => ({
        name,
        added: [] as number[],
      }));
      const steps = draw.many(8, () => ({
        person: draw.pick(people),
        servers: draw.pick([1, ALLOWANCE - 1, ALLOWANCE + 1]),
        thenWaits: draw.pick([0, 1, 9, 10]) * MINUTE,
      }));
      for (const { person, servers, thenWaits } of steps) {
        draw.note(
          `${person.name} adds ${servers}, then ${thenWaits / MINUTE} minutes pass`,
        );
        for (let i = 0; i < servers; i++) {
          const now = Date.now();
          const { accepted } = await addServer(
            person.name,
            networkOf[person.name]!,
          );
          if (accepted) {
            person.added.push(now);
            if (person.added.filter((at) => at === now).length > ALLOWANCE)
              return "nobody adds more than their allowance at once";
            continue;
          }
          draw.saw("refused");
          if (person.added.filter((at) => at > now - WINDOW).length < ALLOWANCE)
            return "nobody is refused before their own allowance is used up";
        }
        vi.advanceTimersByTime(thenWaits);
      }
    },
    { runs: 300, seed: 1 },
  );

it("gives each person their allowance when they have a network each", async () => {
  const report = await checkAllowance({ Ana: "192.0.2.1", Ben: "192.0.2.2" });
  expect(report.saw.refused).toBeGreaterThan(100);
}, 30_000);

// Expected failures until the fixes land (PP-447). Remove `.fails` with them.
it.fails(
  "gives each person their allowance on a shared network",
  async () => {
    await checkAllowance({
      Ana: "192.0.2.1",
      Ben: "192.0.2.1",
      Cleo: "192.0.2.1",
    });
  },
  30_000,
);

it.fails("tells a person who is refused when to try again", async () => {
  const add = () => addServer("Ana", "192.0.2.1");
  for (let i = 0; i < ALLOWANCE; i++) await add();
  const { reply } = await add();
  expect(reply.status).toBe(429);
  vi.advanceTimersByTime(Number(reply.headers.get("retry-after")) * 1000);
  expect((await add()).accepted).toBe(true);
});
