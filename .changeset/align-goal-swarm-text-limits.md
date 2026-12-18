---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": minor
---

Lower public API, SDK, and CLI length limits for goal text (4,000 → 1,000 characters) and goal/swarm names (200 → 120 characters) to match what the backend stores. Longer text now returns a validation error naming the field and limit (for example, `goal: must be at most 1000 characters` or `name: must be at most 120 characters`). Before, text past the backend limit was silently cut and saved.
