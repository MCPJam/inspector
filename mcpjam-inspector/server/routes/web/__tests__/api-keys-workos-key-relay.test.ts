import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWebTestApp, expectJson } from "./helpers/test-app.js";
import { setRevokedSessionCacheForTests } from "../../../services/revoked-session-cache.js";

// The session bearer is verified in-route; stub it to a fixed WorkOS user so
// these tests exercise where the WorkOS calls go, not JWT crypto.
vi.mock("../../../services/authkit-jwt.js", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    verifyAuthKitToken: vi.fn().mockResolvedValue({ sub: "user_session_1" }),
  };
});

vi.mock("../../../services/workos-key-bindings.js", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    lookupWorkosKeyBinding: vi
      .fn()
      .mockResolvedValue({ mcpjamOrganizationId: "org-1" }),
  };
});

vi.mock("../../../services/identity.js", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    resolveUserByExternalId: vi
      .fn()
      .mockResolvedValue({ _id: "mcpjam_user_1" }),
  };
});

const RELAY = "https://relay.example/workos-relay/qa-demo";
const USER_KEYS = "/user_management/users/user_session_1/api_keys?limit=100";

function stubFetch() {
  const fetchMock = vi.fn(
    async (_input: string | URL, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          object: "list",
          data: [],
          list_metadata: { before: null, after: null },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function listKeys(app: ReturnType<typeof createWebTestApp>["app"]) {
  return expectJson(
    await app.request("/api/web/api-keys", {
      method: "GET",
      headers: { Authorization: "Bearer session-jwt" },
    }),
  );
}

describe("web routes — API keys through a WorkOS key relay", () => {
  const { app } = createWebTestApp();

  beforeEach(() => {
    setRevokedSessionCacheForTests(null);
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-service-token");
    vi.stubEnv("WORKOS_API_KEY", "");
  });

  afterEach(() => {
    setRevokedSessionCacheForTests(undefined);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends the key calls to the relay with its token, refusing redirects", async () => {
    vi.stubEnv("WORKOS_KEY_RELAY_URL", RELAY);
    vi.stubEnv("WORKOS_KEY_RELAY_TOKEN", "jr_token");
    const fetchMock = stubFetch();

    const { status } = await listKeys(app);

    expect(status).toBe(200);
    const [input, init] = fetchMock.mock.calls[0];
    expect(String(input)).toBe(`${RELAY}${USER_KEYS}`);
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer jr_token",
    );
    expect(init?.redirect).toBe("error");
  });

  it("calls WorkOS with the admin key, as before, when no relay is set", async () => {
    vi.stubEnv("WORKOS_API_KEY", "sk_test_admin");
    const fetchMock = stubFetch();

    const { status } = await listKeys(app);

    expect(status).toBe(200);
    const [input, init] = fetchMock.mock.calls[0];
    expect(String(input)).toBe(`https://api.workos.com${USER_KEYS}`);
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer sk_test_admin",
    );
    expect(init).not.toHaveProperty("redirect");
  });

  it("refuses half a relay without calling anyone", async () => {
    vi.stubEnv("WORKOS_API_KEY", "sk_test_admin");
    vi.stubEnv("WORKOS_KEY_RELAY_TOKEN", "jr_token");
    const fetchMock = stubFetch();

    const { status, data } = await listKeys(app);

    expect(status).toBe(500);
    expect(data.message).toBe(
      "WORKOS_KEY_RELAY_URL and WORKOS_KEY_RELAY_TOKEN must be set together",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
