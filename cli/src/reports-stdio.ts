import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import packageJson from "../package.json" with { type: "json" };
import { createCliReportsServer } from "./lib/report-plugin-server.js";

const { server } = await createCliReportsServer(packageJson.version);
await server.connect(new StdioServerTransport());
