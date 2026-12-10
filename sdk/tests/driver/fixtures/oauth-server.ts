/**
 * The shared mock MCP and authorization servers (`createMockOAuthServer`),
 * served over real HTTP on two loopback origins, so a client in another
 * process reaches them through its own network stack. DCR is offered, and the
 * MCP endpoint also takes the static credential `X-Fixture-Key: fixture-key`.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

import type { OAuthHttpRequest } from "../../../src/oauth/state-machines/types.js";
import { createMockOAuthServer } from "../../support/mock-oauth-as.js";

export const FIXTURE_STATIC_CREDENTIAL = {
  headerName: "X-Fixture-Key",
  value: "fixture-key",
};

const listen = async (server: http.Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const readBody = (request: http.IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (raw += chunk));
    request.on("end", () => resolve(raw));
    request.on("error", reject);
  });

export async function startOAuthFixture(
  options: {
    authorizationResponse?:
      | "one"
      | "duplicate"
      | "duplicate-state"
      | "duplicate-state-different"
      | "plain"
      | "no-redirect";
  } = {}
): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  // Both origins answer through the mock, which needs both URLs first.
  let route: (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ) => Promise<void> = async (_req, res) => {
    res.writeHead(503).end();
  };
  const listener: http.RequestListener = (req, res) => {
    route(req, res).catch((error: unknown) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(error));
    });
  };
  const mcpServer = http.createServer(listener);
  const authServer = http.createServer(listener);
  const [mcpOrigin, authOrigin] = await Promise.all([
    listen(mcpServer),
    listen(authServer),
  ]);
  const url = `${mcpOrigin}/mcp`;
  const mock = createMockOAuthServer({
    serverUrl: url,
    authServerBase: authOrigin,
    acceptStaticCredential: FIXTURE_STATIC_CREDENTIAL,
  });

  route = async (req, res) => {
    const host = `http://${req.headers.host ?? ""}`;
    const target = new URL(req.url ?? "/", host);
    const raw = await readBody(req);
    const contentType = String(req.headers["content-type"] ?? "");
    // The mock reads `Authorization` by its canonical name.
    const headers = Object.fromEntries(
      Object.entries(req.headers).map(([key, value]) => [
        key === "authorization" ? "Authorization" : key,
        String(value),
      ])
    );
    const request: OAuthHttpRequest = {
      method: req.method ?? "GET",
      url: `${host}${req.url ?? "/"}`,
      headers,
      body: raw && contentType.includes("json") ? JSON.parse(raw) : raw,
    };
    if (options.authorizationResponse === "plain") {
      if (target.pathname === "/mcp") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
      } else {
        res.writeHead(404).end();
      }
      return;
    }
    if (options.authorizationResponse && target.pathname === "/authorize") {
      if (options.authorizationResponse === "no-redirect") {
        res
          .writeHead(200, { "content-type": "text/html" })
          .end("<html>Sign in</html>");
        return;
      }
      const callback = new URL(target.searchParams.get("redirect_uri")!);
      const state = target.searchParams.get("state")!;
      callback.searchParams.set("state", state);
      callback.searchParams.append("code", "test-code");
      if (options.authorizationResponse === "duplicate") {
        callback.searchParams.append("code", "test-code");
      } else if (options.authorizationResponse === "duplicate-state") {
        callback.searchParams.append("state", state);
      } else if (
        options.authorizationResponse === "duplicate-state-different"
      ) {
        callback.searchParams.append("state", "other-state");
      }
      res.writeHead(302, { location: callback.href }).end();
      return;
    }
    const answer = await mock.executor(request);
    res.writeHead(answer.status, answer.headers);
    res.end(answer.body === undefined ? "" : JSON.stringify(answer.body));
  };

  const close = (server: http.Server) =>
    new Promise<void>((resolve) => server.close(() => resolve()));
  return {
    url,
    close: async () => {
      await Promise.all([close(mcpServer), close(authServer)]);
    },
  };
}
