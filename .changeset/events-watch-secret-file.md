---
"@mcpjam/cli": minor
"@mcpjam/sdk": minor
---

Add `--secret-file <path>` to `mcpjam events watch`, with the same rules as `events subscribe`: read a valid `whsec_` secret from the file, or generate one and write it with mode 0600; the secret is never printed. Webhook mode only. Pass the secret of a gateway that verifies deliveries on the receiver's behalf, with the gateway's source URL as `--public-url`, so watch can sit behind it. `MemoryEventInbox` gains a `webhookSecret` option that every slot uses instead of a generated secret; a fixed secret cannot be rotated.
