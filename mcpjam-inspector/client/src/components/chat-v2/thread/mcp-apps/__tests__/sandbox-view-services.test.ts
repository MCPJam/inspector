import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrepareSandboxViewRequest } from "@mcpjam/sdk/widget-runtime";
const mocks = vi.hoisted(() => ({ track: vi.fn(), project: vi.fn(), fetch: vi.fn(), server: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("@/lib/session-token", () => ({ authFetch: mocks.fetch }));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: false }));
vi.mock("@/lib/apis/web/context", () => ({ buildServerRequest: mocks.server, getHostedProjectId: mocks.project, getCurrentProjectId: mocks.project }));
import { MCPJAM_PLATFORM_SERVER_ID } from "@/shared/mcpjam-agent-widgets.js";
import { fetchMcpAppsWidgetContent } from "../fetch-widget-content";
import { createSandboxViewServices } from "../sandbox-view-services";

const request: PrepareSandboxViewRequest = {
  viewInstanceId: "view", source: { serverId: "server", resourceUri: "ui://app", toolCallId: "call" },
  html: "<p>App</p>", policy: { permissive: false }, mode: "declared", hostOrigin: "http://localhost:5173",
};
const prepared = {
  admissionId: "admission", proxyUrl: "http://127.0.0.1:64001/admitted",
  htmlSha256: "a".repeat(64), expiresAt: Date.now() + 120_000,
};
beforeEach(() => {
  mocks.track.mockReset();
  mocks.project.mockReset().mockReturnValue("project");
  mocks.fetch.mockReset().mockResolvedValue({ ok: true, json: async () => prepared });
  mocks.server.mockReset().mockReturnValue({ projectId: "project", serverId: "server" });
});

