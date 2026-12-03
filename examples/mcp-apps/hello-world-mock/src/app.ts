import { App } from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "Hello World", version: "1.0.0" });

if (window.parent !== window) {
  void app.connect().catch((error: unknown) => {
    console.error("MCP Apps host connection failed.", error);
  });
}
