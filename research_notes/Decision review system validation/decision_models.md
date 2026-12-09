# Decision models: fact check and market comparison (as of 15-16 December 2026)

Method notes for the writer. Pages marked "read raw" were downloaded and read as text, so quotes are exact. No vendor API was called; no limits, prices or latencies were tested by us. Artificial Analysis (AA) per-model numbers come from the data embedded in its public index page on 15 Dec 2026. arXiv papers are preprints; unless noted, I read abstracts plus selected sections, not every page.

## 1. Are the proposal's four technology claims correct?

### Takeaway
Claim 1 is confirmed, but the model launched on 15 Dec 2026 and is Preview on Google Cloud. Claim 2 is right about Jev and wrong about the link: jevtypesafeai.com is a third-party reseller that disclaims any affiliation. Claim 3 is confirmed. Claim 4 is consistent with everything found, but a negative cannot be proven.

### Cited Findings

**Claim 1: "Gemini Decision 2" exists, at the cited URL, with up to 1,000 questions in one pass. VERDICT: CONFIRMED (add caveats)**
- The cited URL is live and official. Quote: "scores between 1 and 1,000 typed questions against a shared input in one prefill pass and returns calibrated probabilities with zero generated output tokens." Last updated 2026-12-15 UTC (read raw). [Google Cloud docs](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions)
- Launched 15 Dec 2026, i.e. essentially the day of this research. [Google blog](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/)
- Status is Preview: "Pre-GA features are available 'as is' and might have limited support." [Google Cloud docs](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions)
- The 1,000 figure is a ceiling "bounded by the 262,144-token context window", which covers shared input plus all questions. [Gemini API docs, Limits](https://aistudio.google.com/docs/decisions-api)
- Predecessor: Gemini Decision 1 (`gemini-decision-1`), launched 11 Nov 2026, also 1,000 questions. [Google blog](https://blog.google/innovation-and-ai/technology/developers-tools/gemini-decisions-api/)

**Claim 2: TypeSafe's Jev at www.jevtypesafeai.com/docs. VERDICT: PARTLY. Product real and similar; THE CITED DOMAIN IS NOT OFFICIAL**
- The cited site says: "Independent service. JevTypeSafeAI.com is not affiliated with or endorsed by TypeSafe AI." Operator: "CODEFASHION TECH LTD" (read raw). [jevtypesafeai.com/docs](https://www.jevtypesafeai.com/docs)
- It is a paid resale gateway. It issues its own `jv_live_` keys, forwards requests upstream, and charges "$0.12 / 1M input tokens", about 2.9x TypeSafe's own $0.042. [jevtypesafeai.com/docs](https://www.jevtypesafeai.com/docs); [TypeSafe models page](https://docs.typesafe.ai/models)
- WHOIS lookups run 15 Dec 2026: jevtypesafeai.com was created 2026-09-18, three days after Jev's 15 Sep launch; typesafe.ai was created 2024-05-07. Launch date: [arXiv 2609.32160](https://arxiv.org/abs/2609.32160)
- Official properties: site https://typesafe.ai, docs https://docs.typesafe.ai, API host `api.typesafe.ai`, console `console.typesafe.ai`. The GitHub organisation lists typesafe.ai as its site. [GitHub typesafe-ai](https://github.com/typesafe-ai); [TypeSafe docs](https://docs.typesafe.ai/models)
- There is no public repo named `typesafe-ai/jev`. `typesafe-ai/jev` is the Vercel AI Gateway model ID. Official SDK repos are `typesafe-sdk-js` and `typesafe-sdk-python`; the npm package is `@typesafe-ai/sdk` (0.7.0, MIT, maintainers at typesafe.ai). [GitHub org](https://github.com/typesafe-ai); [npm](https://www.npmjs.com/package/@typesafe-ai/sdk); [Vercel model page](https://vercel.com/ai-gateway/models/typesafe-ai/jev)

**Claim 3: category is called "decision models" or "System 1 models". VERDICT: CONFIRMED (precise wording: "System One")**
- "Decision model" is used by Google, and by Vercel, which notes "Decision models were previously called evaluation models." Vercel's models API still returns `type: "evaluation"` for them. [Google blog](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/); [Vercel docs](https://vercel.com/docs/ai-gateway/modalities/decision); [Vercel models API](https://ai-gateway.vercel.sh/v1/models)
- "System One" is TypeSafe's term, after Kahneman: "Jev is TypeSafe's flagship model and the first System One model." [TypeSafe docs](https://docs.typesafe.ai/concepts/system-one)
- Papers also say "typed decision models". [arXiv 2609.32160](https://arxiv.org/abs/2609.32160)
- Thoughtworks Technology Radar lists "Decision models" in its Assess ring. [Thoughtworks Radar](https://www.thoughtworks.com/radar/platforms/decision-models)

**Claim 4: no product called "Mass Decision Models". VERDICT: NO EVIDENCE OF ONE (a negative cannot be proven)**
- A web search for the exact phrase returned only generic decision-model pages (nearest: [Sanity glossary](https://www.sanity.io/glossary/decision-model)). None of the 29 evaluation-type models in Vercel's catalogue ([Vercel models API](https://ai-gateway.vercel.sh/v1/models)) or the models in AA's index ([AA](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index)) has that name.

### Inferences
- Replace the jevtypesafeai.com link with https://docs.typesafe.ai. Do not send customer data or keys to the reseller. I found no evidence of malice: it discloses its independence. The name is still easy to mistake for the vendor.
- "Returning scores and probabilities without free-form text" also means no rationale and no citation. The proposal should say so.

### Gaps
- Claim 4 was checked with one exact-phrase search plus two catalogues, not trademark registers.

## 2. What decision models are available, and with what limits, prices and terms?

### Takeaway
This is a crowded three-month-old category. The main hosted choices are Gemini Decision 2 (Preview, largest question cap, most modalities), GPT-6 Luna Decisions (GA) and Jev 1.14, alongside many smaller vendors and several open-weight models. I found no native offering from Anthropic, Cohere or Mistral; AWS has open-weight models only.

### Cited Findings

**Comparison of the three main hosted options**

| | Gemini Decision 2 | Jev 1.14 (`jev-1.14.0`) | GPT-6 Luna Decisions |
|---|---|---|---|
| Released | 15 Dec 2026 | 14 Oct 2026 | Public beta, then GA |
| Status | Preview (Google Cloud); v1beta (Gemini API) | "most recent stable, official release" | "now generally available" |
| Question types | noul (yes/no), choice, score | noul, choice, score, box | predicate, choice, score |
| Max questions | 1,000 | No count limit; bounded by tokens | 400 (200 in beta) |
| Options / levels | 2-255 / 2-255 (2-10 levels recommended) | Choice up to 255 | Score 2-10 levels |
| Context | 262,144 tokens, input plus questions | 64k per request, 32k state plus any one question; 262k with opt-in header | 1,050,000 per Vercel; not stated in OpenAI's guide |
| Modalities | Text, JSON, image, audio, video, PDF | Text, JSON, PNG/JPEG | Text, JSON, images |
| Price per 1M input | $0.10 global, $0.11 non-global | $0.042 | $0.10; cached $0.01; cache write $0.125 |
| Output tokens | $0 | $0 | $0 |
| Prompt caching | Not supported | Not found in docs | Supported, on by default |
| Batch API | Not supported | Not found in docs | Not checked |

- Gemini sources (read raw): [Cloud overview](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions), [Cloud model card](https://docs.cloud.google.com/gemini/platform/models/gemini/decision), [Gemini API docs](https://aistudio.google.com/docs/decisions-api), [Cloud pricing](https://cloud.google.com/model-garden/pricing), [Gemini API pricing](https://aistudio.google.com/docs/pricing)
- Jev sources (read raw): [Models](https://docs.typesafe.ai/models), [Changelog](https://docs.typesafe.ai/changelog), [Choice](https://docs.typesafe.ai/primitives/choice)
- OpenAI sources: [Decisions guide](https://developers.openai.com/api/docs/guides/decisions), [Pricing](https://developers.openai.com/api/docs/pricing), [Vercel models API](https://ai-gateway.vercel.sh/v1/models) (context figure)

**Gemini Decision 2 detail**
- Latency: vendor says "120-170 ms" end to end. [Google blog](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/)
- Pricing is flat: "Long context: No premium. The price is flat up to 256K tokens." Priority tier $0.18 global, $0.198 non-global. [Cloud pricing](https://cloud.google.com/model-garden/pricing)
- Endpoints: global, US multi-region, EU multi-region. But "Google doesn't make a data residency commitment during Preview on any endpoint." [Cloud docs](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions)
- Data on Google Cloud: "doesn't log customer prompts." Multimodal inputs are cached up to 24 hours, so "To achieve zero data retention, don't use the Decisions API with multimodal inputs." [Cloud docs](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions)
- Data on the Gemini API: the free tier's content IS used to improve Google products; the paid tier's is not. [Gemini API pricing](https://aistudio.google.com/docs/pricing)
- Not supported in Preview: context caching, batch inference, Provisioned Throughput, thinking, customer-managed encryption keys, ITAR/IL5 projects. VPC Service Controls are supported. [Cloud docs](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions)
- SDKs: google-genai for Python and JavaScript, plus REST. Integrations named by Google: OpenRouter, LangChain, Vercel, LiteLLM, Pydantic AI and others. [Google blog](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/)

**Jev detail**
- "Jev is not trained on customer requests or responses." Zero data retention is for enterprise customers. [TypeSafe models](https://docs.typesafe.ai/models)
- Default retention has no fixed period: "for as long as necessary taking into account the purpose of the Processing". [TypeSafe DPA](https://typesafe.ai/legal/data-processing)
- The long-context header is literally `TypeSafe-Danger-Zone-Long-Context: true`, with the warning "Jev gets slower and may become less accurate as a request gets longer." [TypeSafe models](https://docs.typesafe.ai/models)
- `jev-latest` moves with releases; TypeSafe advises pinning a version ID if thresholds were tuned. [TypeSafe models](https://docs.typesafe.ai/models)

**OpenAI detail**
- Supports zero data retention and HIPAA for eligible customers; regional processing in the US and Europe. [OpenAI guide](https://developers.openai.com/api/docs/guides/decisions)

**Vercel AI Gateway**
- Has a Decision modality via `experimental_decide` (needs `ai` 7.0.128 or later) or `POST /v1/decisions`. Not available through Chat Completions, Responses, or the Anthropic- or Cohere-compatible endpoints. [Vercel docs](https://vercel.com/docs/ai-gateway/modalities/decision)
- Supports one-stage "decision fallbacks": rerun with another model when confidence is low or a boolean falls in an uncertain band. [Vercel docs](https://vercel.com/docs/ai-gateway/modalities/decision)
- Flags differ by route. Gemini Decision 2 is listed `zdr: none`, `no_training: all`, with text, image and PDF input only (no audio or video). Jev 1.14 and GPT-6 Luna Decisions are `zdr: all`, `no_training: all`. [Vercel models API](https://ai-gateway.vercel.sh/v1/models)
- The AI SDK doc says: "This API and the decision model specification are experimental and may change in patch releases" and "The SDK does not promise calibration across providers." [AI SDK docs](https://ai-sdk.dev/docs/ai-sdk-core/decisions)

**Others on Vercel (context; price per 1M input tokens; listed release)** [Vercel models API](https://ai-gateway.vercel.sh/v1/models)
- Microsoft Decision-1 and 1.1: 32,768; $0.042; text only; Oct and Nov 2026
- Perplexity pplx-decider-v1.3: 262,144; $0.02; Nov 2026. Flash v1.3: $0.01
- Liquid d1.3-ultra: 65,536 "per question"; $0.042; Nov 2026
- Nace Drex Max v2: 262,144; $0.04; Dec 2026
- Baseten Bison-1 (31B): 131,072; $0.10; Nov 2026
- HeyGen Decision 1: 131,072; $0.14; up to 400 questions; video input; Nov 2026
- Subquadratic SubQ Snap 1.3: 393,216; listed at $0; Dec 2026
- Parallel Decisions Fast: 32,000; $0.001 per request; up to 100 questions; returns probabilities "and citations" from live web evidence. It is the only one of the 29 whose listing mentions citations

**Open weights**
- NVIDIA Nemotron 3.5 Decision: 8B, 128k context, OpenMDW 1.1 licence, AA index 66. [AA, 15 Dec 2026](https://artificialanalysis.ai/articles/nvidia-nemotron-3-5-decision)
- AA classes as permissively licensed: Bison 31B (75.9), Mammoth 27B (71.4), Perplexity Decider v1.3 (70.4), Elephant 9B (66.4), Cloudflare Clef (60.3). [AA index](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index)

**AWS, Anthropic, Cohere, Mistral**
- AWS released Strands Decider 2B and later Strands Decider v2, a family of five open decision models, reported as not yet on Bedrock (press report via search summary, not read in full). [The New Stack](https://thenewstack.io/aws-strands-decider-v2/)
- Anthropic: no native decisions API found. The AI SDK adapts Claude's structured output: "Its Boolean answers contain prompted estimates of P(true), and Choice and Score answers omit probability distributions." [AI SDK docs](https://ai-sdk.dev/docs/ai-sdk-core/decisions)

### Inferences
- The API shape is converging (yes/no, choice, score over shared input), so a thin provider interface is realistic. Thresholds do not transfer between models or versions.
- For a product needing data residency, GA support or customer-managed keys today, Gemini Decision 2 does not qualify yet. GPT-6 Luna Decisions is the GA option among the three, but it scores much lower (section 3).

### Gaps
- Cohere and Mistral: one search each way and the Vercel and AA lists showed nothing. Absence is not proof.
- Not checked: TypeSafe hosting regions, rate limits by plan, uptime commitments, OpenAI default retention for this endpoint.
- Vercel lists SubQ Snap 1.3 at $0 input and output; whether that is a temporary promotion was not checked.

## 3. Are the probabilities calibrated, and what are the known failure modes?

### Takeaway
Vendors claim calibration, and independent work partly supports it on average over familiar tasks. It breaks down by task, wording and, most importantly for a review product, when the evidence is missing: Jev and others stay confident. A returned probability should not be treated as a verified chance of being right until it is checked on your own labelled data.

### Cited Findings

**What vendors claim**
- Google: "calibrated probabilities", yet also "Calibrate decision thresholds on labeled evaluation traffic for gemini-decision-2 before deploying to production." [Cloud docs](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions)
- TypeSafe: "Calibration is measured across groups of predictions; it does not guarantee that an individual answer is correct." [TypeSafe docs](https://docs.typesafe.ai/concepts/system-one)
- Confidence is not extra evidence. TypeSafe: it is "a statistic computed from the probability distribution the answer already gives you." [TypeSafe Confidence](https://docs.typesafe.ai/confidence). An audit agrees it is "a fixed rescaling of the top probability rather than an independent uncertainty estimate." [arXiv 2611.12521](https://arxiv.org/abs/2611.12521)

**Independent index: Artificial Analysis Decision Index v2.1** (page data, 15 Dec 2026) [AA index](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index)

| Model | Index | Documents with all 15 answers right | Rewording stability | Cost per 1M tasks | Time per task |
|---|---|---|---|---|---|
| Fastino GLiDE v1.3 | 79.1 | 83.5% | 92.9 | $142 | 351 ms |
| Gemini Decision 2 | 78.6 | 74.3% | 81.5 | $341 | 123 ms |
| Nace Drex Max v2 | 76.9 | 72.1% | 90.6 | $137 | 300 ms |
| Claude Haiku 5.5 (Max) | 76.5 | 92.0% | 68.5 | $6,218 | 32.3 s |
| GPT-6 Luna (Max) | 75.7 | 85.6% | 72.3 | $1,549 | 11.4 s |
| Claude Haiku 5.5 (Low) | 67.2 | 71.4% | 63.7 | $861 | 3.0 s |
| Jev 1.14 | 66.2 | 35.5% | 74.5 | $156 | 92 ms |
| Gemini Decision 1 | 66.0 | 33.0% | 70.5 | $345 | 211 ms |
| GPT-6 Luna Decisions | 60.2 | 22.2% | 54.9 | $339 | 206 ms |

- The index rewards accuracy and calibration together. "All 15 right" is AA-Paperclip: 1,500 private documents (resumes, receipts, invoices, research papers), each with five decisions and ten extractions. [AA v2 article, 8 Nov 2026](https://artificialanalysis.ai/articles/decision-index-v2)
- Google's "ties for the top spot ... with a score of 79" matches AA's page after rounding. [Google blog](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/)
- Gemini Decision 2 calibration, all AA benchmarks: overconfident in the middle. Mean confidence 0.65 was right 51% of the time, 0.86 was right 75%, 0.97 was right 97%. Jev 1.14: 0.75 was right 58%, 0.85 was right 70%, 0.97 was right 95%. [AA index](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index)
- Gemini Decision 2 rarely declines when it does not know: non-hallucination rate 20.5% on AA-Omniscience-Decision, against 89.8% for Drex Max v2 and 47.7% for Jev 1.14. [AA index](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index)

**Academic evidence on Jev and peers**
- Supportive: 37 datasets, 346,009 requests, jev-1.13.0. Choice probabilities "well calibrated"; but "binary probabilities need tuned thresholds, which raise micro-F1 on UNFAIR-ToS from 0.50 to 0.75", and it degrades on "rubric-based judgments". [arXiv 2609.37647](https://arxiv.org/abs/2609.37647)
- Critical: the hosted model (Jev 1.13.0) is "wording-sensitive and systematically underconfident". Accuracy on one task ranged over 24 points across paraphrases. [arXiv 2610.11392](https://arxiv.org/abs/2610.11392)
- Opposite direction on relevance: overconfident. Of pairs scored above 0.9, "only 66% are relevant." A two-parameter recalibration on 2,257 labelled pairs removed much of the error. [arXiv 2611.11480](https://arxiv.org/abs/2611.11480)
- Complex cases: on rheumatology vignettes Jev scored 50.0% against GPT-6 Sol's 76.9%, and became overconfident. [arXiv 2610.40318](https://arxiv.org/abs/2610.40318)
- Threshold choice: naive threshold selection exceeded the target risk "in roughly half of settings", against 7.8% with a statistical-guarantee method. [arXiv 2610.19811](https://arxiv.org/abs/2610.19811)

**Failure modes**
- *Missing evidence.* "Jev and other decision models stay confident when the evidence is removed from the input." On evidence-free inputs Jev almost always chose the same label, and good calibration on intact text did not prevent it. Submitted 4 Dec 2026. [arXiv 2612.07552](https://arxiv.org/abs/2612.07552)
- *Abstention.* No separate "insufficient evidence" output was found in the Google, TypeSafe or OpenAI docs; you add it as an option or a companion yes/no question. Jev chose "I don't know or cannot answer" on only 10.5% of 162 questions where that was right (GPT-6 Sol: 8.6%, so this is not unique to decision models). [arXiv 2609.34024](https://arxiv.org/abs/2609.34024)
- Counter-evidence: Jev 1.14 reached 89.15% recall on an explicit "Unknown" option in one multimodal benchmark, so results depend heavily on the task. [arXiv 2611.28924](https://arxiv.org/abs/2611.28924)
- TypeSafe warns "A `none of the above` option may not work well in many use cases" and suggests a companion yes/no question. [TypeSafe Choice](https://docs.typesafe.ai/primitives/choice)
- *Question interference.* Depends on the model:
  - Google states "adding or removing one doesn't change the other answers." Vendor claim; no independent test of Gemini found. [Gemini API docs](https://aistudio.google.com/docs/decisions-api)
  - TypeSafe's own 13-question test found batched and single answers within 0.004. [TypeSafe cookbook](https://docs.typesafe.ai/cookbooks/parallel_questions). Independent support: up to 20 co-questions left every tested model's answers essentially unchanged. [arXiv 2610.11392](https://arxiv.org/abs/2610.11392)
  - Some open models do interfere: bundling flipped 15.2% of Nimble-9B's choice answers and 13.7% of Clef-27B's yes/no answers. [arXiv 2611.12521](https://arxiv.org/abs/2611.12521)
  - In pathology extraction, Nimble's accuracy on one field rose from 0.490 to 0.850 with two questions per request instead of 25; Tev1 was unaffected. [arXiv 2611.20129](https://arxiv.org/abs/2611.20129)
- *Option order.* TypeSafe: "Jev leans toward the option that comes first." [Model jaggedness](https://docs.typesafe.ai/model-jaggedness). Google sorts option keys alphabetically before evaluation, so reordering the JSON has no effect. [Cloud docs](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions)
- *Long input.* TypeSafe: "Jev suffers from context rot." [Model jaggedness](https://docs.typesafe.ai/model-jaggedness). One independent test found Jev 1.13.0 flat up to 30k tokens, but with filler padding on a ticket task, which is easier than a real long document. [arXiv 2610.11392](https://arxiv.org/abs/2610.11392)
- *Reasoning.* Jev violated a basic probability rule in 54% of 15,000 conjunction-task responses. [arXiv 2610.19619](https://arxiv.org/abs/2610.19619)
- *No rationale.* Miscalibration leaves "human operators with no textual rationale to inspect." [arXiv 2610.11392](https://arxiv.org/abs/2610.11392)
- *Systematic errors hide.* Pooled calibration looked good (error 0.022 and 0.026), but probabilities "did not flag systematic errors within single fields." [arXiv 2611.20129](https://arxiv.org/abs/2611.20129)
- *Is the typed interface itself better?* A review of 28 early papers found the typed readout "has not shown an independent accuracy advantage over comparable label-probability readouts"; gains were in latency and cost. It covers only the first nine days after launch. [arXiv 2609.32160](https://arxiv.org/abs/2609.32160)

### Inferences
- The "missing evidence" finding is the biggest risk for any product that reviews whether a document adequately supports something. Pair every judgment with a separate "is there evidence for this in the input?" question, and have an LLM quote the evidence for anything flagged.
- Many questions multiply error. AA found Drex Max v1.1 got 97% of individual answers right but only 63% of documents fully right ([AA](https://artificialanalysis.ai/articles/decision-index-v2)). With 200 questions at 97% each, expect about 6 wrong answers per document (200 x 0.03).
- Over- and underconfidence both appear for the same model, so one global correction will not work; calibrate per question type.

### Gaps
- No independent academic study of Gemini Decision 2 exists yet (one day old). AA is the only outside measurement found.
- No independent test of hundreds of questions (200 to 1,000) in one call was found; the largest relevant test seen was 25.
- No independent test of realistic 30k-token business documents was found.

## 4. What do the vendors recommend, and warn against?

### Takeaway
All three position these as fast, narrow judgments inside a larger workflow. Google and TypeSafe explicitly steer multi-step reasoning, arithmetic, dates, explanations and high-stakes final decisions elsewhere.

### Cited Findings
- **Google, use for:** routing, checking inputs against many policy rules, tool selection, filtering and ranking. **Use a generative model instead for:** "Generated text, summaries, or explanations", extraction to your own schema, tool calls, and "Multi-step reasoning". [Gemini API docs](https://aistudio.google.com/docs/decisions-api)
- **Google, high stakes:** "always keep a human or a secondary verification check on high-stakes actions such as financial payouts, refunds, or access changes." Also "User-supplied text in input can argue for its own classification or attempt prompt injection." [Cloud docs](https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions)
- **Google, design advice:** one decision per question, positive phrasing, "Unrelated content lowers accuracy", and compare numbers and dates in code. [Gemini API docs](https://aistudio.google.com/docs/decisions-api)
- **Google also markets the document use:** "run dozens of compliance and rubric checks over contracts, PDFs, and multi-turn agent histories with up to 256K tokens in a single request." Note: "dozens", not a thousand. [Google blog](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/)
- **TypeSafe publishes nine failure modes:** literal reading, maths and numbers, date comparison, indirection, large irrelevant state, adversarial content, contradictory criteria, option order, generation. It says to avoid "Hiding several judgments inside one question" and "System Two tasks". [Model jaggedness](https://docs.typesafe.ai/model-jaggedness)
- **TypeSafe thresholds:** start at 0.7 for yes and 0.3 for no, send the middle to a person, and test on your own data. [Confidence](https://docs.typesafe.ai/confidence)
- **OpenAI:** use Structured Outputs when you need "extracted fields or a written explanation". Set thresholds with labelled examples. Send separate requests when one decision depends on another. [OpenAI guide](https://developers.openai.com/api/docs/guides/decisions)

### Inferences
- A pattern the evidence supports: decision model screens everything, code handles numbers and dates, and an LLM or person handles low-confidence and high-impact items. One study simulated this: escalating answers below 0.94 probability raised accuracy from 0.917 to 0.982 with 38% escalated ([arXiv 2611.20129](https://arxiv.org/abs/2611.20129)).

### Gaps
- None of the pages read gives a vendor-recommended number of questions for best accuracy.

## 5. What do 50 and 200 questions over a 30k-token input cost?

### Takeaway
Everything in the small-model tier costs about a cent or less per document. Decision models are cheapest, but Claude Haiku 5.5 and GPT-6 Luna now cost the same $0.10 per 1M input, so answering in one call without reasoning is only modestly dearer. Cost alone is a weak reason to choose a decision model; speed and native probabilities are stronger ones.

### Cited Findings

**Prices used, per 1M tokens (standard tier, 15 Dec 2026)**

| Model | Input | Cache write | Cache read | Output | Source |
|---|---|---|---|---|---|
| Gemini Decision 2 | $0.10 | n/a | n/a | $0 | [Google](https://aistudio.google.com/docs/pricing) |
| Jev 1.14 | $0.042 | n/a | n/a | $0 | [TypeSafe](https://docs.typesafe.ai/models) |
| GPT-6 Luna Decisions | $0.10 | $0.125 | $0.01 | $0 | [Vercel API](https://ai-gateway.vercel.sh/v1/models), [OpenAI](https://developers.openai.com/api/docs/guides/decisions) |
| Claude Haiku 5.5 (prompts up to 100k) | $0.10 | $0.125 | $0.01 | $0.50 | [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) |
| GPT-6 Luna | $0.10 | $0.125 | $0.01 | $0.50 | [OpenAI](https://developers.openai.com/api/docs/pricing) |
| Gemini 3.8 Flash | $0.75 | storage fee | $0.075 | $3.75 | [Google](https://aistudio.google.com/docs/pricing) |
| Gemini 3.5 Flash-Lite | $0.30 | storage fee | $0.03 | $2.50 | [Google](https://aistudio.google.com/docs/pricing) |
| Claude Opus 5.5 (frontier) | $4 | $5 | $0.20 | $20 | [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) |
| GPT-6.3 Astra (frontier) | $8 | $10 | $0.40 | $40 | [OpenAI](https://developers.openai.com/api/docs/pricing) |

- Gemini 3.8 Flash prices double on 1 Jan 2027, to $1.50 input and $7.50 output. [Google](https://aistudio.google.com/docs/pricing)

### Inferences
**Our calculation, not a vendor figure.** Assumptions: 30,000-token input; 60 tokens per question including criteria; identical token counts across vendors; no hidden reasoning tokens. LLM output is either 15 tokens per question (answer only) or 80 (answer plus a short reason and quote).

Input tokens: 50 questions = 30,000 + 50 x 60 = 33,000. 200 questions = 30,000 + 200 x 60 = 42,000.

Worked examples:
- Gemini Decision 2, 200 questions: 42,000 x $0.10 / 1M = $0.0042
- Haiku 5.5, 200 questions, answer plus reason: 42,000 x $0.10 / 1M + (200 x 80 = 16,000) x $0.50 / 1M = $0.0042 + $0.0080 = $0.0122
- Haiku 5.5, 200 separate cached calls, answer plus reason: write 30,000 x $0.125 + read 199 x 30,000 x $0.01 + questions 12,000 x $0.10 + output 16,000 x $0.50, all / 1M = $0.00375 + $0.0597 + $0.0012 + $0.0080 = $0.0727

| Cost per document | 50 questions | 200 questions |
|---|---|---|
| Jev 1.14, one call | $0.0014 | $0.0018 |
| Gemini Decision 2, one call | $0.0033 | $0.0042 |
| GPT-6 Luna Decisions, one call, uncached | $0.0033 | $0.0042 |
| Haiku 5.5 or GPT-6 Luna, one call, answers only | $0.0037 | $0.0057 |
| Haiku 5.5 or GPT-6 Luna, one call, with reasons | $0.0053 | $0.0122 |
| Haiku 5.5 or GPT-6 Luna, one cached call per question, with reasons | $0.021 | $0.073 |
| Gemini 3.5 Flash-Lite, one call, with reasons | $0.020 | $0.053 |
| Gemini 3.8 Flash, one call, with reasons | $0.040 | $0.092 |
| Claude Opus 5.5, one call, with reasons | $0.212 | $0.488 |
| GPT-6.3 Astra, one call, with reasons | $0.424 | $0.976 |

- Per 1,000 documents at 200 questions: about $4 for Gemini Decision 2, $12 for Haiku 5.5 with reasons, $488 for Opus 5.5.
- Reasoning changes the picture. AA measured Haiku 5.5 at $861 (Low) and $6,218 (Max) per 1M tasks, against $341 for Gemini Decision 2: 2.5x and 18x. [AA index](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index)
- Caching helps when the same document is asked about again. Gemini Decision 2 has none, so "Repeated input across requests counts in full." [Gemini API docs](https://aistudio.google.com/docs/decisions-api) GPT-6 Luna Decisions does: a repeat 50-question call with a cached input costs about 30,000 x $0.01 / 1M + 3,000 x $0.10 / 1M = $0.0006.
- Some vendors bill the input once per question. AA found GLiDE v1.2 used about 63k input tokens on a task that took Drex Max v1.1 about 9k. Check this before choosing on list price. [AA v2 article](https://artificialanalysis.ai/articles/decision-index-v2)
- Fit at 30k tokens: Jev's default limit is 32k for the input plus the longest question, so 30k fits with about 2k to spare. Slightly larger inputs need the long-context header. Microsoft Decision-1's 32,768-token window leaves very little room.
- A political-science study found "no cost advantage over GPT-6 Luna at OpenAI's batch prices" for Jev. [arXiv 2610.06625](https://arxiv.org/abs/2610.06625)

### Gaps
- Real token counts differ by vendor tokenizer; Anthropic says Claude 4.7 and later use a tokenizer producing about 30% more tokens for the same text ([Anthropic](https://platform.claude.com/docs/en/about-claude/pricing)). That would raise the newer Claude rows. Measure on real documents.
- No measured latency for 200 questions over 30k tokens. Google's "nearly flat from 1 to 100 questions" claim is for Decision 1, at contexts up to 16K tokens. [Google blog](https://blog.google/innovation-and-ai/technology/developers-tools/gemini-decisions-api/)
