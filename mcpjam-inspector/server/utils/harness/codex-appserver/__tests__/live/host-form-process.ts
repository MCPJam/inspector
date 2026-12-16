import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import {
  harnessStateDirectoryPath,
  type HarnessV1NetworkSandboxSession,
  type HarnessV1SandboxProvider,
} from "@ai-sdk/harness";
import { CODEX_APPSERVER_BOOTSTRAP_DIR } from "../../codex-appserver-bootstrap.js";

const require = createRequire(import.meta.url);
const runCommand = promisify(execFile);

/** Simulate a baked box so the hosted runner launches and reattaches the shipped bridge. */
export async function startHostFormSandbox(
  directory: string,
  codexBin: string,
  laterResponses: unknown[] = [{ text: "Original operation complete." }],
) {
  const { createFakeResponsesServer } = (await import(
    /* @vite-ignore */ join(__dirname, "fake-responses-server.mjs")
  )) as {
    createFakeResponsesServer(options: {
      script: unknown[];
      strictToolNames: boolean;
    }): {
      requests: Array<{ body?: { input?: unknown[] } }>;
      listen(): Promise<string>;
      close(): Promise<void>;
    };
  };
  const model = createFakeResponsesServer({
    strictToolNames: true,
    script: [
      {
        functionCalls: [
          {
            name: "server__echo",
            namespace: "mcp__mcpjam",
            arguments: { value: "request" },
          },
        ],
      },
      ...laterResponses,
    ],
  });
  const bootstrapDir = join(
    harnessStateDirectoryPath({ sandboxHomeDir: directory }),
    CODEX_APPSERVER_BOOTSTRAP_DIR,
  );
  const codexPackage = join(bootstrapDir, "node_modules", "@openai", "codex");
  const nativePidFile = join(directory, "codex.pid");
  await mkdir(join(codexPackage, "bin"), { recursive: true });
  await writeFile(join(codexPackage, "package.json"), '{"type":"module"}');
  await writeFile(
    join(codexPackage, "bin", "codex.js"),
    `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(${JSON.stringify(codexBin)}, process.argv.slice(2), { stdio: "inherit" });
writeFileSync(${JSON.stringify(nativePidFile)}, String(child.pid));
child.on("exit", code => process.exit(code ?? 0));`,
  );
  await symlink(
    dirname(require.resolve("ws/package.json")),
    join(bootstrapDir, "node_modules", "ws"),
  );
  const modelUrl = await model.listen();
  let diagnostics = "";
  const bridges: Array<{ kill(): void; wait: Promise<{ exitCode: number }> }> =
    [];
  const env = { PATH: process.env.PATH, HOME: directory, RUST_LOG: "warn" };
  const teardown: string[] = [];
  const resolvedPorts: number[] = [];
  async function readBytes(path: string) {
    try {
      return await readFile(path);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    }
  }
  async function write(path: string, content: string | Uint8Array) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  const sandbox: HarnessV1NetworkSandboxSession = {
    id: "sandbox-1",
    description: "Local fixture for the hosted Codex bridge",
    defaultWorkingDirectory: directory,
    ports: [0],
    restricted() {
      return this;
    },
    getPortEndpoint: async ({ port }) => {
      resolvedPorts.push(port);
      return { url: `http://127.0.0.1:${port}` };
    },
    getPortUrl: async ({ port }) => `http://127.0.0.1:${port}`,
    stop: async () => {
      teardown.push("stop");
    },
    destroy: async () => {
      teardown.push("destroy");
    },
    run: async ({
      command,
      env: commandEnv,
      workingDirectory,
      abortSignal,
    }) => {
      const output = await runCommand("sh", ["-c", command], {
        cwd: workingDirectory ?? directory,
        env: { ...env, ...commandEnv },
        signal: abortSignal,
      });
      return { ...output, exitCode: 0 };
    },
    spawn: async ({ command, env: bridgeEnv, workingDirectory }) => {
      const child = spawn("sh", ["-c", `exec ${command}`], {
        cwd: workingDirectory ?? directory,
        env: { ...env, ...bridgeEnv },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stderr.on("data", (chunk) => {
        diagnostics += String(chunk);
      });
      const wait = new Promise<{ exitCode: number }>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => resolve({ exitCode: code ?? 1 }));
      });
      const kill = () => {
        child.kill("SIGTERM");
      };
      bridges.push({ kill, wait });
      return {
        pid: child.pid,
        stdout: Readable.toWeb(child.stdout),
        stderr: Readable.toWeb(child.stderr),
        wait: () => wait,
        kill: async () => {
          teardown.push("kill");
          kill();
          await wait;
        },
      };
    },
    async readTextFile({ path }) {
      return (await readBytes(path))?.toString("utf8") ?? null;
    },
    readBinaryFile: ({ path }) => readBytes(path),
    async readFile({ path }) {
      const bytes = await readBytes(path);
      return bytes ? Readable.toWeb(Readable.from([bytes])) : null;
    },
    writeTextFile: ({ path, content }) => write(path, content),
    writeBinaryFile: ({ path, content }) => write(path, content),
    async writeFile({ path, content }) {
      await write(
        path,
        new Uint8Array(await new Response(content).arrayBuffer()),
      );
    },
  };
  const provider: HarnessV1SandboxProvider = {
    specificationVersion: "harness-sandbox-v1",
    providerId: "native-form-test",
    createSession: async () => sandbox,
    resumeSession: async () => sandbox,
  };
  return {
    model,
    modelBaseUrl: `${modelUrl}/v1`,
    spawns: () => bridges.length,
    provider,
    teardown,
    resolvedPorts,
    diagnostics: () => diagnostics,
    async nativePid() {
      const pid = Number(await readFile(nativePidFile, "utf8"));
      if (!Number.isSafeInteger(pid) || pid <= 0)
        throw new Error("Missing native Codex process ID");
      process.kill(pid, 0);
      return pid;
    },
    async close() {
      try {
        const pid = await this.nativePid();
        process.kill(pid, "SIGTERM");
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            (error.code === "ENOENT" || error.code === "ESRCH")
          )
        )
          throw error;
      } finally {
        for (const bridge of bridges) bridge.kill();
        try {
          await Promise.all(bridges.map((bridge) => bridge.wait));
        } finally {
          await model.close();
        }
      }
    },
  };
}
