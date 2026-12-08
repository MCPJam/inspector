---
"@mcpjam/inspector": patch
---

Stopped and failed Playground turns now keep their trace on personal keys and on organization keys run on this machine too, labelled `mcpjam.turn.outcome=stopped` or `failed` with no message or tool content. A turn a personal key saves with its conversation after a later step failed is labelled `failed`; finished turns are labelled `completed`.
