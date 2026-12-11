import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { outputFiles } = await build({ absWorkingDir: root, entryPoints: ["mcp/src/reports/ui/app.tsx"],
  outfile: "report-app.js", bundle: true, write: false, minify: true, platform: "browser",
  jsx: "automatic", target: "es2022", define: { "process.env.NODE_ENV": '"production"' } });
const js = outputFiles.find(file => file.path.endsWith(".js"));
const css = outputFiles.find(file => file.path.endsWith(".css"));
if (!js || !css) throw new Error("Reports App needs both JavaScript and design-system styles.");
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MCPJam Reports</title><style>${css.text.replace(/<\/style/gi, "<\\/style")}</style></head><body><div id="root"></div><script type="module">${js.text.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
for (const [path, contents] of [["cli/dist/report-app.html", html],
  ["mcp/src/generated/ReportAppHtml.bundled.ts", `export const REPORT_APP_HTML = ${JSON.stringify(html)};\n`]]) {
  const target = resolve(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents);
}
