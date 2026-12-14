/** The sign-in settings, caller and orders mock the gate tests share. */
import type { MockAuth, MockAuthCaller, MockDefinition } from "../index.js";

export const RM =
  "https://app.mcpjam.com/.well-known/oauth-protected-resource/api/web/mock-mcp/m1";
const SCOPES = [
  { name: "orders:read", description: "See your orders" },
  {
    name: "orders:write",
    description: "Cancel your orders",
    implies: ["orders:read"],
  },
  { name: "profile", description: "See your profile" },
];
export const LAZY: MockAuth = {
  ask: "when-needed",
  scopes: SCOPES,
  baseScopes: ["orders:read"],
  tools: {
    list_products: "public",
    echo: "public",
    cancel_order: ["orders:write"],
    my_orders: ["orders:read"],
  },
  anonymousLiveCalls: ["echo"],
};
export const ADA: MockAuthCaller = {
  scopes: ["orders:read"],
  subject: "sub-ada",
  email: "ada@example.com",
  name: "Ada",
};
export const text = (value: string) => ({
  content: [{ type: "text", text: value }],
});
const objectSchema = { type: "object", properties: {} };

/** A store of Ada's and Grace's orders, a public catalog with saved answers, and a protected tool. */
export const ORDERS: MockDefinition = {
  seed: {
    orders: {
      o1: { owner: "sub-ada", item: "tea" },
      o2: { owner: "sub-grace", item: "coffee" },
    },
  },
  tools: {
    list_products: {
      inputSchema: { type: "object", properties: { q: { type: "string" } } },
      answer: {
        from: "saved",
        cases: [{ when: { q: "tea" }, result: text("Green tea") }],
      },
    },
    echo: {
      answer: {
        from: "saved",
        cases: [{ when: { message: "hi" }, result: text("saved hi") }],
      },
    },
    cancel_order: {
      inputSchema: objectSchema,
      answer: { from: "saved", cases: [{ result: text("cancelled") }] },
    },
    my_orders: {
      inputSchema: objectSchema,
      state: {
        op: "list",
        collection: "orders",
        where: { owner: "{{auth.subject}}" },
        result: { who: "{{auth.name}}", item: "{{records.0.item}}" },
      },
    },
  },
  auth: LAZY,
};
