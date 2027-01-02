import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { checkProperty } from "@mcpjam/testing/property";
import { createStackParser, nodeStackLineParser, normalizeUrlToBase } from "@sentry/core";
import { build } from "vite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import mainConfig from "../vite.main.config";

const { init, send } = vi.hoisted(() => ({ init: vi.fn(), send: vi.fn(async () => ({})) }));
vi.mock("@sentry/electron/main", () => ({
  init,
  IPCMode: { Both: 3 },
  childProcessIntegration: vi.fn(),
  makeElectronTransport: () => ({ send, flush: async () => true }),
}));
import { initDesktopSentry } from "./strict-sentry";

const SECRET = "PRIVATE_SENTINEL";
const DEBUG_ID = "01234567-89ab-cdef-0123-456789abcdef";
const THROW = "throw new TypeError(detail.reason)";
const root = realpathSync(mkdtempSync(join(tmpdir(), "desktop chunks-")));
const output = join(root, ".vite/build");
let chunk = "";

// The packaged build's own output options, so a change to how desktop chunks
// are named fails here instead of silently dropping their frames again.
beforeAll(async () => {
  const config = await (mainConfig as (env: object) => { build: { rollupOptions: { output: object } } })(
    { command: "build", mode: "production" },
  );
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/main.ts"), `export const start = () => import("./app");\n`);
  writeFileSync(
    join(root, "src/app.ts"),
    `export function fail(reason: string): never {\n  const detail = { reason };\n  ${THROW};\n}\n`,
  );
  await build({
    configFile: false,
    root,
    logLevel: "silent",
    build: {
      outDir: output,
      sourcemap: true,
      minify: false,
      lib: { entry: join(root, "src/main.ts"), formats: ["cjs"] },
      rollupOptions: { output: config.build.rollupOptions.output },
    },
  });
  chunk = readdirSync(output).find((name) => /^app-.*\.cjs$/.test(name)) ?? "";
  const path = join(output, chunk);
  writeFileSync(path, `${readFileSync(path, "utf8")}\n//# debugId=${DEBUG_ID}\n`);
}, 60_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  init.mockClear();
  send.mockClear();
});

interface Sent {
  message?: string;
  exception?: { values: { type: string; stacktrace?: { frames: { filename: string; lineno: number; colno?: number }[] } }[] };
  tags: Record<string, unknown>;
  debug_meta?: unknown;
}

function desktopTransport() {
  initDesktopSentry({ release: "3.40.0", packaged: true, root });
  const transport = init.mock.calls[0][0].transport({});
  return async (event: object): Promise<Sent> => {
    send.mockClear();
    await transport.send([{}, [[{ type: "event" }, event]]]);
    const [[[, [[, payload]]]]] = send.mock.calls as unknown as [[[object, [[object, Sent]]]]];
    return payload;
  };
}

/** What Electron's SDK hands the transport: parsed, then made relative to the app. */
function capturedFrames(stack: string) {
  return createStackParser(nodeStackLineParser())(stack).map((frame) => ({
    ...frame,
    filename: frame.filename && normalizeUrlToBase(frame.filename, root),
  }));
}

it("keeps the stack of an error thrown in the embedded server's chunk, mapped to its source", async () => {
  const { start } = createRequire(import.meta.url)(join(output, "main.cjs"));
  const error = await start().then((app: { fail(reason: string): never }) => app.fail(SECRET)).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TypeError);
  const sent = await desktopTransport()({
    exception: { values: [{ type: "TypeError", value: SECRET, stacktrace: { frames: capturedFrames(error.stack) } }] },
  });

  const filename = `app:///.vite/build/${chunk}`;
  const [frame] = (sent.exception?.values[0].stacktrace?.frames ?? []).slice(-1);
  expect(frame).toMatchObject({ filename });
  const map = new TraceMap(readFileSync(join(output, `${chunk}.map`), "utf8"));
  expect(originalPositionFor(map, { line: frame.lineno, column: (frame.colno ?? 0) - 1 })).toMatchObject({
    source: "../../src/app.ts",
    line: 3,
  });
  expect(sent.debug_meta).toEqual({ images: [{ type: "sourcemap", code_file: filename, debug_id: DEBUG_ID }] });
  expect(sent.tags.stack_state).toBe("retained");
  expect(JSON.stringify(sent)).not.toContain(SECRET);
  expect(JSON.stringify(sent)).not.toContain(root);
});

it("keeps exactly the frames of this build's bundles and explains every stack it does not send", async () => {
  const report = desktopTransport();
  const owned = ["main.cjs", chunk];
  const foreign = [
    `app:///.vite/build/${SECRET}-AbCd1234.cjs`,
    `app:///.vite/build/../${chunk}`,
    `app:///${SECRET}/.vite/build/main.cjs`,
    `/Users/${SECRET}/.vite/build/main.cjs`,
    `node:internal/${SECRET}`,
  ];
  const { saw } = await checkProperty(
    async (draw) => {
      const values = draw.list(2, () => ({
        type: "TypeError",
        value: SECRET,
        stacktrace: {
          frames: draw.list(4, () => {
            const mine = draw.choice(1) === 1;
            const name = mine ? `app:///.vite/build/${draw.pick(owned)}` : draw.pick(foreign);
            return { mine, filename: name, function: SECRET, lineno: 1 + draw.choice(300_000), colno: 1 + draw.choice(7_000_000) };
          }),
        },
      }));
      const sent = await report({
        ...(values.length ? { exception: { values } } : { message: SECRET }),
        // An event cannot name its own state.
        tags: { stack_state: SECRET },
      });
      const all = values.flatMap((value) => value.stacktrace.frames);
      const expected = all.filter((frame) => frame.mine)
        .map(({ filename, lineno, colno }) => ({ filename, in_app: true, lineno, colno }));
      const actual = (sent.exception?.values ?? []).flatMap((value) => value.stacktrace?.frames ?? []);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return "sent other frames than the build's own";
      const state = expected.length ? "retained" : all.length ? "withheld" : values.length ? "missing" : "inapplicable";
      draw.saw(state);
      if (sent.tags.stack_state !== state) return `called a ${state} stack ${String(sent.tags.stack_state)}`;
      if (!values.length && sent.exception) return "invented an exception for a message";
      if (JSON.stringify(sent).includes(SECRET)) return "sent private text";
    },
    { runs: 600, seed: 21376 },
  );
  for (const state of ["retained", "withheld", "missing", "inapplicable"]) expect(saw[state]).toBeGreaterThan(20);
});
