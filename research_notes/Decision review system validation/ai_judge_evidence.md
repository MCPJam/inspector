# Can AI graders reliably judge specs, strategy and business decisions against rubrics, and how should multi-criteria scoring be designed? (evidence as of 15 December 2026)

**How to read these notes.** "Measured" = a reported empirical result. "Opinion" = author argument or vendor claim. "Own calculation" = arithmetic done for these notes (method given). Many 2026 sources are arXiv preprints, not peer reviewed. Findings from models before 2025 are marked *older*. Read-depth codes: **[T]** = the passage was read directly in the source text; **[S]** = figures came through a page summarizer or a search extract and should be spot-checked before being quoted in public.

**Verdict on each design assumption (inference from the evidence below)**

| Proposal assumption | Verdict | Main reason |
|---|---|---|
| Yes/no questions are more reliable than 0-4 scores | Partly holds | Good for checkable facts and diagnosis. For holistic quality, 5-point ratings matched humans better than binary decomposition in 31 of 36 contrasts |
| 150-300 questions per artifact | Does not hold | 200 checks at a 5% false alarm rate give about 10 false alarms per spec. UK MCA manual: typical range is 6 to 20 criteria |
| A decision model can do the scoring | Plausible for cost, unproven for this use | Near parity with small LLM judges at 1/16 to 1/357 of the cost, but not tested on specs or strategy, and both share the same errors |
| A reasoning model investigates weak scores | Partly holds | Cuts cost, barely raises accuracy. Looking only at weak scores never catches a confident wrong pass |
| Aggregate by family using MCDA | Does not hold as described | HMT says simple scoring and weighting is not MCDA. MCDA ranks options; a single proposal has no swing to weight |
| 15-20 specs x 50 criteria x 2-3 raters validates it | Does not hold per criterion | Per-criterion kappa 95% range is about +/-0.35 to 0.46 |
| Agreement with human graders is the right target | Weak | Single experts agree at ICC about 0.25 to 0.34 on business plans and papers. Agreement is not outcome prediction |
| Founders decide | Holds, with safeguards | Automation bias is measured even in trained experts; founders should record a view before seeing AI output |

## 1. What does recent research show about LLM-as-judge and rubric/checklist grading?

### Takeaway
Decomposition helps for verifiable, atomic facts and for telling people what is wrong. It is not a generally better way to match human judgment of overall quality. Judges are fairly repeatable when well set up, but severity offsets, version shifts, shared errors and style bias remain, and repeatability or judge-to-judge agreement does not establish correctness.

### Cited Findings

