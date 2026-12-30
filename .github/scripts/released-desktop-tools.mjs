// A disposable MCP server for the stock desktop. Keep this helper dependency
// free so the native runner can exercise the release without an npm install.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const host = "127.0.0.1";

// The renderer never supplies the receipt. Seeing it under Response proves the
// result made the trip back from this fixture, beyond merely clicking Run.
export function echoSession() {
  const text = randomUUID();
  let initialized = false;
  let listed = false;
  let armed = false;
  let receipt;
  let invalid = false;
  function result(method, params) {
    if (method === "initialize") {
      initialized = true;
      return {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "native-echo", version: "1.0.0" },
      };
    }
    if (!initialized) return;
    if (method === "ping") return {};
    if (method === "tools/list") {
      listed = true;
      return {
        tools: [
          {
            name: "echo",
            description: "Echo one synthetic string.",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
              additionalProperties: false,
            },
          },
        ],
      };
    }
    if (method !== "tools/call") return;
    if (
      !armed ||
      !listed ||
      receipt ||
      params?.name !== "echo" ||
      params.arguments?.text !== text ||
      Object.keys(params.arguments).length !== 1
    ) {
      invalid = true;
      return;
    }
    receipt = randomUUID();
    return {
      content: [
        { type: "text", text: JSON.stringify({ echo: text, receipt }) },
      ],
    };
  }
  return {
    text,
    result,
    arm() {
      armed = true;
    },
    listed: () => listed,
    receipt: () => (invalid ? undefined : receipt),
  };
}

