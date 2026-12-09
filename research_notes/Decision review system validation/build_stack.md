# Build stack for a spec reviewer grounded in company knowledge (December 2026)

All prices and product facts were read from the linked pages on 2026-12-15 unless a bullet says otherwise. Prices are USD per million tokens (MTok) unless stated. "Inference" marks the researcher's own reasoning or arithmetic.

## 1. Which investigation model should do the review?

### Takeaway
Use Claude Opus 5.5 with effort set explicitly to high. Move to Claude Fable 5.2 only if a test set shows Opus missing findings, because Fable costs about twice as much and forces 30-day data retention.

### Cited Findings

**Claude prices** ([Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing), read 2026-12-15)

| Model | Input | 5-min cache write | 1-hour cache write | Cache read | Output |
|---|---|---|---|---|---|
| Fable 5.2 | $8 | $10 | $16 | $0.20 | $40 |
| Opus 5.5 | $4 | $5 | $8 | $0.20 | $20 |
| Sonnet 5.5 | $2 | $2.50 | $4 | $0.10 | $10 |
| Haiku 5.5, prompts up to 100k tokens | $0.10 | $0.125 | $0.20 | $0.01 | $0.50 |
| Haiku 5.5, prompts over 100k tokens | $0.50 | $0.625 | $1 | $0.05 | $2.50 |

