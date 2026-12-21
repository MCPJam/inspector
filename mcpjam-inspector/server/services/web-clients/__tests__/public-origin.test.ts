import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ensureScopedTunnel } from "../../ensure-server-tunnel";
import {
  createWebClientsRelay,
  webClientsInstallIdPath,
  WebClientsRelayReplacedError,
} from "../public-origin";

vi.mock("../../ensure-server-tunnel", () => ({
  ensureScopedTunnel: vi.fn(async () => "https://slug1.tunnels.mcpjam.com"),
}));

type OnEnded = (code: number) => void;

function relayWith(
  ensureTunnel = vi.fn(
    async (_id: string, _bearer: string | undefined, _onEnded: OnEnded) =>
      "https://slug1.tunnels.mcpjam.com/?k=secret",
  ),
  env: NodeJS.ProcessEnv = {},
) {
  let connected = true;
  let clock = 0;
  const relay = createWebClientsRelay({
    env,
    installId: () => "install-test",
    ensureTunnel,
    isConnected: () => connected,
    now: () => clock,
  });
  return {
    relay,
    ensureTunnel,
    setConnected: (value: boolean) => (connected = value),
    endWith: (code: number) => ensureTunnel.mock.calls.at(-1)![2](code),
    advance: (ms: number) => (clock += ms),
  };
}

