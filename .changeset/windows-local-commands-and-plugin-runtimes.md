---
"@mcpjam/inspector": patch
---

Fixes for local computer commands and for plugins on Windows.

- A local computer command that times out or is cancelled now returns within about 5 seconds on every platform, even when a process it started is still running. Before, a process that kept the command's output open could hang the tool call.
- On Windows, timing out or cancelling a command also ends the processes it started that Git Bash can see, including ones still running after the shell exited. A native process started by another native process, or one that clears its environment, can keep running.
- On Windows, a plugin whose runtime, such as `uvx` or `npx`, is not installed now gets the same "isn't installed on this computer" message as on macOS and Linux, instead of a bare spawn error. Runtimes in quoted `PATH` entries and extensionless scripts are found as the launch itself finds them.
