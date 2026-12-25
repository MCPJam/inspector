import { z } from "zod";
import {
  getSandboxConnection,
  getComputerSandboxInfo,
  type ComputerSandboxInfo,
} from "../../utils/computers/control-plane-client.js";
import { BrowserdClient } from "./browserd-client.js";

export const viewerInfo: typeof getComputerSandboxInfo = (args) =>
  getComputerSandboxInfo({ ...args, allowDesktopViewer: true });

const descriptor = z.object({
  provider: z.literal("agent-sandbox"),
  providerComputerId: z.string(),
  pool: z.string(),
  viewerUrl: z.string().url(),
  access: z.object({
    scope: z.enum(["stream", "vnc", "status", "cdp"]),
    pass: z.string().min(1),
    refreshAt: z.number().int(),
    expiresAt: z.number().int(),
  }),
});
type Grant = z.infer<typeof descriptor>;
type Scope = Grant["access"]["scope"];
const tokenHeader = "X-MCPJam-Browserd-Token";

export function desktopViewer(info: ComputerSandboxInfo) {
  if (info.provider !== "agent-sandbox") return null;
  const { providerComputerId, pool, computerId } = info;
  if (!computerId || !providerComputerId || !pool || info.status !== "ready") return null;
  return new DesktopViewer(providerComputerId, pool, computerId);
}

// Never persist a pass in the browser-session store. Coalesce concurrent
// requests for the same desktop and scope, not across owner checks.
const grants = new Map<string, Promise<Grant>>();

export class DesktopViewer {
  constructor(
    private readonly id: string,
    private readonly pool: string,
    readonly computerId: string,
  ) {}

  private async load(scope: Scope) {
    const result = await getSandboxConnection(
      {
        provider: "agent-sandbox",
        providerComputerId: this.id,
        pool: this.pool,
        scope,
      },
      AbortSignal.timeout(10000),
    );
    const parsed = result.ok && descriptor.safeParse(result.value);
    if (!parsed || !parsed.success)
      throw new Error("Desktop access unavailable");
    const grant = parsed.data;
    const { viewerUrl, access } = grant;
    if (
      grant.providerComputerId !== this.id ||
      grant.pool !== this.pool ||
      !viewerUrl.startsWith("https://") ||
      new URL(viewerUrl).origin !== viewerUrl ||
      access.scope !== scope ||
      access.refreshAt <= Date.now() ||
      access.refreshAt >= access.expiresAt ||
      access.expiresAt > Date.now() + 305000
    )
      throw new Error("Invalid desktop access");
    return grant;
  }

  async grant(scope: Scope, refused?: Grant): Promise<Grant> {
    const key = JSON.stringify([this.computerId, this.id, this.pool, scope]);
    const current = grants.get(key);
    if (current) {
      const value = await current;
      if (value !== refused && value.access.refreshAt > Date.now())
        return value;
      if (grants.get(key) !== current) return this.grant(scope, refused);
    }
    const request = this.load(scope);
    grants.set(key, request);
    const forget = () => {
      if (grants.get(key) === request) grants.delete(key);
    };
    try {
      const value = await request;
      setTimeout(forget, value.access.refreshAt - Date.now()).unref?.();
      return value;
    } catch (error) {
      forget();
      throw error;
    }
  }

  controlClient(grant: Grant) {
    if (grant.access.scope !== "cdp") throw new Error("Invalid control pass");
    return new BrowserdClient({
      baseUrl: grant.viewerUrl,
      bearer: "",
      fetchImpl: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (
          ![
            "/v1/lease",
            "/v1/input",
            "/v1/state",
            "/v1/pane-command",
            "/v1/viewport",
          ].includes(url.pathname) ||
          grant.access.expiresAt <= Date.now()
        )
          throw new Error("Desktop control unavailable");
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        headers.set(tokenHeader, grant.access.pass);
        const response = await fetch(
          grant.viewerUrl + url.pathname + url.search,
          { ...init, headers, redirect: "error" },
        );
        if (!response.ok && ![409, 423].includes(response.status)) {
          await response.body?.cancel();
          throw new Error("Desktop control refused");
        }
        return response;
      },
    });
  }

  async client(initial: Scope = "status") {
    const { viewerUrl } = await this.grant(initial);
    return new BrowserdClient({
      baseUrl: viewerUrl,
      bearer: "",
      fetchImpl: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const scope =
          url.pathname === "/v1/status"
            ? "status"
            : url.pathname === "/v1/frames"
              ? "stream"
              : ["/v1/commands", "/v1/profile/export"].includes(url.pathname)
                ? "cdp"
                : null;
        if (!scope) throw new Error("View only");
        const send = async (grant: Grant) => {
          const headers = new Headers(init?.headers);
          headers.delete("authorization");
          headers.set(tokenHeader, grant.access.pass);
          return fetch(grant.viewerUrl + url.pathname + url.search, {
            ...init,
            headers,
            // End long reads at refresh so the relay reconnects through
            // ownership validation and gets a fresh pass before expiry.
            signal:
              scope === "stream"
                ? AbortSignal.any([
                    ...(init?.signal ? [init.signal] : []),
                    AbortSignal.timeout(
                      Math.max(0, grant.access.refreshAt - Date.now()),
                    ),
                  ])
                : init?.signal,
            redirect: "error",
          });
        };
        const grant = await this.grant(scope);
        const response = await send(grant);
        if (response.status !== 401 && response.status !== 403) return response;
        await response.body?.cancel();
        return send(await this.grant(scope, grant));
      },
    });
  }
}