describe("web clients relay origin", () => {
  it("keeps a configured address and never opens the relay", async () => {
    const { relay, ensureTunnel } = relayWith(undefined, {
      MCPJAM_INSPECTOR_PUBLIC_URL: "https://tunnel.example/some/path",
    });
    expect(relay.origin()).toBe("https://tunnel.example");
    await expect(relay.ensureOrigin("Bearer t")).resolves.toBe(
      "https://tunnel.example",
    );
    expect(relay.state()).toBe("ready");
    expect(ensureTunnel).not.toHaveBeenCalled();
  });

  it.each([
    ["the npm launcher's localhost BASE_URL", { BASE_URL: "http://localhost:6274" }],
    ["a plain-http address", { MCPJAM_INSPECTOR_PUBLIC_URL: "http://tunnel.example" }],
    ["a private HTTPS address", { MCPJAM_INSPECTOR_PUBLIC_URL: "https://192.168.1.4:6274" }],
  ])("uses the relay instead of %s", async (_label, env) => {
    const { relay, ensureTunnel } = relayWith(undefined, env);
    expect(relay.origin()).toBeUndefined();
    await expect(relay.ensureOrigin("Bearer t")).resolves.toBe(
      "https://slug1.tunnels.mcpjam.com",
    );
    expect(ensureTunnel).toHaveBeenCalledTimes(1);
  });

  it("opens the relay once with the member's bearer and answers its origin", async () => {
    const { relay, ensureTunnel } = relayWith();
    expect(relay.origin()).toBeUndefined();
    const [a, b] = await Promise.all([
      relay.ensureOrigin("Bearer t"),
      relay.ensureOrigin("Bearer t"),
    ]);
    expect(a).toBe("https://slug1.tunnels.mcpjam.com");
    expect(b).toBe(a);
    expect(ensureTunnel).toHaveBeenCalledTimes(1);
    expect(ensureTunnel.mock.calls[0]!.slice(0, 2)).toEqual([
      "install-test",
      "Bearer t",
    ]);
    expect(relay.origin()).toBe(a);
    expect(relay.state()).toBe("ready");
  });

  it("reports connecting while the relay socket reconnects", async () => {
    const { relay, setConnected } = relayWith();
    await relay.ensureOrigin("Bearer t");
    setConnected(false);
    expect(relay.state()).toBe("connecting");
  });

  it("mints a fresh grant with the last bearer when the grant expires", async () => {
    const { relay, ensureTunnel, endWith } = relayWith();
    await relay.ensureOrigin("Bearer t");
    endWith(4000);
    expect(relay.origin()).toBeUndefined();
    await vi.waitFor(() => expect(ensureTunnel).toHaveBeenCalledTimes(2));
    expect(ensureTunnel.mock.calls[1]![1]).toBe("Bearer t");
    await vi.waitFor(() =>
      expect(relay.origin()).toBe("https://slug1.tunnels.mcpjam.com"),
    );
  });

  it("leaves a failed re-grant to the next caller's fresh bearer", async () => {
    const ensureTunnel = vi.fn(
      async (_id: string, bearer: string | undefined, _onEnded: OnEnded) => {
        if (bearer === "Bearer stale") throw new Error("Authentication required");
        return "https://slug1.tunnels.mcpjam.com/?k=s";
      },
    );
    const { relay, endWith, advance } = relayWith(ensureTunnel);
    await relay.ensureOrigin("Bearer stale").catch(() => undefined);
    expect(relay.state()).toBe("unreachable");
    await expect(relay.ensureOrigin("Bearer fresh")).resolves.toBe(
      "https://slug1.tunnels.mcpjam.com",
    );
    advance(10 * 60_000);
    endWith(4002);
    await expect(relay.ensureOrigin("Bearer fresh")).resolves.toBe(
      "https://slug1.tunnels.mcpjam.com",
    );
  });

  it("doesn't take the address back from another copy of this install", async () => {
    const { relay, ensureTunnel, endWith } = relayWith();
    await relay.ensureOrigin("Bearer t");
    endWith(4001);
    expect(relay.state()).toBe("replaced");
    await expect(relay.ensureOrigin("Bearer t")).rejects.toBeInstanceOf(
      WebClientsRelayReplacedError,
    );
    expect(ensureTunnel).toHaveBeenCalledTimes(1);
  });

  it("doesn't take back an address revoked right after it opened", async () => {
    const { relay, ensureTunnel, endWith, advance } = relayWith();
    await relay.ensureOrigin("Bearer t");
    advance(2_000);
    endWith(4002);
    expect(relay.state()).toBe("replaced");
    await expect(relay.ensureOrigin("Bearer t")).rejects.toBeInstanceOf(
      WebClientsRelayReplacedError,
    );
    expect(ensureTunnel).toHaveBeenCalledTimes(1);
  });

  it("stops two copies of this install from trading the address", async () => {
    // Each grant revokes the tunnel holding the slug with 4002, as Convex does.
    let holder: OnEnded | undefined;
    const ensureTunnel = vi.fn(
      async (_id: string, _bearer: string | undefined, onEnded: OnEnded) => {
        const previous = holder;
        holder = onEnded;
        if (previous) setTimeout(() => previous(4002), 0);
        return "https://slug1.tunnels.mcpjam.com/?k=s";
      },
    );
    let clock = 0;
    const copy = () =>
      createWebClientsRelay({
        installId: () => "install-test",
        ensureTunnel,
        isConnected: () => true,
        now: () => clock,
      });
    const first = copy();
    const second = copy();
    await first.ensureOrigin("Bearer t");
    clock += 10 * 60_000;
    await second.ensureOrigin("Bearer t");
    // The first copy had served a while, so it mints again once; the second
    // copy's tunnel was revoked moments after it opened, so it stops there.
    await vi.waitFor(() => expect(second.state()).toBe("replaced"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ensureTunnel).toHaveBeenCalledTimes(3);
    expect(first.state()).toBe("ready");
  });

  it("keeps one install id per profile folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "web-clients-"));
    const env = { MCPJAM_WEB_CLIENTS_PROFILE_DIR: dir };
    const ids: string[] = [];
    const ensureTunnel = vi.fn(async (id: string) => {
      ids.push(id);
      return "https://slug1.tunnels.mcpjam.com/?k=s";
    });
    return Promise.all([
      createWebClientsRelay({ env, ensureTunnel }).ensureOrigin("Bearer t"),
    ]).then(async () => {
      await createWebClientsRelay({ env, ensureTunnel }).ensureOrigin("Bearer t");
      expect(ids[0]).toMatch(/^install-[0-9a-f-]{36}$/);
      expect(ids[1]).toBe(ids[0]);
      expect(readFileSync(webClientsInstallIdPath(env), "utf8").trim()).toBe(
        ids[0],
      );
    });
  });

  it("asks for the relay grant with a Bearer authorization header", async () => {
    const relay = createWebClientsRelay({
      env: {},
      installId: () => "install-test",
      isConnected: () => true,
    });

    await relay.ensureOrigin("member-token");

    expect(vi.mocked(ensureScopedTunnel)).toHaveBeenCalledWith(
      "install-test",
      "web-clients",
      "Bearer member-token",
      expect.objectContaining({ onEnded: expect.any(Function) }),
    );
  });
});