**Decomposition into binary questions (mixed)**
- Against (measured, 2026): across three benchmarks (SummEval, QAGS, USR) and six judge models, ordinary five-point ratings had the highest mean Spearman correlation with humans for every judge, beating six-question binary decomposition in 31 of 36 planned contrasts after global correction. The authors conclude binary decomposition suits atomic verification and question-level diagnosis but is not a better default for holistic constructs. NeurIPS 2026 workshop poster. [S] — [Ask, Then Grade](https://neurips.cc/virtual/2026/161241)
- For (measured, 2025): decomposed criteria correlated r = 0.78 with legal experts versus 0.35 for pointwise LLM scoring; 11.95% of LLM-written criteria needed expert revision. Note the criteria came from gold answers, which specs do not have. [S] — [DeCE](https://arxiv.org/abs/2509.16093)
- For (measured, *older*, 2024-25): yes/no checklists were proposed to fix low agreement and high variance across evaluator models. Its strength is evaluator consistency. [S] — [CheckEval](https://arxiv.org/abs/2403.18771)
- Against (measured): a RAND report found criteria decomposition consistently underperformed simpler approaches. [S, search extract only] — [RAND RRA4618-1](https://www.rand.org/content/dam/rand/pubs/research_reports/RRA4600/RRA4618-1/RAND_RRA4618-1.pdf)
- Rubric-level judging "remains far from solved": on 3,486 instances GPT-4o scored only 55.97% on the hard subset. Judging one rubric item at a time beat judging a checklist together, and explicit reasoning improved accuracy. GPT-4o is an older model. [T] — [RubricEval, Mar 2026](https://arxiv.org/pdf/2603.25133v1)

**Decision models specifically (directly relevant to the proposal)**
- Measured, Sept-Oct 2026: two decision models (Jev; Perplexity's Decider) versus three flash-tier LLM judges on 5,003 unit-criterion pairs from nine panels in seven public benchmarks. Each decision model trailed significantly in at most 6 of 27 comparisons, while the LLM judges cost 16 to 357 times as much. [T] — [Decision Models vs. LLMs as Rubric Judges](https://arxiv.org/pdf/2609.29769)
- Same paper, shared errors: 96.0% of LLM verdicts on Jev's most confident errors repeated the same wrong answer, versus 50.3% expected if errors were independent (86.5% vs 47.9% for the Decider). On all seven ordinal panels judges agreed with each other more than with the human labels. [T] — [same](https://arxiv.org/pdf/2609.29769)
- Same paper, cascades: sending uncertain verdicts to an LLM judge beat the best single judge by at most 2.7 points, even with oracle thresholds; higher-tier fallbacks did not change the picture. [T] — [same](https://arxiv.org/pdf/2609.29769)
- Same paper, base-rate trap: on HelpSteer2 a predictor that always gives the same score (60.0% accuracy) beat every one of Jev's five judges. [T] — [same](https://arxiv.org/pdf/2609.29769)
- Same paper, limits: decision models were tested only with all criteria in one request, and the authors did not test whether questions in one request influence each other. Panels were essays, chemistry answers, dialogue and chatbot replies, not specs or strategy. [T] — [same](https://arxiv.org/pdf/2609.29769)

**Halo and criteria correlation**
- Measured, preregistered, 2026: 12 LLM judges, 2,377 essays. Judges' mean residual halo was r = .264 (range .15 to .49). On a same-instrument check there was no credible evidence that judge halo exceeds the trained-human range. Scoring each dimension in a separate call halved halo (exploratory). [T] — [LLM Judges as Raters](https://arxiv.org/pdf/2608.29517)
- When one prompt scores several criteria, the order of the criteria shifts the scores; a few random permutations reduce option-position bias. [S] — [EMNLP Findings 2026](https://aclanthology.org/2026.findings-emnlp.1444/)
- In the decision-model paper, judging one criterion at a time instead of the whole rubric gave a correction-surviving accuracy change in only 2 of 27 cases (about +6 points each, both on essays). So separate calls are a halo safeguard more than an accuracy gain. [S] — [same](https://arxiv.org/pdf/2609.29769)

**Severity and version drift**
- Judges whose correlation with humans sat in a narrow .47 to .56 band differed by up to 219 points on a 0-1000 scale in severity. Judge severity SD was 8 to 15 times that of trained raters. [T] — [LLM Judges as Raters](https://arxiv.org/pdf/2608.29517)
- All five model version changes tested shifted severity beyond chance, by up to 133 of 1000 points. Remedies tested: 30 to 100 human-anchored items recover most of the recoverable error, and re-scoring a fixed 20-item set caught 4 of 5 shifts. [T] — [same](https://arxiv.org/pdf/2608.29517)

**Test-retest**
- Averaging repeats buys stability, not accuracy: self-consistency reached phi of at least .80 with one or two calls, yet accuracy still lost to a second trained human on 3 of 4 English instruments. [T] — [same](https://arxiv.org/pdf/2608.29517)
- Older or open models can be poor: Krippendorff's alpha between repeated runs of the same judge was 0.27 to 0.56 on MT-Bench and 0.33 to 0.79 on a binary factual task. [S] — [Rating Roulette, 2025](https://arxiv.org/html/2510.27106)

**Position, verbosity, style and self-preference**
- 2026 test of five judges (Gemini 2.5 Pro/Flash, Claude Sonnet 4, GPT-4o, Llama 3.3-70B): position bias at most 0.04. Style bias was the largest: 0.10 to 0.76, with four of five models at 0.40 or above. Verbosity bias varied in sign (-0.12 to +0.44). [S] — [Judging the Judges](https://arxiv.org/html/2604.23178)
- Position effects can still bite in strategy tasks: pairwise verdicts on business models survived swapping the order at most 80.9% of the time (*older*, GPT-4 era). [T] — [Doshi et al., Strategic Management Journal](https://discovery.ucl.ac.uk/10198793/7/Vanneste_Strategic%20Management%20Journal%20-%202024%20-%20Doshi%20-%20Generative%20artificial%20intelligence%20and%20evaluating%20strategic%20decisions.pdf)
- LLM reviewers scored LLM-written papers higher than human-written ones (6.21 vs 5.94) and accepted more of them (78% vs 49%) in a simulation, while human annotators preferred the human paper in 56.7% of pairs. [S] — [LLM-REVal, 2025](https://arxiv.org/html/2510.12367v1)

**Calibration of probabilities**
- Jev's yes probabilities on binary panels had expected calibration error of 0.056 to 0.096. On ordinal panels its confidence only weakly ranked its own errors (AUROC 0.57 to 0.70 on six panels, 0.49 on the seventh). [T] — [Decision Models paper](https://arxiv.org/pdf/2609.29769)
- For LLM judges, elicited probabilities had lower calibration error than logprobs (0.12 vs 0.27) over 490 pairs. [S] — [arXiv 2603.12520](https://arxiv.org/pdf/2603.12520)
- A 2026 study of social-science measurement reports that all tested confidence proxies were poorly calibrated. [S] — [arXiv 2605.11954](https://arxiv.org/pdf/2605.11954)

**Agreement is not validity**
- Rewriting unclear rubric clauses raised agreement among five LLM judges (Krippendorff's alpha +0.069, 95% CI 0.046 to 0.092) but did not change agreement with experts (Kendall tau difference -0.007, CI -0.037 to 0.021). [T] — [Agreement Without Alignment, Oct 2026](https://arxiv.org/pdf/2610.13303)
- The same judge correlated 0.43 to 0.61 with three experts and 0.03 to 0.07 with five crowdworkers on the same summaries. Agreement is a joint property of the judge and the panel chosen. [T] — [Agreement With Humans Is Not a Property of the Judge, Nov 2026](https://arxiv.org/pdf/2611.39969)

**Verifiable versus subjective expert tasks**
- On atomic, expert-written criteria for professional reports, human experts agreed strongly (Fleiss' kappa 0.912 on 1,127 re-annotated pairs), and the best judges reached macro-F1 of about 79 overall, roughly 69 to 72 on Finance and 79 to 83 on Consulting. [S] — [ProfBench, ICLR 2026](https://arxiv.org/html/2510.18941v1)

### Inferences
- Split the question bank by type. Use yes/no with a required quote for presence checks ("does the spec name a user and cite an interview?"). Use a small number of anchored 0-4 ratings, or pairwise comparison, for judgment ("is the core bet sound?").
- "The reasoning model agrees with the decision model" is weak evidence. Sample confident passes for human review, not just weak scores.
- Any absolute threshold ("below 2.5 needs rework") is unsafe without a human-anchored calibration set and pinned model versions.
- Every reported accuracy should be shown next to "always answer yes".

### Gaps
- No study found that tests decision models on product specs, strategy memos or business decisions.
- No direct measurement found of how accuracy falls as redundant criteria are added to one request.
- Self-preference figures for the newest frontier models were not found in a form worth quoting.

## 2. How well do AI judgments match experts or outcomes on ideas, proposals, papers, plans, PRDs and forecasts? How well do experts agree?

### Takeaway
Experts agree weakly with each other on this kind of work, and AI often matches the average expert about as well as, or somewhat better or worse than, one more expert would. Evidence that either predicts real outcomes is thin, and AI review of proposals misses most planted flaws.

### Cited Findings

**Human ceiling**
- Journal peer review meta-analysis (48 studies, 70 coefficients): mean ICC/r .34 (95% CI .28 to .40), mean Cohen's kappa .17 (.13 to .21). *Older (2010), still the standard reference.* [S] — [Bornmann et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC3001856)
- Business plans: 138 plans, 137 judges, 3 to 5 judges per plan using one rubric. ICC between individual investors was 0.25. [S] — [Csaszar, Ketkar & Kim 2024](https://arxiv.org/html/2408.08811v1)
- NeurIPS 2021: two independent committees disagreed on 23% of 882 papers, and about half of accepted papers would change on a rerun. [S] — [NeurIPS blog](https://blog.neurips.cc/2021/12/08/the-neurips-2021-consistency-experiment), [arXiv 2306.03262](https://arxiv.org/abs/2306.03262v1)
- NeurIPS 2014 revisited: 50% of variation in reviewer quality scores was subjective in origin. For accepted papers scores had no correlation with later citations. The process was good at finding poor papers and poor at finding good ones. [S] — [Cortes & Lawrence 2021](https://arxiv.org/abs/2109.09774)
- UK research grants: reviewers correlated 0.24 with each other, panel members 0.38. [T] — [Thelwall et al., Sept 2026](https://arxiv.org/pdf/2609.25327)
- Caution: agreement estimated only on high-quality, similar proposals can be understated because of restricted range. [S] — [Erosheva et al.](https://par.nsf.gov/servlets/purl/10254055)

**AI versus experts**
- Business plans (*older, GPT-3.5*): average LLM-investor correlation 0.52, higher than investors' ICC with each other; the difference was significant only at the 10% level. [S] — [Csaszar et al.](https://arxiv.org/html/2408.08811v1)
- Business models (*older, GPT-4 era*), two studies of 60 each: single AI evaluations were often inconsistent and biased, but aggregates across models, roles and prompts resembled expert rankings. In study 1 the aggregate reached Pearson 0.675 with experts, versus 0.447 for human non-experts. [T] — [Doshi et al.](https://discovery.ucl.ac.uk/10198793/7/Vanneste_Strategic%20Management%20Journal%20-%202024%20-%20Doshi%20-%20Generative%20artificial%20intelligence%20and%20evaluating%20strategic%20decisions.pdf)
- 2,267 recent UK grant applications, six open-weight models: the best model's scores correlated 0.26 with average reviewer scores and 0.17 with average panel scores. The authors call scores individually inaccurate and too weak to replace expert review at the final panel, but possibly useful for flagging the weakest proposals. [T] — [Thelwall et al. 2026](https://arxiv.org/pdf/2609.25327)
- Research hypotheses: in an audit with thousands of scientists, no LLM judge exceeded r = 0.35 with experts on any dimension, and judges clustered in the upper-middle of the scale. [S] — [arXiv 2606.08251](https://arxiv.org/html/2606.08251)
- Startup pitches, one fund, Dec 2026: four criteria distilled from the committee's own reviews of 35 one-minute pitches ranked those pitches at 0.92 on an alignment score where random order gets 0.63. Applying criteria one at a time did best. In production the filter held back 51 of 110. Limits stated by the authors: one fund, the same 35 pitches were used to write and test the criteria, and no outcome data. [T] — [Arbuzov & Mosbacker](https://arxiv.org/pdf/2612.14092)
- Weak evidence often quoted: 85% accuracy predicting Shark Tank deals. The base rate was 66% deals, the test was a 10-20% holdout of 600 pitches after trying many factor combinations, and the outcome is an on-screen deal, not business success. [T] — [arXiv 2507.03721](https://arxiv.org/pdf/2507.03721)

**Planted-defect test on real proposals (the closest match to the proposal's use)**
- Measured, Mar 2026: six real EPSRC proposals, 42 seeded flaws, 7,347 observations. Overall detection was 21.2%. Reviewing section by section found 29%; a single pass and a "council of personas" each found 17%. [T] — [Thorne et al.](https://arxiv.org/pdf/2603.08281)
- Section-level review was also more repeatable (ICC 0.50) than a single pass (0.14) or the council (0.11). Clarity flaws were almost never found (6%); alignment flaws were found most (41%). [T] — [same](https://arxiv.org/pdf/2603.08281)
- Human evaluation found LLM feedback largely valid but skewed toward compliance checking over holistic assessment. [T] — [same](https://arxiv.org/pdf/2603.08281)

**Predicting real outcomes**
- 30 live Kickstarter tech projects, launched after model training cutoffs, 870 pairwise comparisons per model: Gemini 2.5 Pro's ranking correlated 0.74 with funds raised and GPT-5 models 0.67 to 0.71. The two reported MBA-trained experts scored 0.45 and 0.04; a manager crowd 0.19. The gap between Gemini and the better expert was not significant at 5% (p = 0.063). Combining human and AI did not beat AI alone. Authors note 30 projects limits power and that funds raised is a proxy. [S] — [The Strategic Foresight of LLMs, Feb 2026](https://arxiv.org/html/2602.01684)
- A/B tests: prompted LLMs picked the better of two headlines at most about 65% of the time, versus 82 to 84% for models trained on past results (*older models*). [S] — [LOLA](https://arxiv.org/html/2406.02611v3)
- Simulated A/B testing matched 67% of 47 historical tests. [S, search extract, authors' own system] — [arXiv 2603.01024](https://arxiv.org/pdf/2603.01024)

**PRDs and requirements**
- An LLM judge scoring generated requirements on three ISO/IEC/IEEE 29148 attributes correlated significantly with five human evaluators on 50 requirements. This tests how requirements are written, not whether the product should be built. [S] — [Requirements Engineering, 2026](https://link.springer.com/article/10.1007/s00766-026-00462-z)

### Inferences
- With a single-expert ICC of 0.25, the average of 3 raters has reliability 0.50 (own calculation, Spearman-Brown: 3 x 0.25 / (1 + 2 x 0.25)). A perfect judge could then correlate at most about 0.71 (square root of 0.50) with that average. Set targets against this ceiling, not 1.0.
- The fair test is "does the AI agree with each founder about as well as the founders agree with each other?"
- The most transferable positive design is small: a few criteria distilled from the team's own past judgments, applied one at a time and averaged. It points to 4 to 12 criteria rather than 300.
- The Kickstarter result supports AI for **ranking alternatives against a measurable outcome**, not for rubric scoring of one document.
- Low detection on seeded flaws means "no weak scores" must not be shown as "this spec is sound".

### Gaps
- **No study found that validates AI judgment of product specs or PRDs against expert product judgment or later product outcomes.** This is the central unproven claim.
- The seeded-flaw study used open-weight models; current frontier models may detect more.
- The third Kickstarter expert's correlation and the interval bounds were not in the page text that was read.

## 3. Statistics: what can 15-20 artifacts, 50 criteria and 2-3 raters show?

### Takeaway
The pilot can estimate overall agreement roughly and expose broken questions. It cannot validate individual criteria, rank them, or show outcome prediction. Seeded defects, paired comparisons and a per-finding precision audit give far more information for the same effort.

### Cited Findings
- Agreement studies should report chance-corrected statistics: raw accuracy overstates agreement compared with Krippendorff's alpha. [S] — [Rating Roulette](https://arxiv.org/html/2510.27106)
- Google allows code-review checks to produce up to 10% effective false positives. [T] — [Sadowski et al., CACM 2018 (*older*)](https://6826.csail.mit.edu/2020/papers/google-analysis-cacm.pdf)
- Seeded-flaw testing has been used on real proposals with a handful of documents (6 proposals, 42 flaws). [T] — [Thorne et al.](https://arxiv.org/pdf/2603.08281)

### Inferences
All figures below are **own calculations**. Assumptions: two raters with the same base rate, Wilson intervals for proportions, 6,000 simulated samples per kappa row, independent checks unless stated.

**a) Agreement on one criterion, observed 80%**

| Specs | Agree | 95% CI |
|---|---|---|
| 15 | 12 | 55% to 93% |
| 20 | 16 | 58% to 92% |
| 100 | 80 | 71% to 87% |
| 200 | 160 | 74% to 85% |

**b) Cohen's kappa on one criterion** (range in which 95% of observed values fall)

| True kappa | Share of "yes" | n = 15 | n = 20 | n = 100 |
|---|---|---|---|---|
| 0.4 | 50% | -0.11 to 0.86 | -0.03 to 0.79 | 0.22 to 0.58 |
| 0.6 | 50% | 0.12 to 1.00 | 0.20 to 0.90 | 0.43 to 0.75 |
| 0.6 | 90% | -0.10 to 1.00 | -0.07 to 1.00 | 0.27 to 0.84 |

- Formula at 50% base rate: SE = sqrt(1 - k^2) / sqrt(n). For k = 0.6, n = 20: 0.8 / 4.47 = 0.179, so +/-0.35. For k = 0.4, n = 15: 0.917 / 3.87 = 0.237, so +/-0.46.
- Items needed for +/-0.2: 62 to 81. For +/-0.1: 246 to 323.
- At a 90% base rate with 15 specs, kappa is undefined in 8 to 11% of samples because everyone gives the same answer. Questions nearly every spec passes cannot be validated this way.

**c) Picking winners from 50 criteria**
- If all 50 criteria truly have mediocre kappa 0.4, about 8 to 9 will still show 0.6 or more by luck, and the best will average 0.81 (20 specs) to 0.87 (15 specs). "Keep the questions that scored well" mostly selects noise unless retested on new specs.
- Testing each criterion against coin-flip agreement: at alpha .05 with 20 specs, 15 of 20 must agree (power 80% if true agreement is 80%). With Bonferroni for 50 tests (alpha .001), 18 of 20 must agree and power falls to 21%. With 15 specs: 14 of 15, power 17%.

**d) Pooling helps less than it looks**
- 20 specs x 50 criteria = 1,000 judgments, but judgments on one spec are correlated. Design effect = 1 + 49 x rho. At rho = 0.1 it is 5.9, so about 169 effective judgments (+/-6 points at 80% agreement). At rho = 0.3 it is 15.7, so about 64 (+/-10 points).
- So overall agreement to within 6 to 10 points is achievable. Bootstrap by spec, not by judgment. The result describes these specs, authors and raters only.

**e) False alarm volume per sound artifact** (expected count; chance of at least one; 95% range)

| Checks | 1% false alarm rate | 5% | 10% |
|---|---|---|---|
| 50 | 0.5; 39%; 0-2 | 2.5; 92%; 0-6 | 5; 99.5%; 1-9 |
| 100 | 1; 63%; 0-3 | 5; 99%; 1-10 | 10; ~100%; 5-16 |
| 200 | 2; 87%; 0-5 | 10; ~100%; 4-16 | 20; ~100%; 12-29 |
| 300 | 3; 95%; 0-7 | 15; ~100%; 8-23 | 30; ~100%; 20-41 |

- Chance of at least one = 1 - (1 - a)^K. Example: 1 - 0.95^50 = 92%. Correlated checks leave the expected count unchanged but make alarms arrive in clumps.

**f) Share of flags that are real** (assume 70% of real problems are caught)

| Checks | Real problems | False alarm rate | True / false flags | Precision |
|---|---|---|---|---|
| 50 | 3 | 5% | 2.1 / 2.4 | 47% |
| 200 | 5 | 5% | 3.5 / 9.8 | 26% |
| 200 | 5 | 1% | 3.5 / 2.0 | 64% |
| 200 | 10 | 1% | 7.0 / 1.9 | 79% |

- To reach 80% precision with 200 checks and 5 real problems, the per-check false alarm rate must be about 0.45%. With 50 checks and 3 real problems it is about 1.1%. Fewer questions is the cheapest way to better precision. The 70% catch rate is generous next to the 21 to 29% measured on grant proposals.

**g) Outcome prediction**
- If 5 of 20 historical specs failed and the score has a true AUC of 0.70, the 95% CI is about 0.41 to 0.99 (Hanley-McNeil). It cannot be told apart from chance. An overall ranking correlation of 0.5 with 20 specs has a CI of 0.05 to 0.78.
- Historical specs also carry hindsight bias (raters know what happened) and possible leakage. Strip outcomes and dates and use raters who were not involved where possible.

**h) Better designs at this scale**

| Design | What it answers | Size and precision |
|---|---|---|
| Seeded defects: 10 sound specs, 4 to 6 planted flaws each | Does it catch real problems? | 60 flaws: 80% catch rate has CI 68% to 88%. 40 flaws: 65% to 90% |
| Clean controls | How noisy is it? | Zero false alarms in 60 checks only shows the rate is below about 5% (rule of three: 3/n); 300 checks for below 1% |
| Per-finding audit: founders mark each finding real / not real / not worth it, blind to source | Is it worth reading? | 100 findings at 70%: CI 60% to 78%. 200 findings: 63% to 76% |
| Pairwise comparison of specs | Can it rank? | 20 specs give 190 pairs, 15 give 105. Pairs sharing a spec are not independent, so bootstrap by spec |
| Baseline arm: one plain "what are the three biggest problems?" prompt | Does the framework bank add anything? | About 81 findings per arm to tell 80% from 60% precision with 80% power, before clustering |
| Repeat runs, 3x on the same spec | Is it stable? | Cheap; do this first |

- Recommended order: repeat runs, then seeded defects against the plain-prompt baseline, then a live per-finding audit. Use the 15 to 20 historical specs to debug wording and set severity, not as proof.

### Gaps
- The per-check false alarm rate for AI review of specs is unknown. The tables show consequences, not predictions.
- The correlation between questions (rho) must be measured on real data; 0.1 and 0.3 are illustrative.

## 4. MCDA: what does the UK guidance say, and does it fit grading a single proposal?

### Takeaway
The guidance exists and is narrower than the proposal assumes: MCDA compares options at the longlist stage with expert facilitation and swing weights, and HMT explicitly separates it from simple scoring and weighting. It is the wrong tool for an overall grade on one proposal, though its ideas on thresholds, independence and sensitivity are useful.

### Cited Findings

All points in this block are from HM Treasury, *Use of Multi-Criteria Decision Analysis in options appraisal of economic cases*, "Updated 16 May 2024", read directly. [T] — [GOV.UK](https://www.gov.uk/government/publications/green-book-supplementary-guidance-multi-criteria-decision-analysis/use-of-multi-criteria-decision-analysis-in-options-appraisal-of-economic-cases)
- **Purpose:** selecting from or ranking a set of choices assessed against several criteria. It helps make "rational choices between alternative options".
- **When:** at the longlist stage, when the standard filter does not give a clear way forward. It must not be applied at the shortlist stage, where cost-benefit or cost-effectiveness analysis is required.
- **Proportionality:** only when specifically required, with facilitators who have professional Operational Research MCDA competence and HMT training.
- **Not simple scoring:** MCDA "should not be confused with simple scoring and weighting", which is described as not compliant with Green Book advice.
- **Swing weighting:** weights reflect the gap between best and worst options on a criterion and how much that gap matters. Weights "must not be derived from their relative importance alone". Its example: car safety matters greatly, but if all the cars score about the same, safety gets little weight.
- **Independence:** criteria should be mutually independent, without one causing another. Correlated scores are a warning sign, but correlated criteria should not be dropped unless a causal link is clear.
- **Sensitivity analysis:** the last step tests whether the ordering of options changes under other scores or weights, including unresolved disagreements.
- **Thresholds:** the Green Book filter that comes before MCDA rates choices red, amber or green; red-rated choices fail the minimum threshold and are dropped.
- **Wording check:** the page does not use the terms "preferential independence" or "double counting".

Those two terms are in the older, fuller government manual (2009). [T] — [Multi-criteria analysis: a manual](https://assets.publishing.service.gov.uk/government/uploads/system/uploads/attachment_data/file/7612/1132618.pdf)
- **Preference independence:** adding weighted scores is only appropriate if criteria are mutually preference independent. The test is whether you can score options on one criterion without knowing their scores on the others.
- **Double counting:** should not be allowed, because it gives an effect more weight than it deserves. Correlated scores alone do not prove double counting; needing to look at criterion X to score criterion Y does.
- **Number of criteria:** keep it as low as is consistent with a well-founded decision. Over a hundred can occur for very large technical choices, but a typical range is six to twenty.
- **Hurdles:** options below a minimum level can be rejected outright, because strength elsewhere cannot compensate.

### Inferences
- With one proposal there is no best-to-worst gap, so swing weights cannot be set. A weighted total for a single spec is simple scoring, not MCDA.
- The exception is useful: if each spec must include two or three real alternatives and "do nothing", MCDA-style comparison becomes valid.
- Thirty frameworks will overlap. Jobs to Be Done, Mom Test and similar methods all ask for evidence of a real customer problem. One missing interview could fail ten questions in four families and look like ten problems. Merge questions by underlying failure before scoring and count root causes.
- Averaging lets a strength hide a fatal flaw. Use a few pass/fail hurdles, then show a profile by family with no grand total.
- If any aggregate is kept, publish how often the conclusion changes under equal weights, dropped families and plausible score error.

### Gaps
- Whether the Green Book core text has changed the paragraph this guidance cites (4.44) since May 2024 was not checked. The supplementary page itself still shows 16 May 2024.

## 5. Decision hygiene: what actually improves decision quality?

### Takeaway
The best-supported ideas are structured, separate judgments made before an overall view, combining scores by a fixed rule where an outcome can be measured, and averaging independent judgments. Most of that evidence comes from hiring, not strategy. Pre-mortems, mandated checklists and decision journals have thinner support than their popularity suggests.

### Cited Findings
- **Mechanical versus holistic combination (measured, meta-analysis):** for job performance, combining the same information by rule correlated .44 with performance versus .28 for expert holistic judgment. The job-performance row has 9 effect sizes, and the rule's advantage shrank under strict adjustment (.40). *Older (2013).* [T] — [Kuncel et al.](https://www.Gwern.net/doc/statistics/prediction/2013-kuncel.pdf)
- **Wider evidence (measured, *older*, 2000):** mechanical prediction was about 10% more accurate on average across health and behaviour, and substantially better in 33 to 47% of studies. [S] — [Grove et al.](https://typeset.io/pdf/clinical-versus-mechanical-prediction-a-meta-analysis-4wov3bdnn5.pdf)
- **Structured interviews (measured):** they emerged as the top-ranked selection procedure in a 2022 re-analysis that cut many other estimates by .10 to .20. [S] — [Sackett et al. 2022](https://ink.library.smu.edu.sg/lkcsb_research/6894)
- **Mediating Assessments Protocol (opinion, by analogy to hiring):** choose a handful of assessments in advance, score each independently on facts, and hold the overall view until all are done. The article gives no experiment on strategic decisions. Kahneman's 1956 army work found averaging six attribute scores beat intuition, and an intuitive rating added after the structured ones did best. [S] — [MIT Sloan Management Review 2019](https://sloanreview.mit.edu/article/a-structured-approach-to-strategic-decisions/)
- The authors reportedly say quantifiable evidence of its effectiveness is very hard to get. [S, news report] — [NZ Herald](https://nzherald.co.nz/business/nobel-prize-winning-psychologist-daniel-kahneman-to-ceos-dont-trust-your-gut/WH6MBXNS3POO62OAUGQYTKSFBA)
- **Pre-mortem (thin):** 178 students judging a flu plan lost more confidence in the plan with a pre-mortem than with pros/cons lists. The "30%" claim comes from a 1989 study that counted reasons, not their quality. Neither tested real projects. [S] — [Review of the evidence](https://corporate.jcx.au/premortem)
- **Checklists depend on use (measured, *older*):** mandated surgical checklists across 101 Ontario hospitals were not followed by a significant fall in deaths (0.71% to 0.65%), unlike the earlier WHO before-and-after study. [S] — [Urbach et al. 2014](https://pubmed.ncbi.nlm.nih.gov/24620866/)
- **Debiasing training (measured, *older*):** trained business students were 29% less likely to choose the inferior, hypothesis-confirming answer in a later course case. [S] — [Sellier et al. 2019](https://marketing.wharton.upenn.edu/wp-content/uploads/2019/12/01.06.2020-Morewedge-Carey-PAPER-DebiasingTransferstotheField.pdf)
- **Hindsight bias (measured, *older*):** having 194 neuropsychologists list reasons for each possible diagnosis reduced it; warnings alone have generally failed. [S] — [Arkes et al. 1988](https://www.Gwern.net/doc/psychology/cognitive-bias/sunk-cost/1988-arkes.pdf)

### Inferences
- The hiring evidence supports a fixed rule only when the rule can be fitted or checked against outcomes. A startup with 20 specs cannot fit weights, so equal weights over a few criteria are the honest default.
- "A handful" of assessments is a long way from 150 to 300 questions. The closest fit to the evidence is about 5 to 8 independently scored dimensions with the checks underneath as supporting evidence.
- Founders should score separately and write down their view before seeing each other's or the AI's.
- A decision log with a stated prediction, confidence and review date is worthwhile mainly because it creates the outcome data this system lacks.

### Gaps
- No controlled study found showing that the Mediating Assessments Protocol improves strategic or product decisions.
- No direct evidence found that decision journals improve later decisions.

## 6. Risks: gaming, automation bias, alert fatigue, homogenization and novelty

### Takeaway
All four risks have some measured support. The sharpest practical constraint is precision: teams ignore noisy reviewers, so a short list of well-evidenced findings is worth more than full coverage.

### Cited Findings

**Alert fatigue and AI code review**
- 22,000+ comments, 16 AI review actions, 178 repositories: in merged PRs the four main tools had 0.9% to 19.2% of comments addressed, versus 60% for human reviewers. Short, specific comments with code, and manually triggered reviews, did better. Mostly *older models*. [S] — [Sun et al.](https://arxiv.org/html/2508.18771v2)
- Newer tools do better by **vendor-reported** figures (April 2026, public repositories, an LLM judging whether a comment was addressed): Cursor Bugbot 78%, Greptile 63%, CodeRabbit 49%, GitHub Copilot 47%, Codex 45%, Gemini 31%. Cursor is ranking its own product first. [S] — [Cursor](https://cursor.com/blog/bugbot-learning)
- Cursor says Bugbot averages about 0.7 flagged bugs per run after resolution rose from 52% to over 70%. [S] — [Cursor, Jan 2026](https://cursor.com/blog/building-bugbot)
- In one company, 73.8% of AI comments were marked resolved, but average PR closure time rose from 5h52m to 8h20m. [S] — [Automated Code Review In Practice](https://arxiv.org/html/2412.18531v2)
- Google's rule for code-review checks is at most 10% effective false positives, and each finding must be understandable and actionable. [T] — [CACM 2018](https://6826.csail.mit.edu/2020/papers/google-analysis-cacm.pdf)

**Automation bias**
- Randomized trial, 44 physicians with 20 hours of AI training: those shown deliberately wrong LLM advice on some cases scored 73.3% versus 84.9%, an adjusted drop of 14.0 points (95% CI 8.3 to 19.7), although using the advice was optional. Small preprint. [S] — [medRxiv 2025](https://sciety.org/articles/activity/10.1101/2025.08.23.25334280)

**Gaming the grader**
- Optimizing against a rubric judge can grow its bias rather than quality. Researchers built a controlled environment that reproduces this. [S] — [CHERRL, 2026](https://arxiv.org/abs/2606.04923)
- Rubric edits that pass benchmark checks can still shift a judge: agreement with human references fell from 0.85 to 0.63 after one edit. [S] — [Rubrics as an Attack Surface, 2026](https://arxiv.org/html/2602.13576)
- In a simulation, one LLM-guided revision raised review scores by 0.30 to 0.36 points, while human checks found improvement on 46.6% of the addressable issues (81 of 174). [S] — [LLM-REVal](https://arxiv.org/html/2510.12367v1)

**Novelty and homogenization**
- Human experts penalize novelty too: 142 researchers, 2,130 evaluations of 150 proposals; one standard deviation more novelty lowered expected rank by 4.5 percentile points. *Older.* [S] — [Boudreau et al., working paper](https://dash.harvard.edu/bitstream/1/10001229/1/13-053.pdf), [Management Science 2016](https://pubsonline.informs.org/doi/pdf/10.1287/mnsc.2015.2285)
- LLM judges are unreliable on novelty, not uniformly hostile. They rated LLM-generated research questions as more novel, while domain experts preferred the human-written ones. [S] — [On the Limits of LLM-as-Judge for Scientific Novelty](https://arxiv.org/pdf/2606.12071)
- A benchmark of 1,381 expert-written ideas found strong middle-of-the-scale bias: the most and least novel ideas were rarely identified. [S] — [RINoBench](https://arxiv.org/html/2603.10303v1)
- LLM-written reviews focus on technical validity and consistently overlook novelty. [S] — [Mind the Blind Spots](https://arxiv.org/html/2502.17086v3)
- Essays written with InstructGPT were more alike than those written alone or with base GPT-3 (*older, 2023*). [S] — [Padmakumar & He](https://arxiv.org/html/2309.05196v3)
- A 2026 education preprint found specific prompts turned homogenization into diversification, so the effect depends on use. [S] — [arXiv 2603.21228](https://arxiv.org/html/2603.21228v1)

### Inferences
- Set an operating target before launch, for example: at most 3 to 5 findings per spec, each with a quote and a suggested fix, and at least 70 to 80% marked "real and worth it" by founders. Retire any question below that. The number is a judgment anchored to Google's 10% rule and the better code-review tools, not a proven threshold for specs.
- Do not show authors a score to maximize. Show findings. Keep some checks and seeded tests private, and watch for scores rising while founder-rated quality does not.
- Show AI findings after founders record their own view.
- Tag specs as "exploratory bet" or "committed build". For bets, replace evidence-of-demand questions with "what is the cheapest test, and what would change our mind?" so missing proof is not treated as a defect.
- If the same model family drafts and grades specs, expect style-driven inflation. Use a different family to grade and calibrate on human-written specs.

### Gaps
- No direct evidence found on people gaming AI review of product specs, or on spec review making a company's ideas more alike. Both are extrapolations from papers, essays and model training.
- No controlled study found that fixes the precision level at which teams stop reading AI review. Evidence is observational or from company practice.
