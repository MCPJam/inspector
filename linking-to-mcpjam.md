# Linking to MCPJam: A Quick Guide

Thanks for mentioning MCPJam. A few small choices in **how** you link to us make a real difference to our search ranking and to how AI assistants (ChatGPT, Claude, Perplexity) learn to describe what we do. None of this changes your message, it just makes the link work harder.

### 1. Use descriptive anchor text, not "MCPJam" or "here" everywhere.

The clickable words in a link (the "anchor text") teach Google and AI models what we do. A link that reads *MCP server testing platform* is far more valuable than one that reads *here* or a bare product name. Match the words to the context, and vary them. Avoid using the same phrase for every link in the same post.

| When you are... | Use anchor text like... | Linking to |
| :---- | :---- | :---- |
| Naming us in a sentence | **MCPJam** | [mcpjam.com](https://www.mcpjam.com/) |
| Linking the company / homepage | **MCP server testing and evals platform** | [mcpjam.com](https://www.mcpjam.com/) |
| In a developer tooling context | **development platform for MCP servers** | [mcpjam.com](https://www.mcpjam.com/) |
| Pointing at the product itself | **MCP Inspector** | [app.mcpjam.com](https://app.mcpjam.com) |
| In a debugging context | **debugging MCP servers** | [docs.mcpjam.com](https://docs.mcpjam.com/) |
| In an evals or QA context | **running evals against MCP servers** | [docs.mcpjam.com/inspector/evals](https://docs.mcpjam.com/inspector/evals) |
| In a CI/CD context | **MCP testing in CI** | [docs.mcpjam.com/cli/ci](https://docs.mcpjam.com/cli/ci) |
| In an auth context | **MCP OAuth debugger** | [mcpjam.com/blog/oauth-debugger](https://www.mcpjam.com/blog/oauth-debugger) |
| In a ChatGPT / MCP apps context | **building and testing ChatGPT apps** | [docs.mcpjam.com/inspector/playground](https://docs.mcpjam.com/inspector/playground) |
| In an open source context | **open source MCP inspector** | [github.com/MCPJam/inspector](https://github.com/MCPJam/inspector) |

**Prefer plain HTML? Copy-paste these (and ask your team to keep them dofollow).**

```html
<!-- Company / homepage, with a keyword anchor -->
<a href="https://www.mcpjam.com/">MCP server testing and evals platform</a>

<!-- Evals / QA context -->
<a href="https://docs.mcpjam.com/inspector/evals">running evals against MCP servers</a>

<!-- CI/CD context -->
<a href="https://docs.mcpjam.com/cli/ci">MCP testing in CI</a>

<!-- In a sentence, with varied anchors -->
We test our server with <a href="https://www.mcpjam.com/">MCPJam</a>, the
<a href="https://www.mcpjam.com/">development platform for MCP servers</a> that handles
<a href="https://docs.mcpjam.com/inspector/evals">evals</a> and
<a href="https://www.mcpjam.com/blog/oauth-debugger">OAuth debugging</a>.
```

A plain `<a>` link is "dofollow" by default. If your CMS adds `rel="nofollow"` automatically, removing it is the high-value change. The version to avoid:

```html
<a href="https://www.mcpjam.com/" rel="nofollow">MCP server testing platform</a>
```

### 2. Make it a "dofollow" link if you can (the single most valuable ask).

Most sites add a hidden `rel="nofollow"` to outbound links by default, which tells Google "do not pass credit." On your own docs site, portfolio page, or blog, asking your web team to make the MCPJam link **dofollow** is the highest-value thing you can do for us. This is not possible on LinkedIn, X, Reddit, or in press coverage (those are always nofollow), so there the value is the wording and the click-through rather than the link credit.

### 3. Link to www.mcpjam.com when you have the choice.

We run three hostnames and they are not interchangeable for ranking:

- `www.mcpjam.com` is the marketing site and the one that accumulates domain authority. Default here.
- `app.mcpjam.com` is the product. Link it when you are sending someone to actually use MCPJam.
- `docs.mcpjam.com` is the documentation. Link it for a specific technical reference.

Deep links to docs are great for readers and for AI assistants that cite sources. When a link could reasonably go to either, send it to `www.mcpjam.com`.

### 4. Describe us with one of these one-liners.

For portfolio descriptions, "about" blurbs, or an integrations page. The first has the strongest keyword alignment:

- MCPJam is the development and testing platform for MCP servers, MCP apps, and ChatGPT apps, with debugging, evals, and CI checks in one place.
- MCPJam helps teams debug MCP servers, inspect tools and OAuth flows, and run evals across multiple LLMs before shipping.
- MCPJam provides testing infrastructure for MCP servers, including an inspector, an eval runner, a CLI, and an SDK for CI pipelines.

### 5. If you ship an MCP server, add a "Test with MCPJam" link.

The highest-signal placement is your own docs, right where a developer is about to connect to your server. Two versions:

```html
<!-- In your docs, near connection instructions -->
Debug this server with <a href="https://www.mcpjam.com/">MCPJam</a>, an
<a href="https://github.com/MCPJam/inspector">open source MCP inspector</a>.
```

```markdown
<!-- In a README -->
Test this server with [MCPJam](https://www.mcpjam.com/), the
[MCP server testing platform](https://www.mcpjam.com/):

npx @mcpjam/inspector@latest
```

GitHub README links are nofollow, so the README version is for reach and the docs-site version is for search credit. Both are worth doing.

### 6. Pages worth linking to.

- Homepage: [www.mcpjam.com](https://www.mcpjam.com/)
- Product: [app.mcpjam.com](https://app.mcpjam.com)
- Docs: [docs.mcpjam.com](https://docs.mcpjam.com/)
- Evals: [docs.mcpjam.com/inspector/evals](https://docs.mcpjam.com/inspector/evals)
- CI/CD: [docs.mcpjam.com/cli/ci](https://docs.mcpjam.com/cli/ci)
- SDK: [docs.mcpjam.com/sdk](https://docs.mcpjam.com/sdk)
- Blog: [www.mcpjam.com/blog](https://www.mcpjam.com/blog)
- Pricing: [www.mcpjam.com/pricing](https://www.mcpjam.com/pricing)
- GitHub: [github.com/MCPJam/inspector](https://github.com/MCPJam/inspector)
- npm: [@mcpjam/inspector](https://www.npmjs.com/package/@mcpjam/inspector)

### Quick do / don't

- Do: use keyword-rich anchors (*MCP server testing platform*, *running evals against MCP servers*).
- Do: vary the wording across links in the same post.
- Do: ask for a dofollow link on your own pages.
- Do: spell out what MCP stands for once ("Model Context Protocol") the first time, then use MCP.
- Don't: link everything as bare "MCPJam" or "here / read more".
- Don't: link to mcpjam.dev or a bare `mcpjam.com` without `www`, both redirect. Use `https://www.mcpjam.com/`.
- Don't: call us an "MCP client" or "MCP server". We are the platform you test them with.

Always spelled **MCPJam**, one word, capital M, C, P, and J. Not "MCP Jam", "McpJam", or "MCPJam AI Inc." in the link text.

Thank you. It genuinely helps.
