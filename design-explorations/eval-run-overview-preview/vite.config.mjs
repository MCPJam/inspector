import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "../../mcpjam-inspector/node_modules/@vitejs/plugin-react/dist/index.js";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  build: {
    cssCodeSplit: false,
    assetsInlineLimit: 100000000,
  },
});
