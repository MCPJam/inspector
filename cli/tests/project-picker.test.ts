import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import {
  canPromptForProject,
  projectFromAnswer,
  promptForProject,
} from "../src/lib/project-picker.js";
import { CliError } from "../src/lib/output.js";

const PROJECTS = [
  { id: "proj-a", name: "Alpha" },
  { id: "2", name: "Beta" },
  { id: "proj-c", name: "Gamma" },
];

async function answering<T>(
  typed: string,
  run: () => Promise<T>,
): Promise<{ result: T | Error; stderr: string }> {
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const write = process.stderr.write;
  const input = new PassThrough();
  let stderr = "";
  Object.defineProperty(process, "stdin", { value: input, configurable: true });
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const pending = run().catch((error: Error) => error);
    for (const line of typed.split("\n")) {
      await new Promise((resolve) => setImmediate(resolve));
      if (line) input.write(`${line}\n`);
    }
    input.end();
    return { result: await pending, stderr };
  } finally {
    process.stderr.write = write;
    Object.defineProperty(process, "stdin", stdin);
  }
}

test("an answer is an id first, then a position in the list", () => {
  assert.equal(projectFromAnswer(" 1 ", PROJECTS)?.id, "proj-a");
  assert.equal(projectFromAnswer("proj-c", PROJECTS)?.id, "proj-c");
  assert.equal(projectFromAnswer("2", PROJECTS)?.name, "Beta");
  for (const answer of ["0", "4", "1.5", "-1", "Alpha"]) {
    assert.equal(projectFromAnswer(answer, PROJECTS), undefined);
  }
});

test("the prompt lists every project and asks again after a bad answer", async () => {
  const { result, stderr } = await answering("9\n3", () =>
    promptForProject(PROJECTS),
  );
  assert.deepEqual(result, PROJECTS[2]);
  assert.match(stderr, /1\. Alpha \(proj-a\)/);
  assert.match(stderr, /Enter a number from 1 to 3/);
});

test("closing the prompt, or having no projects, is PROJECT_REQUIRED", async () => {
  for (const projects of [PROJECTS, []]) {
    const { result } = await answering("", () => promptForProject(projects));
    assert.ok(result instanceof CliError);
    assert.equal(result.code, "PROJECT_REQUIRED");
    assert.deepEqual(result.details, { projects });
  }
});

test("JSON output never prompts", () => {
  assert.equal(canPromptForProject("json"), false);
});
