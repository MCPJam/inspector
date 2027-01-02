import { build, loadConfigFromFile, mergeConfig } from "vite";
const { config } = await loadConfigFromFile({command:"build",mode:"production"}, "vite.main.config.ts");
await build(mergeConfig(config, { configFile:false, logLevel:"warn", build:{ outDir:".vite/build", emptyOutDir:true, minify:true } }));
