---
"@mcpjam/inspector": patch
---

Accept OpenAI forms that group their fields (`x-openai-groups`) or offer submit options such as "Allow once" and "Always allow" (`x-openai-accept-options-property`). The Playground used to refuse these forms as unsupported. Groups or submit options that name the wrong fields are still refused, and the Logs panel says which rule they break.
