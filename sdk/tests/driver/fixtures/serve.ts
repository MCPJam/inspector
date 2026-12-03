/**
 * Starts every driver fixture in one process for the Python tests:
 *
 *   node --import tsx sdk/tests/driver/fixtures/serve.ts
 *
 * It prints one JSON line with the fixture URLs, then runs until stdin
 * closes. The LLM script comes from `SCRIPTED_LLM_SCRIPT` (a JSON array of
 * rules). A request to `<mcpjam>/__calls` returns the eval-run call counts.
 * The fake MCPJam's leases point at the scripted LLM, so `mcpjam/openai/…`
 * models and `EvalSuite.runWithClient` (saved client "My client") work too.
 */
import { startFakeMcpjam } from "./fake-mcpjam.js";
import { startMrtrServer } from "./mrtr-server.js";
import { startScriptedLlm, type ScriptRule } from "./scripted-llm.js";

const script = JSON.parse(
  process.env.SCRIPTED_LLM_SCRIPT ?? "[]"
) as ScriptRule[];
const [llm, mrtr] = await Promise.all([
  startScriptedLlm(script),
  startMrtrServer(),
]);
const mcpjam = await startFakeMcpjam({ modelProxyUrl: llm.baseUrl });
process.stdout.write(
  `${JSON.stringify({ llm: llm.baseUrl, mcpjam: mcpjam.baseUrl, mrtr: mrtr.url })}\n`
);
const shutdown = async () => {
  await Promise.allSettled([llm.close(), mcpjam.close(), mrtr.close()]);
  process.exit(0);
};
process.stdin.on("end", () => void shutdown());
process.stdin.resume();
