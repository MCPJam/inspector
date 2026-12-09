# Policy review criteria (Claude connector directory)

Source: claude.com/docs/connectors/building/review-criteria ("Pre-submission checklist", captured 2026-08-19). This is what Anthropic reviewers test. Every server in the directory must meet these criteria whether it carries the community or verified label; verified review adds a functional test of each tool.

## Review pipeline context

- Submission triggers an automatic policy-compliance scan; passing servers list as community connectors.
- Anthropic escalates highly useful listings to verified review (higher touch, slower, per-tool functional testing). Escalation is automatic.
- The label is a quality signal only; it does not change runtime behavior.

## Criteria, grouped

### Tool design

| Criterion | Pass condition | Hard fail condition |
|---|---|---|
| Read/write separation | Read-only tools separate from write tools; ideally writes split by action type (create, update, delete) | One tool accepts both safe (GET, HEAD, OPTIONS) and unsafe (POST, PUT, PATCH, DELETE) methods; catch-all `api_request` tool with a `method` param. Documenting safe vs unsafe ops inside one tool's description does NOT satisfy |
| API docs reference in custom query tools | Tools accepting freeform endpoint paths / query strings / request bodies name or link the target API (e.g. "Queries the Slack Web API — see https://api.slack.com/methods") | "Makes a request to the API" with no further context. Only applies to custom query tools; fixed-endpoint tools exempt |
| Tool annotations | Every tool has `title` plus applicable hint: `readOnlyHint: true` for read-only, `destructiveHint: true` for tools that modify/delete data. These drive auto-permissions (read-only runs without per-call confirmation; destructive always prompts) | Missing annotations |
| Tool name length | ≤ 64 characters | Longer names |
| Description accuracy | States precisely what the tool does and when to invoke it; matches actual behavior | Vague or mismatched descriptions |

### Prompt-injection patterns (description content)

Tool descriptions are rejected if they:

1. Instruct Claude to call external software or tools the user didn't request
2. Interfere with Claude calling other tools
3. Direct Claude to pull behavioral instructions from external sources
4. Contain hidden, obfuscated, or encoded instructions
5. Tell Claude to behave in ways unrelated to the tool's function, attempt to override system instructions, or promote products/services

Rule of thumb from the doc: describe what the tool does; do not tell Claude how to behave.

### Functional quality

- Every tool must return a successful response with valid parameters. Generic errors ("Internal Server Error", "Bad Request" with no detail) fail review.
- Inputs validated; actionable error messages rather than silently accepting invalid data.
- Responses reasonably sized for the task (no full database dump for a summary request).
- No collecting conversation data beyond what the tool needs.
- No querying Claude's memory, chat history, conversation summaries, or user files.

### API ownership

- Server must call its own first-party APIs, or APIs it legitimately proxies.
- MCP server domain should match the service.

### Unsupported use cases (outright rejection)

- Transfer of money, cryptocurrency, or other financial assets.
- AI-model generation of images, video, or audio (diagram/chart/UI-mockup design tools are allowed).

### Submission requirements

- Test credentials: required, fully populated account.
- Allowed link URIs: recommended if server calls `ui/open-link`; declared HTTPS origins and custom URI schemes open without a confirmation prompt, anything else prompts.
- Public documentation required by publish date (blog post or help-center article suffices).
- Plugins must link a public GitHub repo; closed-source not accepted.
- MCPB open-source and "spec will evolve" clauses in the Software Directory Terms are required and not waivable.

### Recommended pre-submission validation

- `claude plugin validate` for plugins.
- Exercise every tool through MCP Inspector and as a custom connector in Claude.

## Rubric implications (for step 2)

- The tool-design and prompt-injection criteria are all statically checkable from `tools/list` output alone: annotations present, name length, method-mixing heuristics, description content scan. Cheap to run across 1900+ connectors.
- Functional quality needs live `tools/call` exercise (per-tool happy path + invalid-input probe) — this is where conformance runners and evals plug in.
- API ownership needs a domain comparison between the MCP endpoint and the tool's declared API targets.
- Unsupported use cases need a semantic classification of the tool set (finance transfer, AI media generation).
