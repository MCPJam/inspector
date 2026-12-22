import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Sandbox, SandboxNotFoundError } from "e2b";
import {
  attachRunningSandbox,
  attachBrokerPreparedSandbox,
  runningSandboxConnection,
} from "../attach-sandbox.js";

const control = vi.hoisted(() => ({
  descriptor: vi.fn(),
  status: vi.fn(),
  prepare: vi.fn(),
  token: vi.fn(),
}));
vi.mock("../control-plane-client.js", () => ({
  getSandboxConnection: control.descriptor,
  getSandboxEgressStatus: control.status,
  prepareSandboxConnection: control.prepare,
  getSandboxTrafficToken: control.token,
}));
const data = {
  sandboxID: "box-1",
  domain: "e2b.test",
  envdVersion: "0.2.0",
  envdAccessToken: "connection-token",
  state: "running",
  lifecycle: { autoResume: false },
  network: {
    transform: { headers: { authorization: "never-copy-network-secret" } },
  },
};
const opts = { apiKey: "test-vendor-key", apiUrl: "" };
const requests: Array<{ method: string | undefined }> = [];
let responseBody: unknown = data;
let responseStatus = 200;
const server = http.createServer((request, response) => {
  requests.push({ method: request.method });
  response.writeHead(responseStatus, { "content-type": "application/json" });
  response.end(JSON.stringify(responseBody));
});
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  opts.apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});
beforeEach(() => {
  control.descriptor.mockReset().mockResolvedValue({
    ok: true,
    value: {
      ...opts,
      pool: "e2b",
      provider: "e2b",
      providerComputerId: "box-1",
      domain: null,
    },
  });
  requests.length = 0;
  responseBody = data;
  responseStatus = 200;
  control.status
    .mockReset()
    .mockResolvedValue({ ok: true, value: { ok: true } });
  control.prepare
    .mockReset()
    .mockResolvedValue({ ok: true, value: { ok: true } });
  control.token.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("controlled sandbox attachment", () => {
  it("reuses acknowledged broker preparation while retaining the final policy barrier", async () => {
    const box = await attachBrokerPreparedSandbox("box-1", opts);
    expect(box.sandboxId).toBe("box-1");
    expect(control.prepare).not.toHaveBeenCalled();
    expect(control.status).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([{ method: "GET" }]);
  });

  it.each([
    { ...data, state: "paused" },
    { ...data, lifecycle: { autoResume: true } },
    { ...data, lifecycle: undefined },
    { ...data, sandboxID: "other-box" },
    { ...data, envdAccessToken: "" },
  ])("refuses stale broker-prepared metadata without waking or falling back", async body => {
    responseBody = body;
    await expect(attachBrokerPreparedSandbox("box-1", opts)).rejects.toThrow();
    expect(control.prepare).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it("refuses quarantine discovered after a broker-prepared metadata read", async () => {
    control.status.mockResolvedValue({ ok: true, value: { ok: false, reason: "unavailable" } });
    await expect(attachBrokerPreparedSandbox("box-1", opts)).rejects.toMatchObject({ code: "sandbox_policy_unavailable" });
    expect(control.prepare).not.toHaveBeenCalled();
  });

  it("waits for a concurrent policy write on a broker-prepared connection", async () => {
    control.status.mockResolvedValueOnce({ ok: true, value: { ok: false, reason: "egress_busy", deadline: Date.now() + 2000 } });
    await attachBrokerPreparedSandbox("box-1", opts);
    expect(control.status).toHaveBeenCalledTimes(2);
    expect(control.prepare).not.toHaveBeenCalled();
  });

  it("does not reconnect a broker-prepared box that has been deleted", async () => {
    responseStatus = 404;
    await expect(attachBrokerPreparedSandbox("box-1", opts)).rejects.toBeInstanceOf(SandboxNotFoundError);
    expect(control.prepare).not.toHaveBeenCalled();
  });

  it("cancels broker-prepared attachment before any vendor request", async () => {
    const abort = new AbortController();
    abort.abort(new Error("cancelled"));
    await expect(attachBrokerPreparedSandbox("box-1", { ...opts, signal: abort.signal })).rejects.toThrow("cancelled");
    expect(requests).toHaveLength(0);
  });

  it("renews through the backend and uses only GET at the vendor", async () => {
    const directConnect = vi.spyOn(Sandbox, "connect");
    const box = await attachRunningSandbox("box-1", opts);
    expect(box.sandboxId).toBe("box-1");
    expect(control.prepare).toHaveBeenCalledOnce();
    expect(control.status).toHaveBeenCalledTimes(2);
    expect(directConnect).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("GET");
  });
  it("copies only connection fields, not the secret-bearing network response", async () => {
    const connection = await runningSandboxConnection("box-1", opts);
    expect(connection).toEqual({
      ...opts,
      domain: "e2b.app",
      sandboxId: "box-1",
      sandboxDomain: "e2b.test",
      envdVersion: "0.2.0",
      envdAccessToken: "connection-token",
    });
    expect(JSON.stringify(connection)).not.toContain(
      "never-copy-network-secret",
    );
    expect(connection.signal).toBeUndefined();
  });
  it("leaves a public box without a traffic token and never asks for one", async () => {
    const connection = await runningSandboxConnection("box-1", opts);
    expect(connection).not.toHaveProperty("trafficAccessToken");
    expect(control.token).not.toHaveBeenCalled();
  });
  it.each([attachRunningSandbox, attachBrokerPreparedSandbox])(
    "retains envd on a private workspace without fetching an ingress credential",
    async (attach) => {
      responseBody = { ...data, network: { allowPublicTraffic: false } };
      const box = await attach("box-1", opts);
      expect(box).toMatchObject({ privateAppPorts: true });
      expect(box.trafficAccessToken).toBeFalsy();
      expect(control.token).not.toHaveBeenCalled();
    },
  );
  it("refuses a private desktop before giving out connection details", async () => {
    responseBody = { ...data, network: { allowPublicTraffic: false } };
    await expect(runningSandboxConnection("box-1", opts)).rejects.toThrow(
      "private desktop",
    );
    expect(control.token).not.toHaveBeenCalled();
  });
  it("refuses a quarantine before calling prepare or the vendor", async () => {
    control.status.mockResolvedValue({
      ok: true,
      value: { ok: false, reason: "unavailable" },
    });
    await expect(attachRunningSandbox("box-1", opts)).rejects.toMatchObject({
      code: "sandbox_policy_unavailable",
    });
    expect(control.prepare).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });
  it("refuses if quarantine starts during connection discovery", async () => {
    control.status
      .mockResolvedValueOnce({ ok: true, value: { ok: true } })
      .mockResolvedValueOnce({
        ok: true,
        value: { ok: false, reason: "unavailable" },
      });
    await expect(attachRunningSandbox("box-1", opts)).rejects.toMatchObject({
      code: "sandbox_policy_unavailable",
    });
  });
  it("fails closed if the policy service cannot be reached", async () => {
    control.status.mockResolvedValue({
      ok: false,
      status: 503,
      error: "unavailable",
    });
    await expect(attachRunningSandbox("box-1", opts)).rejects.toThrow(
      "Could not check",
    );
    expect(requests).toHaveLength(0);
  });
  it("does not fall back to direct connect when preparation fails", async () => {
    control.prepare.mockResolvedValue({
      ok: false,
      status: 503,
      error: "unavailable",
    });
    await expect(attachRunningSandbox("box-1", opts)).rejects.toThrow(
      "Could not prepare",
    );
    expect(requests).toHaveLength(0);
  });
  it("waits for a current policy write before preparing", async () => {
    control.status.mockResolvedValueOnce({
      ok: true,
      value: { ok: false, reason: "egress_busy", deadline: Date.now() + 2000 },
    });
    await attachRunningSandbox("box-1", opts);
    expect(control.status).toHaveBeenCalledTimes(3);
  });
  it("stops at the policy write deadline", async () => {
    control.status.mockResolvedValue({
      ok: true,
      value: { ok: false, reason: "egress_busy", deadline: Date.now() - 1 },
    });
    await expect(attachRunningSandbox("box-1", opts)).rejects.toThrow(
      "still being updated",
    );
    expect(control.prepare).not.toHaveBeenCalled();
  });
  it("honors an already-aborted caller without any network request", async () => {
    const abort = new AbortController();
    abort.abort(new Error("cancelled"));
    await expect(
      attachRunningSandbox("box-1", { ...opts, signal: abort.signal }),
    ).rejects.toThrow("cancelled");
    expect(requests).toHaveLength(0);
    expect(control.prepare).not.toHaveBeenCalled();
  });
  it.each([
    { ...data, state: "paused" },
    { ...data, lifecycle: { autoResume: true } },
    { ...data, envdAccessToken: undefined },
    { ...data, sandboxID: "other-box" },
  ])("refuses unsafe or mismatched provider state", async (response) => {
    responseBody = response;
    await expect(attachRunningSandbox("box-1", opts)).rejects.toThrow();
  });
  it("preserves the typed missing-sandbox error", async () => {
    responseStatus = 404;
    responseBody = {};
    await expect(attachRunningSandbox("box-1", opts)).rejects.toBeInstanceOf(
      SandboxNotFoundError,
    );
  });
});

it("preserves missing-sandbox classification from backend preparation", async () => {
  control.prepare.mockResolvedValue({
    ok: false,
    status: 404,
    code: "sandbox_not_found",
    error: "unavailable",
  });
  await expect(attachRunningSandbox("box-1", opts)).rejects.toBeInstanceOf(
    SandboxNotFoundError,
  );
  expect(requests).toHaveLength(0);
});

it("re-reads connection settings on desktop reconnect and scopes both policy barriers", async () => {
  const first = await runningSandboxConnection("box-1");
  expect(first.apiKey).toBe(opts.apiKey);
  control.descriptor.mockResolvedValueOnce({
    ok: true,
    value: {
      ...opts,
      apiKey: "next-key",
      pool: "e2b",
      provider: "e2b",
      providerComputerId: "box-1",
      domain: "next.test",
    },
  });
  const next = await runningSandboxConnection("box-1");
  expect(next.apiKey).toBe("next-key");
  expect(next.domain).toBe("next.test");
  expect(next.sandboxDomain).toBe(data.domain);
  expect(control.descriptor).toHaveBeenCalledTimes(2);
  expect(control.status).toHaveBeenCalledTimes(4);
  for (const [args] of [
    ...control.status.mock.calls,
    ...control.prepare.mock.calls,
  ])
    expect(args).toMatchObject({ pool: "e2b", providerComputerId: "box-1" });
});

it("ignores E2B sandbox routing for other pools", async () => {
  vi.stubEnv("E2B_SANDBOX_URL", "https://wrong.example.test");
  vi.stubEnv("E2B_DEBUG", "true");
  try {
    control.descriptor.mockResolvedValueOnce({
      ok: true,
      value: {
        ...opts,
        provider: "e2b",
        pool: "other",
        providerComputerId: "box-1",
        domain: "pool.example.test",
      },
    });
    const connection = await runningSandboxConnection("box-1", {}, "other");
    expect(connection).toMatchObject({
      debug: false,
      sandboxDomain: "pool.example.test",
      sandboxUrl: "https://49983-box-1.pool.example.test",
    });
    expect(new Sandbox(connection).getHost(80)).toBe(
      "80-box-1.pool.example.test",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it("preserves a settings outage status without forwarding the response", async () => {
  control.descriptor.mockResolvedValueOnce({
    ok: false,
    status: 503,
    error: "private response",
  });
  await expect(attachBrokerPreparedSandbox("box-1")).rejects.toMatchObject({
    code: "sandbox_attach_failed",
    httpStatus: 503,
    message: expect.not.stringContaining("private response"),
  });
  expect(requests).toHaveLength(0);
});

it("does not wake a broker-prepared box that fell asleep", async () => {
  control.descriptor.mockResolvedValueOnce({
    ok: false,
    status: 409,
    code: "sandbox_asleep",
  });
  await expect(attachBrokerPreparedSandbox("box-1")).rejects.toMatchObject({
    code: "sandbox_asleep",
  });
  expect(control.prepare).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});
