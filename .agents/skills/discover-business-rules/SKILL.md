---
name: discover-business-rules
description: Find, question and confirm the business rules behind one MCPJam behavior. Use when planning or changing behavior that involves money, access, limits or state, when fixing a bug whose correct outcome is unclear, and before replacing example tests with @mcpjam/testing properties.
---

# Discover business rules

A business rule says what a person can rely on, for every input: "one
organization running out of credits never locks another". Work on one decision
or state change at a time, and check for confirmed rules and existing
properties first.

Discovery is read-only. Disagreement about how the product should behave is a
finding for a product reviewer, never permission to change it.

## Match the effort to the change

| Situation | Do this | Who confirms |
| --- | --- | --- |
| Small fix, rule already clear | List the rule in the PR | The reviewer |
| New or changed feature | Full process; put the rules in the spec | Part of spec approval |
| Changing a confirmed rule | Show old and new side by side | A product reviewer, before merge |
| Replacing old example tests | Full process, one batch per area | A product reviewer |

This adds no approval step.

### Product reviewers

This is a product check: what should people be able to rely on? Code review still
checks how it is built. No area has a sole owner. One reviewer decides each
question, and they take turns.

| Area | Reviewers, in order |
| --- | --- |
| Billing, credits and plans | `prathmeshpatel`, `sophiemarinavo`, `chelojimenez` |
| Sign-in, organizations and roles | `prathmeshpatel`, `sophiemarinavo`, `vigneshgopalandd-maker` |
| Server connections and their sign-in | `chelojimenez`, `vigneshgopalandd-maker`, `prathmeshpatel` |
| Chat and playground | `chelojimenez`, `vigneshgopalandd-maker`, `prathmeshpatel` |
| Evals | `prathmeshpatel`, `chelojimenez`, `vigneshgopalandd-maker` |
| Swarms and user testing | `prathmeshpatel`, `chelojimenez`, `vigneshgopalandd-maker` |
| SDK and MCP protocol checks | `chelojimenez`, `prathmeshpatel`, `vigneshgopalandd-maker` |
| Public API and command line | `chelojimenez`, `prathmeshpatel`, `vigneshgopalandd-maker` |
| Registry, plugins and publishing | `vigneshgopalandd-maker`, `chelojimenez`, `prathmeshpatel` |
| Sessions, traces and sharing | `chelojimenez`, `vigneshgopalandd-maker`, `prathmeshpatel`, `sophiemarinavo` |
| Slack, Discord and GitHub apps | `chelojimenez`, `vigneshgopalandd-maker`, `prathmeshpatel`, `sophiemarinavo` |
| Home, onboarding and emails | `sophiemarinavo`, `prathmeshpatel`, `vigneshgopalandd-maker` |

To find whose turn it is, divide the Kestral task number by the number of
reviewers and take the remainder: 0 is the first person, 1 the second, and so on.
For PP-447 with three reviewers the remainder is 0, so ask the first.

Move to the next person if the one chosen made the change or is away. Name who
was asked on the task. Any reviewer in the group may answer instead.

For an area not listed, ask a contact in `.github/CODEOWNERS` who should review
its rules, then add the group here. Keep this list current by PR.

## 1. Collect evidence separately

For the full process, start three read-only agents with fresh context. Give each
the revision, behavior and scope, but not your own answers.

| Agent | Assignment |
| --- | --- |
| Product | Read the task, spec, docs and contracts. What is promised, and what is excepted? Avoid code and tests. |
| Implementation | Trace callers and branches. What happens, who enforces it, and which inputs are reachable? Avoid tests and docs. |
| History | Read tests, git history, fixes and incidents. Why was each part added, and which failures must not return? |

Ask for claims as **Given …, when …, the person must see …, unless …**, each
with a source, the harm if it breaks, and two nearby inputs with different
outcomes. Without agents, do the three passes yourself and say so.

## 2. Ask why it exists

Do this before writing any options. For each mechanism behind a rule, answer:

