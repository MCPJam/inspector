---
"@mcpjam/inspector": patch
---

The web app now records one `billing_error_shown` analytics event for each billing or limit refusal a person sees: the credits, guest, eval-iteration and native harness dialogs, the chat's billing banners, and eval runs the organization cannot pay for. A `billing_error_action` event records what they did next (buy credits, upgrade, ask an owner, use their own key, sign in, contact sales, switch client or dismiss). Both carry closed values only, and desktop and shared-link sessions send them through the strict relay.
