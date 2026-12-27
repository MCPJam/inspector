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
