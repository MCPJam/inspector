import Conformance.Verdict
import Conformance.Table

/-!
# What events-12 and events-13 share: `lastError` after a failed delivery

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 597. The object it is in,
`deliveryStatus`, is optional, so a server without one breaks neither rule.

**The check.** The endpoint answers every event with a `500` whose body, header
and status line each hold a marker text. Then the check subscribes again, which
is a refresh, until `deliveryStatus.lastError` has a value.
`sdk/src/events-conformance/rules/delivery-status.ts` is the code.
-/

namespace Conformance.EventsDeliveryStatus

/-- What a refresh said. `α` is what a rule reads off the value of `lastError`. -/
inductive Status (α : Type) where
  /-- There is no `deliveryStatus`. -/
  | noStatus
  /-- There is one, and its `lastError` is `null` or missing. -/
  | noError
  | error (lastError : α)
  deriving DecidableEq, Repr

variable {α : Type}

/-- Only a value can keep or break a rule about the value. -/
def gradeStatus (gradeError : α → Verdict) : Status α → Verdict
  | .noStatus | .noError => .notApplicable
  | .error e => gradeError e

theorem failed_iff (gradeError : α → Verdict) (s : Status α) :
    gradeStatus gradeError s = .failed ↔ ∃ e, s = .error e ∧ gradeError e = .failed := by
  cases s <;> simp [gradeStatus]

/-- `field` renders the value as one more JSON field. -/
def Status.json (field : α → String × String) (indent : Nat) : Status α → String
  | .noStatus => jsonObject indent [("kind", jsonString "no-status")]
  | .noError => jsonObject indent [("kind", jsonString "no-error")]
  | .error e => jsonObject indent [("kind", jsonString "error"), field e]

end Conformance.EventsDeliveryStatus