1. **What problem was it added for?** Cite the PR, task or incident.
2. **Who really enforces the outcome?** If the server does, a browser check is
   only a courtesy, and that changes what a mistake costs.
3. **Is that problem still there, and how big is it?** Give the size: seconds,
   people, credits.
4. **What breaks if we delete it?** If little does, make deleting it an option.

If you can't find the reason, say so. Don't invent one.

> A browser note locked the screen after a refused run, and sometimes got stuck.
> The first options were all ways to clear it. Asking why it existed showed that
> the server already refused unpaid runs, and that the note mainly covered a
> 2 to 5 second delay. The best option was to delete it.

## 3. Challenge the rules

Give the candidates to a fresh read-only agent. Ask for the smallest reachable
counterexample, a wrong implementation that would still pass, and the opposite
rule that catches it: "never charged twice" also needs "always charged once".
Cover event orders as well as values: late replies, retries, switching
organization, and a change made in another tab.

Run the real code for the example you plan to show. Reading it is not enough.
Drop a rule that a counterexample disproves, that only describes internals, or
that an existing property covers.

## 4. Decide what needs a person

**Wait for the product reviewer** when a wrong guess could cost money, expose access, lose
work or be hard to undo, and the code, docs and past decisions don't settle it
or disagree. Also wait before changing a confirmed rule. Only work that depends
on the answer stops.

**Otherwise continue** with your best answer, and mark the rule *assumed*.

Silence is never a yes.

## 5. Show the rules for review

Show the three to five most important rules in full, even those you can answer
yourself. Label each **Needs you** (work is waiting) or **Check me** (you have an
answer and are continuing). Put **Needs you** first. Number the rest in a short
list with your proposed answers.

Explain before you ask. Each full rule has:

- what happens today, with one example you ran
- why the mechanism exists, from step 2
- two to four options, each with **what you get** and **what it costs**
- your pick and the reason, or the missing fact that would decide it
- room for "not sure" and for the person's own rule

Include keeping today's behavior and, where step 2 supports it, deleting the
mechanism. Use plain words: explain a term such as "lock" before using it. If
the person is still unsure, draw it. Use a video only when words and a picture
have failed.

Ask once, in batches of up to four, on the task and in chat. If an answer adds a
condition, check it against the code before recording it. If you got an earlier
claim wrong, say so with the correction.

## 6. Record the answer

Keep each rule beside the behavior it covers: the rule, its opposite, its
exceptions, why, the cost accepted, the options rejected, who decided and when.
Mark it **confirmed**, **assumed** or **undecided**. Stop here for discovery.

Report a security finding privately, following `SECURITY.md`. Keep its details
out of public code, comments, commits and PRs.

## 7. Write and prove the rules

Read "Property tests first" in `mcpjam-inspector/AGENTS.md` and the examples in
`testing/src/__tests__/`. Follow the repository's task and worktree instructions.

1. Work out the expected result independently of the code under test. Calling
   the same helper twice repeats its bug on both sides.
2. Use `await checkProperty(rule, options)` from `@mcpjam/testing/property`.
   Use `{ everyCase: true, maxCases }` for small sets and `{ runs, seed }` for
   large ones. Assert `report.saw` counts so the boundary cases really ran.
3. Run it on unchanged code. If a confirmed rule fails, you found a bug: keep the
   test, mark it `test.fails` with a link to the task, and fix it in a separate PR.
4. In an isolated copy, break the code in one plausible way at a time. Run the
   old examples and the new rule separately against each break. A build error or
   an unrelated exception proves nothing. Undo only your own change.
5. If only the example catches a break, keep the example or strengthen the rule.
   Delete an example only in the PR that adds the rule, after the rule catches
   everything the example did. Keep exact contracts, wiring, past bugs and
   exceptions.

In the PR, list each rule with its status, what you broke and what caught it.
Pair every deleted example with its replacement. Name the breaks nothing caught
and the rules still undecided.
