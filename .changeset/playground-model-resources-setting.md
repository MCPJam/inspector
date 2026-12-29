---
"@mcpjam/inspector": patch
"@mcpjam/sdk": patch
---

Choose what each client's model can do with MCP resources in the Playground. The MCP Protocol section of a client has four new switches: Lists resources, Lists UI resources, Lists resource templates and Reads resources. The SDK keeps the setting (`mcpProfile.modelResources`) when it saves or exports a client.
