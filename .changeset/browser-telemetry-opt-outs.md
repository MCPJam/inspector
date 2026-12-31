---
"@mcpjam/inspector": patch
---

The Inspector now honors browser Do Not Track in both PostHog and Sentry. Local npm and Docker installs no longer send browser exceptions. A saved PostHog opt-in cannot override a server or build opt-out.
