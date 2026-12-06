// A stand-in for a coding-agent CLI, for the supervisor tests.
//
//   node fake-agent-cli.mjs echo   copy stdin to stdout
//   node fake-agent-cli.mjs tree   start a grandchild, print {"grandchild":pid}
//   node fake-agent-cli.mjs exit   write to stderr and exit 3
import { spawn } from "node:child_process";

const mode = process.argv[2];

if (mode === "exit") {
  process.stderr.write("fake agent: no login found\n");
  process.exit(3);
}

if (mode === "tree") {
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  process.stdout.write(`${JSON.stringify({ grandchild: grandchild.pid })}\n`);
}

if (mode === "echo") {
  process.stdin.on("data", (chunk) => process.stdout.write(chunk));
}

process.stderr.write("fake agent ready\n");
setInterval(() => {}, 1000);
