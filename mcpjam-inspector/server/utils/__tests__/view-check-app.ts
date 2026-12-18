import { build } from "esbuild";

/**
 * A real MCP App (ext-apps `App`) for view tool checks and view context. Its
 * view publishes WebMCP tools, the ones `widget_tools` lists: `read_view`
 * (read-only), `open_part` (not read-only) and `slow_view` (read-only, never
 * answers). "Pick bolt" sends model context, as `app.updateModelContext` does.
 */
export async function buildViewCheckAppHtml(): Promise<string> {
  const bundle = await build({
    stdin: {
      contents: `
    import { App } from '@modelcontextprotocol/ext-apps';
    const app = new App({ name: 'parts-view', version: '1' });
    await app.connect();
    let picked = 'none';
    let count = 0;
    document.body.innerHTML = '<main><h1>Parts</h1><p>Picked none</p><button>Pick bolt</button></main>';
    document.querySelector('button').addEventListener('click', async () => {
      picked = 'bolt';
      count += 1;
      document.querySelector('p').textContent = 'Picked bolt';
      await app.updateModelContext({
        content: [{ type: 'text', text: 'Selected part: bolt' }],
        structuredContent: { picked, count },
      });
    });
    const tools = document.modelContext;
    await tools.registerTool({
      name: 'read_view', description: 'Read the parts board', annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: { verbose: { type: 'boolean' } } },
      execute: async (input) => ({ picked, count, ...(input.verbose ? { note: 'Shown on the parts board' } : {}) }),
    });
    await tools.registerTool({
      name: 'open_part', description: 'Open a part', inputSchema: { type: 'object' },
      execute: async () => ({ opened: true }),
    });
    await tools.registerTool({
      name: 'slow_view', description: 'Never answers', annotations: { readOnlyHint: true },
      inputSchema: { type: 'object' }, execute: () => new Promise(() => {}),
    });`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
  });
  return `<html><head></head><body><script type="module">${bundle.outputFiles[0]!.text}</script></body></html>`;
}
