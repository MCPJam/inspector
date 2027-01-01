import Conformance.Verdict
import Conformance.Table

/-!
# What events-11 and events-15 share: a delivery the endpoint refuses for good

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 524 for `410` and line 646 for
`413`: both are "a non-retryable failure".

**The check.** An endpoint answers its first event with that status. A second
subscription answers its own first event with `503`, which the server does
retry, and that shows how soon this server sends an event again. The check
waits twice as long for the refused one. `sdk/src/events-conformance/rules/failed-delivery.ts`
is the code.
-/

namespace Conformance.EventsFailedDelivery

structure Refused where
  /-- The refused event reached the endpoint again. -/
  resent : Bool
  /-- The server sent the event that got a `503` again, in time to tell. -/
  retriesOthers : Bool
  deriving DecidableEq, Repr

/-- Not sending again shows something only for a server that retries. -/
def gradeRefused (r : Refused) : Verdict :=
  if r.resent then .failed
  else if r.retriesOthers then .passed
  else .notApplicable

theorem refused_failed_iff (r : Refused) :
    gradeRefused r = .failed ↔ r.resent = true := by
  rcases r with ⟨resent, retriesOthers⟩
  cases resent <;> cases retriesOthers <;> simp [gradeRefused]

theorem refused_passed_iff (r : Refused) :
    gradeRefused r = .passed ↔ r.resent = false ∧ r.retriesOthers = true := by
  rcases r with ⟨resent, retriesOthers⟩
  cases resent <;> cases retriesOthers <;> simp [gradeRefused]

def Refused.fields (r : Refused) : List (String × String) := [
  ("resent", jsonBool r.resent),
  ("retriesOthers", jsonBool r.retriesOthers)
]

end Conformance.EventsFailedDelivery
