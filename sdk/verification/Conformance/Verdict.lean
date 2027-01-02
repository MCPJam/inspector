/-!
# Verdicts and revisions shared by every rule model

Spelled as the SDK reports them: `verdict()` in
`sdk/tests/mcp-conformance/missing-meta-fake-server.ts` reads a skipped check
as its skip reason.
-/

namespace Conformance

/-- A check's verdict on one run. -/
inductive Verdict where
  | passed
  | failed
  /-- The run showed nothing about the server's behavior under the rule.
  Ruling R0 (Marcelo, 18 Dec), a standing reading for every rule: an answer
  from a login wall, gateway or proxy in front of the server lands here. -/
  | couldNotRun
  /-- The rule does not apply to the revision under test. -/
  | notApplicable
  deriving DecidableEq, Repr

def Verdict.wire : Verdict → String
  | .passed => "passed"
  | .failed => "failed"
  | .couldNotRun => "could-not-run"
  | .notApplicable => "not-applicable"

/-- One verdict for a rule read in several places, such as each delivery mode:
a failure anywhere fails, and a place that showed nothing never hides one that
did. -/
def Verdict.combine (vs : List Verdict) : Verdict :=
  if .failed ∈ vs then .failed
  else if .passed ∈ vs then .passed
  else if .notApplicable ∈ vs then .notApplicable
  else .couldNotRun

theorem Verdict.combine_failed_iff (vs : List Verdict) :
    combine vs = .failed ↔ .failed ∈ vs := by
  unfold combine
  by_cases f : Verdict.failed ∈ vs <;> by_cases p : Verdict.passed ∈ vs <;>
    by_cases n : Verdict.notApplicable ∈ vs <;> simp [f, p, n]

theorem Verdict.combine_passed_iff (vs : List Verdict) :
    combine vs = .passed ↔ .failed ∉ vs ∧ .passed ∈ vs := by
  unfold combine
  by_cases f : Verdict.failed ∈ vs <;> by_cases p : Verdict.passed ∈ vs <;>
    by_cases n : Verdict.notApplicable ∈ vs <;> simp [f, p, n]

/-- The MCP revisions a user can pick in MCPJam. -/
inductive Revision where
  | v2025_03_26
  | v2025_06_18
  | v2025_11_25
  | v2026_07_28
  deriving DecidableEq, Repr

def Revision.wire : Revision → String
  | .v2025_03_26 => "2025-03-26"
  | .v2025_06_18 => "2025-06-18"
  | .v2025_11_25 => "2025-11-25"
  | .v2026_07_28 => "2026-07-28"

end Conformance
