/**
 * Starts every driver fixture in one process for the Python tests:
 *
 *   node --import tsx sdk/tests/driver/fixtures/serve.ts
 *
 * It prints one JSON line with the fixture URLs, then runs until stdin
 * closes. The LLM script comes from `SCRIPTED_LLM_SCRIPT` (a JSON array of
 * rules). A request to `<mcpjam>/__calls` returns the eval-run call counts.
 */
import { startFakeMcpjam } from "./fake-mcpjam.js";
import { startMrtrServer } from "./mrtr-server.js";
import { startScriptedLlm, type ScriptRule } from "./scripted-llm.js";

const script = JSON.parse(
  process.env.SCRIPTED_LLM_SCRIPT ?? "[]"
) as ScriptRule[];
const [llm, mcpjam, mrtr] = await Promise.all([
  startScriptedLlm(script),
  startFakeMcpjam(),
  startMrtrServer(),
]);
process.stdout.write(
  `${JSON.stringify({ llm: llm.baseUrl, mcpjam: mcpjam.baseUrl, mrtr: mrtr.url })}\n`
);
const shutdown = async () => {
  await Promise.allSettled([llm.close(), mcpjam.close(), mrtr.close()]);
  process.exit(0);
};
process.stdin.on("end", () => void shutdown());
process.stdin.resume();
