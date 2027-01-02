---
"@mcpjam/sdk": patch
---

A script that ends right after an eval run no longer loses the anonymous `eval_test_run_triggered` usage event, and the Python SDK's driver sends usage events still in flight before it exits. Opt-outs work as before.