describe("sandbox view API routing", () => {
  it.each(["receipt_expired", "private text", undefined])("records a safe renewal reason for %s", async (raw) => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ details: { admissionReason: raw } }, { status: 400 }));
    const reason = raw === "receipt_expired" ? raw : "unknown";
    await expect(createSandboxViewServices(() => false).prepareSandboxView({
      ...request, admissionId: "existing",
    })).rejects.toMatchObject({ reason, status: 400, retryable: false });
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("app_admission_failed", { phase: "renew", reason, status: 400 });
  });
  it("retains retryability for non-JSON errors", async () => {
    mocks.fetch.mockResolvedValueOnce(new Response("private text", { status: 503 }));
    await expect(createSandboxViewServices(() => false).prepareSandboxView(request))
      .rejects.toMatchObject({ reason: "unknown", status: 503, retryable: true });
    expect(mocks.track).toHaveBeenCalledWith("app_admission_failed", { phase: "open", reason: "unknown", status: 503 });
  });
  it("prepares through authenticated local API and preserves cancellation", async () => {
    const signal = new AbortController().signal;
    await createSandboxViewServices(() => false).prepareSandboxView(request, signal);
    expect(mocks.fetch).toHaveBeenCalledWith("/api/apps/mcp-apps/view-admissions", expect.objectContaining({ method: "POST", signal }));
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ ...request, projectId: "project" });
    expect(mocks.server).not.toHaveBeenCalled();
  });

  it("can still open a local runtime-only app without a project", async () => {
    mocks.project.mockReturnValue(undefined);
    await createSandboxViewServices(() => false).prepareSandboxView(request);
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual(request);
  });

  it("adds authorized web context and releases through the original endpoint", async () => {
    let web = true;
    const service = createSandboxViewServices(() => web);
    await service.prepareSandboxView(request);
    expect(mocks.server).toHaveBeenCalledWith("server");
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toMatchObject({ projectId: "project", source: request.source });
    web = false;
    await service.releaseSandboxView({ admissionId: prepared.admissionId });
    expect(mocks.fetch).toHaveBeenLastCalledWith("/api/web/apps/mcp-apps/view-admissions/admission", expect.objectContaining({ method: "DELETE", body: JSON.stringify({ source: request.source, projectId: "project", serverId: "server" }) }));
  });

  it("uses the saved server ID for a display-name source and its release", async () => {
    mocks.server.mockReturnValue({ projectId: "project", serverId: "saved-server-id" });
    const service = createSandboxViewServices(() => true);
    const source = { ...request.source, serverId: "Bits & Bolts QA" };
    await service.prepareSandboxView({ ...request, source, sourceReceipt: "signed-receipt" });
    expect(mocks.server).toHaveBeenCalledWith("Bits & Bolts QA");
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toMatchObject({
      serverId: "saved-server-id", source: { ...source, serverId: "saved-server-id" },
      sourceReceipt: "signed-receipt",
    });
    await service.releaseSandboxView({ admissionId: prepared.admissionId });
    expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body)).toMatchObject({
      serverId: "saved-server-id", source: { ...source, serverId: "saved-server-id" },
    });
  });

  it.each([
    ["server", "/api/apps/mcp-apps/widget-content", "/api/apps/mcp-apps/view-admissions"],
    [MCPJAM_PLATFORM_SERVER_ID, "/api/web/mcpjam-agent/widget-content", "/api/web/apps/mcp-apps/view-admissions"],
  ])("binds the read, preparation and release for %s to one project", async (serverId, read, prepare) => {
    const service = createSandboxViewServices(() => false);
    const source = { ...request.source, serverId };
    await fetchMcpAppsWidgetContent({
      serverId, resourceUri: source.resourceUri, toolId: source.toolCallId,
      toolName: "show", toolInput: {}, toolOutput: {}, theme: "dark",
      cspMode: "widget-declared", injectOpenAiCompat: false,
    });
    await service.prepareSandboxView({ ...request, source });
    mocks.project.mockReturnValue("other");
    await service.releaseSandboxView({ admissionId: prepared.admissionId });
    expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual([read, prepare, prepare + "/admission"]);
    for (const [, init] of mocks.fetch.mock.calls)
      expect(JSON.parse(init.body).projectId).toBe("project");
    expect(mocks.server).not.toHaveBeenCalled();
  });

  it("accepts a stable localhost origin for a replay without a receipt", async () => {
    const result = { ...prepared, proxyUrl: "http://0123456789abcdef.localhost:64001/admitted" };
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => result });
    await expect(createSandboxViewServices(() => false).prepareSandboxView(request)).resolves.toEqual(result);
  });

  it("accepts an older admission-bound localhost origin", async () => {
    const admissionId = "f25fbd38-3b88-4602-b52c-845cad7677d0";
    const result = { ...prepared, admissionId, proxyUrl: `http://${admissionId}.localhost:64001/admitted` };
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => result });
    await expect(createSandboxViewServices(() => false).prepareSandboxView(request)).resolves.toEqual(result);
  });

  it.each(["http://arbitrary.localhost:64001/admitted", "http://f25fbd38-3b88-4602-b52c-845cad7677d0.localhost:64001/admitted", "http://localhost:5173/admitted", "http://remote.example/admitted", "https://name:secret@example.test/admitted"])("rejects an unsafe prepared URL %s", async (proxyUrl) => {
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ ...prepared, proxyUrl }) });
    await expect(createSandboxViewServices(() => false).prepareSandboxView(request)).rejects.toThrow("Could not open this App securely");
    expect(mocks.fetch).toHaveBeenLastCalledWith("/api/apps/mcp-apps/view-admissions/admission", expect.objectContaining({ method: "DELETE" }));
  });
});

it("prepares hidden owned servers using captured context without global name lookup", async () => {
  mocks.server.mockImplementation(() => { throw new Error("No globally selected server"); });
  const context = { projectId: "owner-project", serverId: "hidden-owned-server" };
  const service = createSandboxViewServices(() => true, () => context);
  const source = { ...request.source, serverId: context.serverId };
  await service.prepareSandboxView({ ...request, source });
  expect(mocks.server).not.toHaveBeenCalled();
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toMatchObject({
    ...context, source,
  });
  context.projectId = "changed-after-open";
  await service.releaseSandboxView({ admissionId: prepared.admissionId });
  expect(JSON.parse(mocks.fetch.mock.calls.at(-1)![1].body)).toMatchObject({
    projectId: "owner-project", serverId: "hidden-owned-server", source,
  });
});
