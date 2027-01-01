import { beforeEach, describe, expect, it, vi } from "vitest";
import { autofillConformance } from "../conformance-autofill";
import {
  runAppsConformance,
  runEventsConformanceApi,
  runProtocolConformance,
  runTasksConformance,
  startOAuthConformance,
} from "../mcp-conformance-api";

const api = vi.hoisted(() => ({
  local: vi.fn(),
  web: vi.fn(),
  auth: vi.fn(),
  hosted: true,
}));

vi.mock("@/lib/config", () => ({
  get HOSTED_MODE() {
    return api.hosted;
  },
}));
vi.mock("@/lib/apis/local-post", () => ({ localPost: api.local }));
vi.mock("@/lib/apis/web/base", () => ({ webPost: api.web }));
vi.mock("@/lib/apis/web/api-authorization", () => ({
  getApiAuthorizationHeader: api.auth,
}));
vi.mock("@/lib/apis/web/context", () => ({
  buildServerRequest: () => ({ projectId: "project", serverId: "server" }),
}));

const request = {
  projectId: "project",
  serverName: "alpha",
  version: "auto",
  selection: {},
  probes: {},
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  api.hosted = true;
});

describe("Conformance Autofill transport", () => {
  it("sends the member credential only to the signed-in local bridge, including for unsaved servers", async () => {
    api.hosted = false;
    api.auth.mockResolvedValueOnce("Bearer member-token");
    const { signal } = new AbortController();
    await autofillConformance(request, signal);
    expect(api.local).toHaveBeenCalledWith(
      "/api/mcp/conformance/autofill",
      { ...request, convexAuthToken: "member-token" },
      { signal },
    );
    expect(api.web).not.toHaveBeenCalled();
    api.auth.mockResolvedValueOnce(null);
    await expect(autofillConformance(request, signal)).rejects.toThrow(
      "Sign in",
    );
    expect(api.local).toHaveBeenCalledTimes(1);
  });

  it("binds preparation and all five hosted suites to the reviewed account", async () => {
    const options = { connectionId: "reviewed" };
    await autofillConformance(
      { ...request, serverId: "server", ...options },
      new AbortController().signal,
    );
    await runProtocolConformance("alpha", options);
    await runAppsConformance("alpha", options);
    await runTasksConformance("alpha", options);
    await startOAuthConformance({ serverNameOrId: "alpha", ...options });
    await runEventsConformanceApi("alpha", {
      ...options,
      autofillPlanId: "plan",
      launchId: "launch",
    });
    expect(api.web.mock.calls.map(([url]) => url)).toEqual(
      ["autofill", "protocol", "apps", "tasks", "oauth/start", "events"].map(
        (suffix) => `/api/web/conformance/${suffix}`,
      ),
    );
    for (const [, body] of api.web.mock.calls) {
      expect(body).toMatchObject({
        ...options,
        projectId: "project",
        serverId: "server",
      });
      expect(body).not.toHaveProperty("convexAuthToken");
    }
    expect(api.web.mock.calls.at(-1)?.[1].autofillPlanId).toBe("plan");
    expect(api.auth).not.toHaveBeenCalled();
    expect(api.local).not.toHaveBeenCalled();
  });
});
