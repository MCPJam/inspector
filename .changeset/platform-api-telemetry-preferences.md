---
"@mcpjam/cli": patch
"@mcpjam/sdk": patch
---

The CLI and Node SDK now pass telemetry opt-outs to MCPJam Cloud during commands, eval setup, reporting and model lease requests. Required run starts and usage accounting still work. Upload settings and requests to self-hosted servers stay unchanged.
