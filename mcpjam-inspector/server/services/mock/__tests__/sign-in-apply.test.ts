/**
 * Where a captured sign-in lands: the section a new mock gets, and what a
 * refresh updates, keeps and warns about.
 */
import { describe, expect, it } from "vitest";
import type { MockAuth } from "@mcpjam/sdk/mocks";
import type { SignInCapture } from "../sign-in-capture.js";
import { copiedSection, copySignIn, type SignInFacts } from "../sign-in-copy.js";
import { fillCopiedAuth, signInRefresh } from "../sign-in-apply.js";

type Asked = Extract<SignInCapture, { asks: true }>;
const TOOLS = ["list_products", "get_my_orders", "cancel_order"];

function facts(over: Partial<SignInFacts> = {}): SignInFacts {
  return {
    serverId: "srv_real",
    capturedAt: 1,
    answersWithoutToken: true,
    resourceMetadata: { scopes_supported: ["orders:read", "orders:write"] },
    authorizationServerMetadata: { registration_endpoint: "https://auth.example/register", grant_types_supported: ["authorization_code", "refresh_token"] },
    toolSchemes: {
      list_products: { schemes: [{ type: "noauth" }], source: "tool" },
      get_my_orders: { schemes: [{ type: "oauth2", scopes: ["orders:read"] }], source: "tool" },
      cancel_order: { schemes: [{ type: "oauth2", scopes: ["orders:write"] }], source: "tool" },
    },
    accessTokenSeconds: 3600,
    ...over,
  };
}

function captured(over: Partial<SignInFacts> = {}, listing = true): Asked {
  const f = facts(over);
  return {
    asks: true,
    copied: copySignIn(f)!,
    facts: f,
    anonymousListing: listing ? { tools: [], prompts: [], resources: [], capturedAt: f.capturedAt } : null,
  };
}

const sectionOf = (capture: Asked): MockAuth => copiedSection(capture.copied!, "srv_real", capture.facts.capturedAt);

describe("fillCopiedAuth", () => {
  it("fills a new mock's auth from the copy", () => {
    const { auth, warnings } = fillCopiedAuth({}, captured(), TOOLS);
    expect(auth).toMatchObject({ ask: "when-needed", tools: { list_products: "public" } });
    expect(auth).not.toHaveProperty("anonymousLiveCalls");
    expect(warnings).toEqual([]);
  });

  it("leaves out a copied rule the definition contradicts, and says which", () => {
    const { auth, warnings } = fillCopiedAuth({ tools: { cancel_order: { hidden: true } } }, captured(), TOOLS);
    expect(auth?.tools).toEqual({ list_products: "public", get_my_orders: ["orders:read"] });
    expect(auth?.copiedFrom?.sources).not.toHaveProperty("tools.cancel_order");
    expect(warnings).toEqual([expect.objectContaining({ code: "auth_rule_not_copied", path: "auth.tools.cancel_order" })]);
  });

  it("copies nothing from a server that publishes no scope, and says so", () => {
    const bare = captured({ resourceMetadata: undefined, toolSchemes: {}, answersWithoutToken: false });
    expect(bare.copied).toBeUndefined();
    const { auth, warnings } = fillCopiedAuth({}, { ...bare, copied: undefined }, TOOLS);
    expect(auth).toBeUndefined();
    expect(warnings).toEqual([expect.objectContaining({ code: "auth_not_copied", path: "auth" })]);
  });
});

