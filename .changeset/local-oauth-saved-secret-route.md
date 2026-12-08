---
"@mcpjam/inspector": patch
---

Local Inspector still signs in to authorization servers on your own machine or network when a project server has a saved client secret. The person who added the server signs in from the browser as before; other members see why they can't before sign-in starts, instead of an error afterwards.
