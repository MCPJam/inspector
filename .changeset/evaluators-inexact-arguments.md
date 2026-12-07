---
"@mcpjam/evaluators": minor
---

A tool call can carry `inexactArguments`: its arguments were cut short or redacted before grading. It still counts as a call of its tool, but nothing grades its arguments. The matcher pairs it only with an expected call that compares no arguments and never reports it as called with the wrong ones. `toolCalledWith` and `toolInputMatches` leave a shortfall it could fill unscored, and `argumentsMatchToolSchema` and `noRepeatedIdenticalCall` skip it.
