---
"@mcpjam/inspector": patch
---

The `/upgrade` page now reports `upgrade_payment_failed` when the card form (`reason: "form_load_failed"`) or the plan-change total (`reason: "quote_load_failed"`) doesn't load.
