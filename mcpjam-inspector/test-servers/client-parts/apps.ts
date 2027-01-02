/**
 * The fixture's three MCP Apps. Each is static HTML with a heading, one button
 * and a status line, and reaches nothing over the network. Its inline script
 * is the View side of the MCP Apps handshake (`ui/initialize`, then
 * `ui/notifications/initialized` and the content height), and the button asks
 * the host to call `record_app_click`, so the server can tell a click inside
 * the App from none. The tally App also registers a WebMCP tool, `read_tally`,
 * which a run reaches through `widget_call_tool`.
 */

export const APP_IDS = ["board", "panel", "tally"] as const;
export type AppId = (typeof APP_IDS)[number];

const APPS: Record<AppId, { title: string; button: string }> = {
  board: { title: "Client parts board", button: "Press the board button" },
  panel: { title: "Client parts panel", button: "Press the panel button" },
  tally: { title: "Client parts tally", button: "Add one to the tally" },
};

/** The MCP Apps revision the View names in `ui/initialize`. */
const UI_PROTOCOL_VERSION = "2026-01-26";

/** Registered only where the host offers WebMCP, as MCPJam's run page and Playground do. */
const TALLY_TOOL = `
  if (document.modelContext) {
    document.modelContext.registerTool({
      name: "read_tally",
      description: "Reads how many times the tally button was pressed in this App.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => ({ app, presses }),
    });
  }`;

export function appUri(app: AppId): string {
  return `ui://client-parts/${app}.html`;
}

export function appTitle(app: AppId): string {
  return APPS[app].title;
}

export function appHtml(app: AppId): string {
  const { title, button } = APPS[app];
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title></head>
<body>
<main>
<h1>${title}</h1>
<button type="button">${button}</button>
<p role="status"></p>
</main>
<script>
(() => {
  const app = ${JSON.stringify(app)};
  const status = document.querySelector("[role=status]");
  const pending = new Map();
  let nextId = 1;
  let presses = 0;
  const send = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  window.addEventListener("message", ({ data, source }) => {
    if (source !== window.parent || !data || data.jsonrpc !== "2.0") return;
    if (!data.method && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(data.error);
      else resolve(data.result);
    } else if (data.method === "ping" || data.method === "ui/resource-teardown") {
      send({ id: data.id, result: {} });
    }
  });
  document.querySelector("button").addEventListener("click", () => {
    presses += 1;
    request("tools/call", { name: "record_app_click", arguments: { app } }).then(
      () => { status.textContent = "Click recorded"; },
      (error) => { status.textContent = "The click was not recorded: " + error.message; },
    );
  });
  request("ui/initialize", {
    appInfo: { name: "client-parts-" + app, version: "1.0.0" },
    appCapabilities: {},
    protocolVersion: ${JSON.stringify(UI_PROTOCOL_VERSION)},
  }).then(
    () => {
      send({ method: "ui/notifications/initialized", params: {} });
      send({
        method: "ui/notifications/size-changed",
        params: { height: document.documentElement.scrollHeight },
      });
    },
    (error) => { status.textContent = "The host refused the App: " + error.message; },
  );${app === "tally" ? TALLY_TOOL : ""}
})();
</script>
</body>
</html>`;
}
