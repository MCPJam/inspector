---
"@mcpjam/inspector": patch
"@mcpjam/sdk": patch
---

GPT-6.3 Astra (`gpt-6.3-astra`), which OpenAI released on 2026-12-11, is
selectable on your own or your organization's OpenAI key, with the
1,050,000-token context OpenAI documents. It leads the OpenAI group.

Token counting maps it to GPT-5, the closest id ai-tokenizer knows, and the SDK
resolves `openai/gpt-6.3-astra` to the native `gpt-6.3-astra`. The hosted
catalog does not serve it yet, so there is no hosted `openai/gpt-6.3-astra` row
and no Codex harness qualification for it.
