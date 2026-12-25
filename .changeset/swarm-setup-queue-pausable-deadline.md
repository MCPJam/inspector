---
"@mcpjam/inspector": patch
---

Exclude MCPJam request-queue wait time from Swarm setup's 90-second limit (with a 15-minute total cap), throttle concurrent setups when a server request limit is configured, avoid retrying queue-caused setup failures into the same queue, and report queue errors accurately without blaming the user's MCP server.