export async function startEcho() {
  const session = echoSession();
  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 5000 },
    async (request, response) => {
      const end = (status) => response.writeHead(status).end();
      if (
        request.headers.host !== host + ":" + server.address()?.port ||
        request.url !== "/mcp" ||
        request.headers.origin !== undefined
      )
        return end(404);
      if (request.method !== "POST") return end(405);
      if (
        request.headers.authorization !== undefined ||
        request.headers.cookie !== undefined ||
        request.headers["content-type"]?.split(";")[0] !== "application/json"
      )
        return end(400);
      try {
        let body = "";
        request.setEncoding("utf8");
        for await (const chunk of request) {
          if (body.length + chunk.length > 32768) return end(413);
          body += chunk;
        }
        const { jsonrpc, id, method, params } = JSON.parse(body);
        if (jsonrpc !== "2.0") return end(400);
        if (id === undefined && method === "notifications/initialized")
          return end(202);
        if (
          !Number.isSafeInteger(id) &&
          !(typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id))
        )
          return end(400);
        const result = session.result(method, params);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            ...(result
              ? { result }
              : { error: { code: -32601, message: "Unsupported request" } }),
          }),
        );
      } catch {
        // Malformed input never enters a log, including the JSON.parse message.
        if (!response.headersSent) end(400);
        else response.destroy();
      }
    },
  );
  server.listen(0, host);
  await once(server, "listening");
  return {
    ...session,
    port: server.address().port,
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

// Serialized for the attached top-level renderer. Only a boolean crosses
// back. Do not inspect sessions, storage, network payloads or React internals.
export function rendererStep(stage, port, text, receipt) {
  if (window.isElectronPackaged !== true || window !== window.top) return false;
  const one = (selector, label, root = document) => {
    const nodes = [...root.querySelectorAll(selector)].filter(
      (el) =>
        el.checkVisibility({ visibilityProperty: true }) &&
        !el.closest('[aria-hidden="true"],[inert]') &&
        (label === undefined || el.textContent.trim() === label),
    );
    return nodes.length === 1 ? nodes[0] : undefined;
  };
  const click = (el) => {
    if (!el || el.disabled || el.getAttribute("aria-disabled") === "true")
      return false;
    el.click();
    return true;
  };
  const fill = (input, value) => {
    if (!input || input.disabled || input.readOnly || input.value !== "")
      return false;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };
  const nav = (label) => one('button[data-sidebar="menu-button"]', label);
  const dialog = one('[role="dialog"]');
  if (stage === "tools" || stage === "add") {
    if (dialog) {
      const close = one(
        'button[aria-label="Close onboarding"]',
        undefined,
        dialog,
      );
      const welcome = one("h2", "Welcome to MCPJam", dialog);
      if (close) click(close);
      else if (welcome) click(one("button", "Get started", dialog));
      return false;
    }
    // The signed-out header exposes both the server picker and guest
    // account actions. Never continue if a signed-in profile is present.
    if (!one("header button", "Create account")) return false;
    if (stage === "tools") return click(nav("Tools"));
    if (!/\/tools\/?$/.test(location.pathname)) return false;
    const add = one("header button span", "Add Server");
    return click(add?.closest("button"));
  }
  if (!/\/tools\/?$/.test(location.pathname)) return false;
  if (stage === "fill" || stage === "connect") {
    if (!dialog || !one("h2", "Add MCP Server", dialog)) return false;
    const name = one('input[placeholder="my-mcp-server"]', undefined, dialog);
    const url = one(
      'input[placeholder="http://localhost:8080/mcp"]',
      undefined,
      dialog,
    );
    const auth = one('[aria-label="Authentication"]', undefined, dialog);
    if (
      !name ||
      !url ||
      !["Auto", "No Authentication"].includes(auth?.textContent.trim())
    )
      return false;
    const address = "http://127.0.0.1:" + port + "/mcp";
    if (stage === "fill")
      return fill(name, "native-echo") && fill(url, address);
    return (
      name.value === "native-echo" &&
      url.value === address &&
      click(one("button", "Add Server", dialog))
    );
  }
  if (
    dialog ||
    !one("header button", "Create account") ||
    !one('header button[aria-current="true"] span', "native-echo") ||
    !one('button[title="Refresh tools"]')
  )
    return false;
  const selected = one('button[title="Switch tool"] code', "echo");
  if (stage === "select") return !!selected || click(one("code", "echo"));
  if (!selected) return false;
  const field = one('input[placeholder="Enter text"]');
  if (stage === "argument") return fill(field, text);
  if (stage === "run")
    return field?.value === text && click(one("button", "Run"));
  if (stage === "response" && receipt) {
    const panel = one("h2", "Response")?.parentElement.parentElement
      .parentElement;
    return (
      !!panel &&
      panel.innerText.includes(receipt) &&
      panel.innerText.includes(text)
    );
  }
  return false;
}

export async function exerciseTools(probe) {
  // The caller owns the hosted-runner and verified-binary launch gates.
  const fixture = await startEcho();
  let stage = "initial";
  try {
    const deadline = performance.now() + 60000;
    for (stage of [
      "tools",
      "add",
      "fill",
      "connect",
      "select",
      "argument",
      "run",
      "response",
    ]) {
      if (stage === "run") fixture.arm();
      for (;;) {
        if (performance.now() >= deadline) throw new Error("deadline");
        const receipt = fixture.receipt();
        const ready =
          stage === "response"
            ? !!receipt
            : stage !== "select" || fixture.listed();
        if (ready) {
          const args = JSON.stringify([
            stage,
            fixture.port,
            fixture.text,
            receipt,
          ]);
          const done = await probe.evaluate(
            "(" + rendererStep.toString() + ")(..." + args + ")",
          );
          if (
            done === true &&
            performance.now() < deadline &&
            (stage !== "response" || fixture.receipt() === receipt)
          )
            break;
        }
        await sleep(150);
      }
    }
    return { toolDispatch: "echo_rendered" };
  } catch {
    // Never propagate CDP, fixture or renderer errors from the disposable job.
    const failure =
      stage === "response" && !fixture.receipt() ? "dispatch" : stage;
    throw new Error("Desktop tools probe failed at " + failure);
  } finally {
    await fixture.close();
  }
}