- The Batch API is 50% off, and US-only inference costs 1.1x. The newer Claude tokenizer produces roughly 30% more tokens for the same text, so cross-vendor per-token comparisons flatter Claude slightly. [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- All four Claude models have a 1M-token context window, 128K maximum output and a June 2026 reliable knowledge cutoff. Anthropic suggests starting with Opus 5.5 for most work, and using Fable 5.2 for the most demanding reasoning or when Opus 5.5 at higher effort still falls short on your evals. [Claude models overview](https://platform.claude.com/docs/en/models/overview)
- Default effort is medium on Opus 5.5 and high on Fable 5.2 and Sonnet 5.5. Leaving the setting alone runs Opus below its stronger levels. [Claude models overview](https://platform.claude.com/docs/en/models/overview)
- Anthropic reports Opus 5.5 at 1846 on GDPval-AA v2.1 (knowledge work), against 1735 for Fable 5.1, 1708 for Opus 5 and 1542 for GPT-6 Astra. On the Zapier-run AutomationBench, Opus 5.5 scored 40.0% and GPT-6 Astra 41.4%. These are vendor-published and predate Fable 5.2 and GPT-6.3 Astra in the comparison. [Opus 5.5 announcement, 2026-09-22](https://www.anthropic.com/news/claude-opus-5-5)

**Other vendors**

| Model | Input | Output | Cached input | Context and notes |
|---|---|---|---|---|
| GPT-6.3 Astra | $8 | $40 | $0.40 | 1.05M context. Above 272k input tokens the whole request bills at $16 / $60 |
| GPT-6.2 Sol | $2 | $10 | $0.10 | Long-context rate $4 / $15 |
| GPT-6 Luna | $0.10 | $0.50 | not recorded | Small model |
| Gemini 4 Carbon | $4 | $20 | $0.20 | 1M context, Google's strongest reasoning model |
| Gemini 4 Hydrogen | $1.50 | $7.50 | $0.075 | Standard tier |

- Sources: [OpenAI pricing](https://developers.openai.com/api/docs/pricing), [GPT-6.3 Astra model page](https://developers.openai.com/api/docs/models/gpt-6.3-astra), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), [Gemini models](https://ai.google.dev/gemini-api/docs/models). Both vendors discount batch work by 50%.
- From 2027-01-12, cache writes on Gemini 4 models will cost 1.25x input. [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing)

**Citations and structured output**

- Claude's Citations feature returns pointers guaranteed to be valid locations in the documents you supplied. The quoted text is not billed as output. "Custom content" documents are not re-chunked, and the docs recommend them for transcripts. [Citations](https://platform.claude.com/docs/en/build-with-claude/citations)
- Citations cannot be combined with JSON-schema structured output; the API returns a 400 error. The documented workaround is one line per field, parsed in code, with a check that each field has a value and a citation. [Citations](https://platform.claude.com/docs/en/build-with-claude/citations), [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)

### Inferences
- Opus 5.5 and Gemini 4 Carbon have the same list price. With the team already on Claude and its connectors, switching vendors buys no cost advantage.
- At this volume model price is not the deciding factor (see section 4). Retention rules, injection resistance and existing connectors matter more.
- Because citations and JSON schemas do not mix, pick JSON findings with verbatim quotes and check the quotes in your own code. This also works when the source arrives through an MCP tool.

### Gaps
- No independent benchmark was found for this task: finding conflicts between a product spec and a company's internal records. Model choice needs a small in-house test.
- The Fable 5.2 launch page returned 404, so no Fable 5.2 benchmark figures are included.
- The Gemini 4 Neon pricing section shows two sets of figures ($3 / $15 and $1.50 / $7.50). The second is probably the batch rate. It was left out of the table for that reason.

## 2. Which agent runtime fits a low-volume, event-triggered, read-only reviewer?

### Takeaway
Run it on Claude Managed Agents, started and finished by a thin n8n workflow. For a first trial, a Claude Code cloud scheduled task using the connectors already set up in claude.ai is faster, but it should not become the permanent version.

### Cited Findings

**Claude Managed Agents (beta)**

- Anthropic hosts the agent loop and sandbox, with MCP servers, credential vaults, webhooks and budgets included. Cost is normal token rates plus $0.08 per session-hour while running. There is no batch discount. [Managed Agents overview](https://platform.claude.com/docs/en/managed-agents/overview), [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- MCP tools default to `always_ask`, which would stall an unattended run. Read tools must be explicitly enabled and allowed; unwanted tools can be disabled entirely. [Permission policies](https://platform.claude.com/docs/en/managed-agents/permission-policies)
- Vaults hold OAuth or bearer credentials per MCP server, refresh OAuth tokens when given refresh details, and keep secrets out of the sandbox. [Vaults](https://platform.claude.com/docs/en/managed-agents/vaults)
- A session budget is a dollar cap set when the session is created. It cannot be added later, and spend can land slightly above it because the in-flight request completes. [Session budgets](https://platform.claude.com/docs/en/managed-agents/budgets), [Secure deployment](https://platform.claude.com/docs/en/managed-agents/secure-deployment)
- Webhooks send only an event type and ID; the receiver fetches the session with a GET call. [Webhooks](https://platform.claude.com/docs/en/managed-agents/webhooks)
- It is not eligible for zero data retention, except self-hosted sandboxes under Legacy ZDR. Session transcripts persist until deleted. [Session review and retention](https://platform.claude.com/docs/en/managed-agents/secure-deployment-monitoring)

**Claude Code cloud scheduled tasks (research preview)**

- They can be triggered by a schedule, an API call or GitHub events, and draw on the plan's subscription usage. The API payload reaches the agent marked as untrusted data. [Claude Code scheduled tasks](https://code.claude.com/docs/en/routines)
- Each task belongs to one person's claude.ai account and acts as that person. All of that person's connectors are included by default, including their write tools, so they must be removed by hand. A "Succeeded" status does not mean the job was done correctly. [Claude Code scheduled tasks](https://code.claude.com/docs/en/routines)

**GitHub Actions with Claude Code**

- The action accepts an API key, a subscription token or workload identity federation, which avoids storing a long-lived key. [Claude Code GitHub Actions](https://code.claude.com/docs/en/github-actions)
- Headless `claude -p` supports a JSON schema for output, a dollar budget cap and a tool allowlist, and reports total cost in its JSON result. `--bare` mode skips local hooks and project MCP settings. [Claude Code headless mode](https://code.claude.com/docs/en/headless)

**n8n Cloud**

- Annual-billing prices are EUR 20 per month for Starter (2,500 executions) and EUR 50 for Pro (10,000), counted per workflow run regardless of steps. Maximum run time is 5 minutes on Starter and 40 minutes on Pro. Data tables and the MCP client are included in both. [n8n pricing](https://n8n.io/pricing/)
- n8n's first-class Agents are labelled preview. Audit logging and execution data redaction are Enterprise only. [n8n pricing](https://n8n.io/pricing/)

**Connectors**

| Source | Access for an unattended reviewer | Read-only control |
|---|---|---|
| Granola | [MCP](https://docs.granola.ai/help-center/sharing/integrations/mcp) uses per-person OAuth. The [API](https://docs.granola.ai/help-center/sharing/integrations/granola-api) offers admin-managed workspace keys on Business and Enterprise plans | MCP has write tools, so allowlist. A workspace key can be limited to chosen spaces |
| Attio | [MCP](https://docs.attio.com/mcp/overview), OAuth as an Attio user, no API keys | Has create, update, merge and delete tools, so allowlist |
| Slack | [MCP](https://docs.slack.dev/ai/slack-mcp-server), user token, admin approves clients | Grant only search and history scopes. Leave out `chat:write` |
| PostHog | [MCP](https://posthog.com/docs/model-context-protocol/faq) | Built in: `?readonly=true` or the `x-posthog-read-only` header |

### Inferences

**Recommended flow**

1. A spec moves to a "ready for review" status. n8n picks this up and starts one Managed Agents session with a budget of about $5.
2. The agent (Opus 5.5, high effort) searches Granola, Attio, Slack, PostHog and project docs with read tools only. Shell, web search and web fetch stay off.
3. It returns at most five findings. Each has a claim, the affected spec line, a source link or ID, a verbatim quote, the source date and a confidence level.
4. The session webhook starts a second n8n workflow. It re-fetches each source and checks that the quote is really there, dropping any finding that fails.
5. n8n posts the survivors to Slack with accept and reject buttons, and writes every result to a data table.

**Runtime comparison**

| Option | Setup effort | Main strength | Main weakness |
|---|---|---|---|
| Cloud scheduled task | Lowest | Reuses existing connectors | Preview feature tied to one person, writes on by default |
| Managed Agents plus n8n | Low to medium | Vaulted credentials, tool allowlist, budget, transcripts | Beta, no zero retention |
| GitHub Actions plus `claude -p` | Medium | Versioned prompt, schema output, cost cap | You own MCP token refresh |
| n8n agent only | Low to medium | One tool for everything | Agents in preview, weaker audit features on Cloud plans |

- Splitting the n8n work into a start workflow and a finish workflow avoids the run-time limits, especially the 5-minute limit on Starter.
- A dedicated service user for Attio and Slack is safer than a founder's login. The reviewer then sees only what that user can see.

### Gaps
- No public Kestral MCP documentation was read. The tool list visible in this session shows a generic "execute operation" tool, which means a tool allowlist cannot separate reads from writes. Confirm whether Kestral offers read-only credentials; otherwise let n8n fetch the needed Kestral documents and hand them over.
- Whether Kestral can send a webhook on a status change was not confirmed. Polling from n8n is the fallback.
- Nothing here was built or run. "Days" is a judgment based on the hosted pieces, not a measured setup time.

## 3. Is a vector database needed, or is agentic search enough?

### Takeaway
No vector database is needed to start. Let the agent search through each source's own tools, keep the working context near 100k to 150k tokens, and verify every quote in code.

### Cited Findings

**Agentic search against retrieval pipelines**

- Agents using only keyword search reached over 90% of the performance of vector-based RAG without a standing vector database. The authors name frequently changing information as a good fit, and note weaknesses with large documents and ambiguous queries. [arXiv 2602.23368](https://arxiv.org/abs/2602.23368)
- A 2026 comparison found neither approach universally better. Agentic RAG used on average 3.3x more input tokens and 1.9x more output tokens, and cost up to 3.6x more. It was better at query rewriting, and worse than a re-ranker at picking only the best documents. [arXiv 2601.07711](https://arxiv.org/abs/2601.07711)
- **Conflicting evidence:** a December 2026 study of citation-grounded claim verification found agentic retrieval was not consistently better than RAG. Results depended on the model, and more retrieval depth did not reliably help. [arXiv 2612.14537](https://arxiv.org/abs/2612.14537)
- Agentic search narrows the gap to graph-based retrieval, but graph retrieval still leads on complex multi-hop questions. [arXiv 2604.09666](https://arxiv.org/abs/2604.09666)
- On questions needing evidence spread across a whole corpus, Gemini 2.5 Pro scored 80.2% at 128K tokens and 50.7% at 1M. Standard RAG on the same model scored 17.4% at 1M. These are 2025 models. [arXiv 2601.14952](https://arxiv.org/abs/2601.14952)

**Long-context limits**

- Across 26 models, scores fell by a mean of 24.3% when the test range was extended from 128K to 1M. The smallest drop was 8.5% (Claude Opus 4.6). Current models were not tested. [arXiv 2605.28079](https://arxiv.org/abs/2605.28079)
- An October 2026 test of five small models found single facts recalled perfectly up to about 900K tokens. Counting events across the session fell from 67% at about 20K tokens to 27% at about 600K. The sample was small. [OpenRouter](https://openrouter.ai/blog/tutorials/context-rot/)

**Finding contradictions is still hard**

- In the FIND benchmark, the best model tested (GPT-5) recovered 64% of inconsistencies that experts had inserted. On 50 real papers, 136 of 196 model suggestions (69%) were judged legitimate. [arXiv 2512.18601](https://arxiv.org/abs/2512.18601)
- Detecting conflicts between retrieved passages was also difficult for strong models in a 2025 study. [arXiv 2504.00180](https://arxiv.org/abs/2504.00180)

**Built-in semantic search**

- Slack's search API supports both keyword and semantic search for apps using AI features, and is limited to Marketplace and internal apps. [Slack search method](https://docs.slack.dev/reference/methods/assistant.search.context), [Real-time Search API](https://docs.slack.dev/apis/web-api/real-time-search-api)
- Granola's MCP server exposes meeting search and, on paid plans, transcript search. [Granola MCP](https://docs.granola.ai/help-center/sharing/integrations/mcp)

### Inferences
- The sources already provide search, some of it semantic. A separate index would duplicate them, go stale and create another copy of confidential call data.
- Ask the agent to list the spec's key claims first, then search for support and conflict on each claim. This suits the evidence better than loading everything into one prompt.
- Quote checking should normalize whitespace and punctuation, then require an exact match against the re-fetched source. It proves the quote exists. It does not prove the quote supports the finding, so the human still judges that.
- Tell reviewers that silence is not approval. The FIND results suggest a reviewer of this kind will miss real conflicts and raise some false ones.
- Add an index only if logged misses show the evidence existed but search could not find it.

### Gaps
- No study was found that tests agents over live MCP sources such as Slack, CRM and meeting notes together.
- The contradiction benchmarks used models older than Opus 5.5 and Fable 5.2. Current performance is unknown.

## 4. Does a cheap classifier in front of the strong model save anything?

### Takeaway
Not at this volume. A perfect gate that skips half of 36 reviews a week saves about $100 a month; at five specs a week it saves about $14. Use a status change as the gate.

### Cited Findings
- Two-model cascades improved mean test accuracy over picking a single model by 2.1 to 8.2 points. Adding more than two models did not help in 118 of 135 comparisons. [arXiv 2605.06350 v2](https://arxiv.org/abs/2605.06350)
- Gemini Decision 2 costs $0.10 per MTok of input and produces no output tokens. [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing)
- It answers yes/no, single-choice and rubric-score questions with calibrated probabilities. One request takes up to 1,000 questions over as much as 262,144 tokens of input. It runs on the v1beta API. [Gemini Decision 2](https://ai.google.dev/gemini-api/docs/models/gemini-decision-2), [Decisions API](https://ai.google.dev/gemini-api/docs/decisions-api)

### Inferences

**Cost of one review.** Input is a 30k-token spec plus 100k tokens of retrieved context.

- *Single pass* assumes 130k uncached input and 8k output tokens, including thinking.
- *Agentic* assumes 130k tokens written to cache, 1.2M tokens of cache reads (15 turns averaging 80k) and 20k output. These are estimates, not measurements.

| Model | Single pass | Single pass, batch | Agentic | Agentic, 5 per week | Agentic, 36 per week |
|---|---|---|---|---|---|
| Fable 5.2 | $1.36 | $0.68 | $2.34 | $51/month | $365/month |
| Opus 5.5 | $0.68 | $0.34 | $1.29 | $28/month | $201/month |
| Sonnet 5.5 | $0.34 | $0.17 | $0.65 | $14/month | $101/month |
| GPT-6.3 Astra | $1.36 | $0.68 | $2.58 | $56/month | $403/month |
| Gemini 4 Carbon | $0.68 | $0.34 | not estimated | not estimated | not estimated |

- Managed Agents runtime adds about $0.02 for a 15-minute session. Batch pricing does not apply there.
- Gating on the spec alone costs about $0.003 with either Gemini Decision 2 or Haiku 5.5. The gate is nearly free, but so is what it saves.
- A gate that sees only the spec cannot know whether the company's records contradict it. Its mistakes are silent: a skipped spec gets no review and nobody notices.
- The cascade paper measures accuracy and cost on benchmark tasks. It does not show that a gate pays off at a few dozen items a week.
- Reconsider a gate if the system starts scanning every ticket, document or Slack thread, at hundreds of items a week or more. The reason would then be reader attention as much as cost.
- Better uses for a cheap model here are screening tool results for planted instructions and checking whether a quote supports its claim.

### Gaps
- No published break-even volume for gating was found.
- Real token use could differ several-fold from the agentic estimate. Log cost per run for the first ten reviews and replace these figures.

## 5. What security and privacy controls are needed?

### Takeaway
Treat every transcript, email and Slack message as hostile input, and make the reviewer unable to write or send anything. Settle the retention question before connecting customer calls, because Managed Agents and Fable 5.2 both rule out zero data retention.

### Cited Findings

**Prompt injection**

- OWASP says it is unclear whether any foolproof prevention exists. Its mitigations include least privilege, separating and labelling external content, checking output format with deterministic code, human approval for high-risk actions and adversarial testing. [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)
- OWASP also maintains a Top 10 for MCP systems as a living document. [OWASP MCP Top 10](https://owasp.org/www-project-mcp-top-10/)
- Anthropic advises placing third-party content only in tool results, labelling its source, limiting privileges, screening tool output with a small model and testing with planted injections. [Mitigate jailbreaks and injections](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/mitigate-jailbreaks)
- Placement matters. Press coverage of Anthropic's system card says a pre-release Opus 5.5 followed instructions planted in pasted user text 52% of the time. The released model did so about 2% of the time at default effort and 7.4% at maximum. Inside tool results it was 0 of 105 attempts. This is a secondary source. [Mixed News, 2026-09-23](https://mixed-news.com/en/pre-release-claude-opus-5-5-pasted-text-planted-instructions/)
- Anthropic's guidance for agents says model resilience "is not a security control", and points to small tool sets, limited networking and service-side key limits. [Managed Agents security risks](https://platform.claude.com/docs/en/managed-agents/secure-deployment-risks)
- The agent toolset enables all eight built-in tools by default, including shell and web access. The recommended pattern is to disable by default and enable only what is needed. Attached memory stores default to read-write and should be read-only. [Secure deployment](https://platform.claude.com/docs/en/managed-agents/secure-deployment)

**Vendor retention and training**

| Path | Retention and training |
|---|---|
| Claude Messages API with Opus 5.5 | Conversation content not retained by default. Legacy ZDR available through sales |
| Claude Fable 5.2 | 30-day retention required. ZDR only with express Anthropic authorization or the Enterprise beta |
| Managed Agents, and the API's MCP connector | Not covered by ZDR. Managed Agents transcripts stay until deleted |
| Gemini API, paid | Not used to improve products. Logged for a limited period for abuse monitoring |
| Gemini API, free tier | Content is used to improve products |
| OpenAI API | Not used for training by default. Abuse logs up to 30 days. ZDR needs approval |

- Sources: [Anthropic retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention), [MCP connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector), [Gemini data retention](https://ai.google.dev/gemini-api/docs/zdr), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).
- Anthropic does not train on retained data without express permission. [Anthropic retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)

**Calls, Slack and SOC 2**

- Granola advises always getting consent when transcribing others, and says recording laws vary by region. Notes are private by default, and its agreements bar sub-processors from training on the data. [Granola consent guide](https://docs.granola.ai/help-center/consent-security-privacy/getting-consent)
- Workspace API keys can be limited to selected Granola spaces. API access is on by default for new spaces. [Granola API](https://docs.granola.ai/help-center/sharing/integrations/granola-api)
- Slack positions its search API as a way to supply context to a language model without storing customer data on external servers. [Real-time Search API](https://docs.slack.dev/apis/web-api/real-time-search-api)
- Confidentiality is one of the five SOC 2 trust services categories, alongside security, availability, processing integrity and privacy. [AICPA Trust Services Criteria](https://www.aicpa-cima.com/resources/download/2017-trust-services-criteria-with-revised-points-of-focus-2022)

### Inferences

**Minimum controls for version one**

1. Use read-only credentials at each service first, then a tool allowlist as a second layer.
2. Give the agent no shell, web, email or posting tools. n8n posts the result, using fixed fields.
3. Have the agent fetch the spec and transcripts through tools. Do not paste them into the prompt.
4. Render findings as plain text. Allow links only to known company domains, which blocks a planted link from leaking data.
5. Post to a channel whose members may all see the underlying sources. A finding can otherwise expose a private call or direct message.
6. Put shareable calls in a dedicated Granola space and scope access to it. Exclude direct messages, HR, legal and investor calls.
7. Save the findings and verified quotes, then delete agent sessions on a fixed schedule such as 30 days.
8. Add the model vendor, n8n and the connectors to the vendor list, with the data each receives. Check customer NDAs for limits on AI processing or sub-processors.

- If a customer contract requires zero retention, Managed Agents is out. The eligible route is Opus 5.5 through the Messages API with your own MCP client, under a ZDR agreement.
- Injection can still bias a read-only reviewer, for example by making it drop a finding. Include that case in testing.

### Gaps
- Recording-consent law was not verified from a legal source; two state-law pages were blocked and a third yielded no usable text. Ask counsel about all-party-consent jurisdictions and whether consent to transcribe covers later AI analysis.
- The company's NDAs and SOC 2 control wording were not reviewed. The SOC 2 points above are general and need the auditor's confirmation.
- The system card figures were not checked against Anthropic's original document.

## 6. How should the reviewer itself be observed and evaluated?

### Takeaway
Log every finding and the human's verdict in one table, and replay 20 to 50 past specs before any prompt or model change. The tools the team already has are enough.

### Cited Findings
- Anthropic's engineering guidance says 20 to 50 simple tasks drawn from real failures are a good start, because early changes have large effects. It separates capability evals, which start with low pass rates, from regression evals, which should pass nearly 100%. [Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)
- It also recommends testing cases where the behavior should not occur, and reading transcripts to confirm graders are fair. [Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)
- The Claude Console shows each session's transcript, tool calls, failures and cost against budget. OpenTelemetry export is available. [Session observability](https://platform.claude.com/docs/en/managed-agents/session-observability)
- n8n metric-based evaluations run a workflow over a dataset and compare scores between runs. Pro includes unlimited workflows; Starter includes one. [n8n metric evaluations](https://docs.n8n.io/build/integrate-ai/test-and-improve-ai-workflows/use-metrics-to-measure-quality), [n8n pricing](https://n8n.io/pricing/)
- PostHog AI Observability records prompts, responses, cost, latency and tool calls as traces. Its evaluations include model judges, code-based checks and datasets for catching regressions. [PostHog AI Observability](https://posthog.com/docs/ai-observability), [PostHog evaluations](https://posthog.com/docs/ai-evals)
- Claude model IDs are pinned snapshots, so behavior should not shift until you change the ID. [Claude models overview](https://platform.claude.com/docs/en/models/overview)

### Inferences

**Log one row per finding:** spec ID and version, prompt version, model and effort, claim, source link, quote, quote-check result, human verdict, reject reason, whether the spec changed, run cost and session ID.

**Measures worth watching**

| Measure | What it shows | Suggested starting bar |
|---|---|---|
| Quote check pass rate | Fabricated or altered evidence | Near 100%; investigate every failure |
| Acceptance rate | Whether findings are useful | At least 60% |
| Specs changed because of a finding | Real effect on decisions | Track, no target yet |
| Known conflicts found in the test set | Missed problems | Set after the first baseline |
| Findings on clean specs | Noise | Close to zero |

- The bars are judgment calls, not published standards. The 60% figure sits a little below the 69% legitimate rate in the FIND study cited in section 3.
- Build the test set from past specs where the team later learned something was wrong. Add clean specs and two or three with planted injections.
- Historical tests must hide evidence created after the spec's date. Otherwise the reviewer gets credit for hindsight.
- Use fixed reject reasons: wrong, already known, not important, outdated source. They show whether to fix search, prompt or ranking.
- Run each test case about three times, since agent results vary between runs.
- Start with an n8n data table and the Claude Console. Add PostHog traces only if debugging becomes painful.

### Gaps
- No published acceptance-rate benchmark was found for internal spec reviewers.
- Acceptance rate cannot reveal missed conflicts. Only the historical test set or later incidents can.
- Sending full traces to PostHog would create another copy of confidential call content. Whether its privacy settings can exclude that content was not checked.
