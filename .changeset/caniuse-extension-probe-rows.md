---
"@mcpjam/inspector": minor
"@mcpjam/sdk": minor
---

caniuse.dev lists four MCP extensions, Tasks, Skills over MCP, Events and Client Credentials, with each client's probe result: Supported, Partial, Beta, Not supported or Not yet tested. A tested cell shows the client version and test date and links to the probe run; a Partial cell lists how the client differs from the spec, and a Beta cell names the flag it needs. Until the probes run, every client reads Not yet tested. The host catalog gains an optional `extensionProbeResults` list per host, and `@mcpjam/sdk/host-compat` exports the `ExtensionProbeResult` type, its schema and `proberRunUrl`. A malformed probe row is dropped rather than failing the whole catalog.