describe("signInRefresh", () => {
  const was = sectionOf(captured());
  /** The real server now: a longer token, `get_my_orders` needs both scopes, and it asks on connect. */
  const moved = captured(
    {
      capturedAt: 2,
      answersWithoutToken: false,
      wwwAuthenticate: 'Bearer scope="orders:read"',
      accessTokenSeconds: 7200,
      toolSchemes: {
        get_my_orders: { schemes: [{ type: "oauth2", scopes: ["orders:read", "orders:write"] }], source: "tool" },
        cancel_order: { schemes: [{ type: "oauth2", scopes: ["orders:write"] }], source: "tool" },
      },
    },
    false,
  );

  it("leaves a hand-written section alone", () => {
    const { copiedFrom: _copied, ...handWritten } = was;
    expect(signInRefresh(handWritten, moved)).toBeUndefined();
    expect(signInRefresh(undefined, moved)).toBeUndefined();
  });

  it("updates every copied value nobody edited, and warns about climbs", () => {
    const result = signInRefresh(was, moved)!;
    expect(result.entry).toMatchObject({ read: true, realServerAsks: true, anonymousLists: "cleared" });
    expect(result.entry.changes.every((change) => !change.edited)).toBe(true);
    expect(result.entry.changes.map((change) => change.path).sort()).toEqual(
      ["ask", "baseScopes", "tokens.accessTokenSeconds", "tools.get_my_orders", "tools.list_products"].sort(),
    );
    expect(result.entry.warning).toMatch(/climb on this mock refuses its next rounds/);
    expect(result.next).toMatchObject({
      ask: "on-connect",
      baseScopes: ["orders:read"],
      tokens: { accessTokenSeconds: 7200 },
      tools: { get_my_orders: ["orders:read", "orders:write"], cancel_order: ["orders:write"] },
      copiedFrom: { capturedAt: 2, snapshot: { values: moved.copied!.values } },
    });
    expect(result.next?.tools).not.toHaveProperty("list_products");
    expect(result.next).not.toHaveProperty("anonymousLiveCalls");
  });

  it("keeps and lists a value someone edited, and still updates the rest", () => {
    const edited: MockAuth = { ...was, tokens: { ...was.tokens, accessTokenSeconds: 600 }, anonymousLiveCalls: ["list_products"] };
    const result = signInRefresh(edited, moved)!;
    const token = result.entry.changes.find((change) => change.path === "tokens.accessTokenSeconds");
    expect(token).toEqual({ path: "tokens.accessTokenSeconds", saved: 600, real: 7200, edited: true });
    expect(result.next?.tokens?.accessTokenSeconds).toBe(600);
    expect(result.next?.copiedFrom?.sources["tokens.accessTokenSeconds"]).toBe("your-sign-in");
    expect(result.next?.tools?.get_my_orders).toEqual(["orders:read", "orders:write"]);
    // Live calls are the editor's: a refresh never adds or drops one.
    expect(result.next?.anonymousLiveCalls).toEqual(["list_products"]);
    // Applied, the next preview against the same server still lists the edit.
    const again = signInRefresh(result.next, moved)!;
    expect(again.entry.changes).toEqual([token]);
    expect(again.next).toBeUndefined();
  });

  it("makes no new section when only edited values differ", () => {
    const longer = captured({ capturedAt: 3, accessTokenSeconds: 7200 });
    const edited: MockAuth = { ...was, tokens: { ...was.tokens, accessTokenSeconds: 600 } };
    const result = signInRefresh(edited, longer)!;
    expect(result.entry.changes).toEqual([{ path: "tokens.accessTokenSeconds", saved: 600, real: 7200, edited: true }]);
    expect(result.entry).not.toHaveProperty("warning");
    expect(result.next).toBeUndefined();
    expect(result.entry.anonymousLists).toBe("saved");
  });

  it("keeps the saved lists of a lazy server whose lists could not be read", () => {
    const unread = { ...captured({ capturedAt: 3 }), anonymousListing: null };
    expect(signInRefresh(was, unread)!.entry.anonymousLists).toBe("unchanged");
  });

  it("changes nothing when the real server cannot be read or stopped asking", () => {
    expect(signInRefresh(was, undefined)).toEqual({ entry: { read: false, realServerAsks: true, changes: [], anonymousLists: "unchanged" } });
    expect(signInRefresh(was, { asks: false })).toEqual({ entry: { read: true, realServerAsks: false, changes: [], anonymousLists: "unchanged" } });
  });
});
