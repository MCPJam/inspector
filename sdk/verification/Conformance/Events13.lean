import Conformance.EventsDeliveryStatus

/-!
# events-13 · `lastError` does not repeat the endpoint's answer

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 597:

> It MUST NOT include raw response bodies, headers or status lines from the
> endpoint, so that it cannot serve as a response oracle for attacker-chosen
> URLs.

**What is proved here.** The grade passes exactly when the observed list of
leaked parts is empty (`passed_iff`). Detecting markers and raw HTTP status
lines is the observer's job. The error vocabulary belongs to events-12.
-/

namespace Conformance.Events13

open EventsDeliveryStatus

/-- The parts of the endpoint's answer, each with a marker of its own. -/
inductive Part where
  | body
  | header
  | statusLine
  deriving DecidableEq, Repr

def Part.wire : Part → String
  | .body => "body"
  | .header => "header"
  | .statusLine => "status line"

/-- `holds`: the parts whose marker is in `lastError`. -/
def gradeHolds (holds : List Part) : Verdict :=
  if holds = [] then .passed else .failed

def grade : Status (List Part) → Verdict := gradeStatus gradeHolds

theorem passed_iff (s : Status (List Part)) : grade s = .passed ↔ s = .error [] := by
  cases s <;> simp [grade, gradeStatus, gradeHolds]

theorem one_marker_is_enough (part : Part) (more : List Part) :
    grade (.error (part :: more)) = .failed := by
  simp [grade, gradeStatus, gradeHolds]

/-! ## Fixtures -/

structure Fixture where
  id : String
  status : Status (List Part)
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "holds-nothing", status := .error [], expected := .passed },
  { id := "holds-the-body", status := .error [.body], expected := .failed },
  { id := "holds-a-header", status := .error [.header], expected := .failed },
  { id := "holds-the-status-line", status := .error [.statusLine], expected := .failed },
  { id := "holds-everything", status := .error [.body, .header, .statusLine],
    expected := .failed },
  { id := "no-delivery-status", status := .noStatus, expected := .notApplicable },
  { id := "no-last-error", status := .noError, expected := .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = grade f.status := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-13.test.ts` replays -/

def Fixture.json (f : Fixture) : String :=
  let holds (parts : List Part) :=
    ("holds", jsonArray 8 (parts.map fun part => jsonString part.wire))
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", f.status.json holds 6),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-13.json",
    json := tableJson "events-13" [
        eventsSpec "597" "b7d64ea82688c323c4e2948fc67dc8c4ab6113de085c17b6c973870f798b9569"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events13
