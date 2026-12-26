---
name: discover-business-rules
description: Use independent agents to discover and challenge business rules for one MCPJam behavior before converting example tests to @mcpjam/testing properties or deciding which tests can be removed.
---

# Discover business rules

Work on one user-visible decision or state transition at a time. Start from the
requested module, PR or changed tests. Name the consumer, policy version and
inputs that can change the outcome. Check existing properties first so the next
PR focuses on missing guarantees and changed assumptions.

**Discovery is read-only by default.** If the user also requested a test
migration, follow the repository's task, spec and worktree instructions before
editing. Only the coordinator writes tests. A disagreement about product behavior
is a finding to report, never permission to change the product.

## Collect independent evidence

Spawn three read-only agents in parallel with fresh context where supported.
Give each the same repo root, revision or working diff, behavior and scope,
plus its own assignment below. Withhold your proposed answers and the other
agents' findings. Tell them to return evidence directly without delegating.

| Agent | Assignment |
| --- | --- |
| Product | Read the agreed task, spec, user-facing docs and contracts. What can a caller rely on? Cite promises and explicit exceptions. Leave gaps open. Avoid implementation and tests. |
| Implementation | Trace callers, types and runtime branches. Describe observable outcomes, defaults and boundaries. Identify which inputs are actually reachable. Avoid tests and product docs. |
| History | Group existing tests by the failure they prevent. Use path-scoped git history, fixes and linked incidents to recover the reason. Flag regressions and exact outputs worth retaining. |

Request short claims in the form **Given …, when …, the user must see …,
unless …**. For each, ask for a source location, consequence of breaking it,
and two nearby inputs that should produce different outcomes. For invariants,
give a transformation that should preserve the outcome and one that can change it.

With limited slots, run the assignments in waves. If delegation is unavailable,
separate the evidence passes yourself and disclose the limitation. Mark missing
sources explicitly.

## Challenge the rules

Group claims by decision. Keep different modes, versions and surfaces separate.
Check the original evidence. A test or fixture generated from the same code
counts as one source with that code.

Give the candidates to a fresh read-only **review agent**. Ask it to disprove
each claim with the smallest reachable counterexample, find an incorrect
implementation that would still pass, and suggest a companion check that catches
it. Have it identify examples whose removal would lose a distinct guarantee.
Where a local read-only check is practical, reproduce the disputed outcome.
Use the product evidence to decide what should happen.

For example, “all graded iterations passed, so the run passes” fails for one
SDK v2 case with one pass and one timeout under default evidence requirements.
The case scored 1/1 but only 1/2 attempts completed. Four passes and one timeout
meet the 80% completion floor exactly. Test the case score and the run verdict
separately.

Prioritize by user harm, past failures and how many inputs or event orders can
trigger them. Prefer a rule that would survive a rewrite. Flag billing, access,
data isolation and data loss rules for explicit owner review. Classify each claim.

- **Supported** — An agreed requirement, public contract or documented bug fix
  establishes intent. State the preconditions and the expected outcome.
- **Needs a decision** — Evidence conflicts, only current behavior supports a
  policy, or a high-impact exception is unclear. Show the smallest input and
  competing outcomes. Get human confirmation before encoding that choice.
  Continue with independent rules.
- **Drop or narrow** — A counterexample disproves the claim, it prescribes an
  internal detail, or an existing property already covers it. Give the reason.

Return a short, ranked list with evidence links, risk, boundary cases and the
proposed way to break each supported rule. Lead with unresolved decisions.
Identify examples to keep and possible replacements. Distinguish observed
failures from proposed experiments. Stop here for discovery requests.

## When migrating tests

Read “Property tests first” in `mcpjam-inspector/AGENTS.md` and the examples in
`testing/src/__tests__/`. Keep each rule and its rationale beside the behavior.

1. Define the expected result independently, using a small model, a contract
   example or a change to the input with a predictable effect. Calling the
   production helper twice can preserve the same bug on both sides.
2. Use `await checkProperty(rule, options)` from `@mcpjam/testing/property`.
   Enumerate small domains with `{ everyCase: true, maxCases }`. For large ones
   use `{ runs, seed }`. Drive choices through `draw`, put simple cases first and
   assert `report.saw` counts for the boundaries marked with `draw.saw()`.
   Check both what must happen and what must remain unchanged.
3. Run against unchanged code first. If it fails, replay the shortened case,
   check the assumption and report any real discrepancy. Keep the examples.
4. In an isolated local copy, introduce one plausible mistake at a time. Run
   the new property alone. Verify it fails for the intended reason and replay
   the printed case. A build error or unrelated exception proves nothing.
   Restore only your mutation and verify the test passes again.
5. Map each proposed deletion to every guarantee it protects and the layer
   that enforces it. A resolver property cannot prove that the caller chose
   the correct stored field. Keep cross-repo fixtures, regression cases,
   exact contracts, wiring and exceptions. Keep the original if unsure.
   Delete an example only in the PR adding or strengthening the property,
   after the property catches each failure the example guards against.

Run the repository checks for the changed files. In the PR's **Deleted** section,
pair each removed example or group with its replacement, what you broke and the
observed failure. Include the test command and a short replay where useful.
Report surviving mutations, untested cases and unresolved decisions separately.
