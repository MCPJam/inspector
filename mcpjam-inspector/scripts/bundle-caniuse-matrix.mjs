// Compile the public matrix with its browser-side aliases. The server needs
// the field readers and host presets, but none of their presentation assets.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
await build({
  absWorkingDir: root,
  entryPoints: ["client/src/components/hosts/comparison/caniuse-mcp-matrix.ts"],
  outfile: "server/routes/generated/caniuse-matrix.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["@mcpjam/sdk/*", "react", "react/jsx-runtime"],
  alias: { "@/shared": join(root, "shared"), "@": join(root, "client/src") },
  loader: { ".css": "empty" },
  plugins: [
    {
      name: "public-asset-paths",
      setup(builder) {
        builder.onResolve(
          { filter: /^\/[^/]+\.(png|svg|webp)$/ },
          ({ path }) => ({ path, namespace: "asset-url" }),
        );
        builder.onLoad(
          { filter: /.*/, namespace: "asset-url" },
          ({ path }) => ({ contents: path, loader: "text" }),
        );
      },
    },
  ],
});
