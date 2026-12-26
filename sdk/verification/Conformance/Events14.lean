import Conformance.Verdict
import Conformance.Table

/-!
# events-14 · each retry has a new timestamp and signature

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 630:

> Each retry attempt MUST regenerate the timestamp and signature, so that
> retries are not rejected by the receiver's freshness window.

What the timestamp is, line 626:
> `webhook-timestamp` is the Unix timestamp of the request in seconds.

**The check.** The endpoint answers every attempt to deliver one event with
`503` and notes the timestamp of each, and whether its signature is right for
that attempt's own id, timestamp and body.

**What is proved here.** A timestamp counts seconds, so a retry with the old one
fails only when it came two seconds or more after the first attempt
(`quick_retry_is_not_a_failure`). A wrong signature fails only on a server that
signed the first attempt correctly (`needs_a_signed_first_attempt`). A pass needs
a retry with a new timestamp and the right signature (`passed_needs`).
-/

namespace Conformance.Events14

structure Attempt where
  /-- `webhook-timestamp` as sent. -/
  timestamp : Option String
  /-- The signature is right for this attempt's id, timestamp and body. -/
  signed : Bool
  /-- How long after the first attempt it arrived. -/
  afterMs : Nat
  deriving DecidableEq, Repr

/-- After this long, a request sent now has a new second in its timestamp. -/
def newSecondMs : Nat := 2000

/-- The old timestamp, at a time when it cannot be the current one. -/
def stale (first retry : Attempt) : Bool :=
  retry.timestamp.isSome && decide (retry.timestamp = first.timestamp)
    && decide (newSecondMs ≤ retry.afterMs)

/-- A new timestamp and a signature that fits it. -/
def regenerated (first retry : Attempt) : Bool :=
  retry.signed && decide (retry.timestamp ≠ first.timestamp)

/-- The attempts in the order they came. -/
def grade : List Attempt → Verdict
  | [] | [_] => .notApplicable
  | first :: retries =>
    if retries.any (stale first) then .failed
    else if first.signed && retries.any (!·.signed) then .failed
    else if retries.any (regenerated first) then .passed
    else .couldNotRun

theorem no_retry_is_not_judged (first : Attempt) : grade [first] = .notApplicable := rfl

theorem passed_needs (first : Attempt) (retries : List Attempt)
    (h : grade (first :: retries) = .passed) :
    ∃ retry ∈ retries, retry.signed = true ∧ retry.timestamp ≠ first.timestamp := by
  cases retries with
  | nil => simp [grade] at h
  | cons retry rest =>
    have new : (retry :: rest).any (regenerated first) = true := by
      revert h
      unfold grade
      cases (retry :: rest).any (stale first) <;>
        cases (first.signed && (retry :: rest).any (!·.signed)) <;>
        cases (retry :: rest).any (regenerated first) <;> simp
    simpa [regenerated] using List.any_eq_true.mp new

theorem quick_retry_is_not_a_failure (timestamp : Option String) (ms : Nat)
    (quick : ms < newSecondMs) :
    grade [⟨timestamp, true, 0⟩, ⟨timestamp, true, ms⟩] = .couldNotRun := by
  have : ¬ newSecondMs ≤ ms := by omega
  simp [grade, stale, regenerated, this]

theorem needs_a_signed_first_attempt (first retry : Attempt)
    (unsigned : first.signed = false) (fresh : stale first retry = false) :
    grade [first, retry] ≠ .failed := by
  cases new : regenerated first retry <;> simp [grade, unsigned, fresh, new]

/-! ## Fixtures -/

structure Fixture where
  id : String
  attempts : List Attempt
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "new-timestamp-and-signature",
    attempts := [⟨some "100", true, 0⟩, ⟨some "101", true, 1005⟩], expected := .passed },
  { id := "old-timestamp-and-signature",
    attempts := [⟨some "100", true, 0⟩, ⟨some "100", true, 3010⟩], expected := .failed },
  { id := "old-timestamp-with-a-signature-that-does-not-fit-the-new-body",
    attempts := [⟨some "100", true, 0⟩, ⟨some "100", false, 40⟩], expected := .failed },
  { id := "new-timestamp-with-the-old-signature",
    attempts := [⟨some "100", true, 0⟩, ⟨some "101", false, 1005⟩], expected := .failed },
  { id := "second-retry-is-the-stale-one",
    attempts := [⟨some "100", true, 0⟩, ⟨some "101", true, 1005⟩, ⟨some "100", true, 3010⟩],
    expected := .failed },
  { id := "retry-in-the-same-second",
    attempts := [⟨some "100", true, 0⟩, ⟨some "100", true, 40⟩], expected := .couldNotRun },
  { id := "quick-retry-then-a-later-one",
    attempts := [⟨some "100", true, 0⟩, ⟨some "100", true, 40⟩, ⟨some "101", true, 1005⟩],
    expected := .passed },
  { id := "first-attempt-was-not-signed-right-either",
    attempts := [⟨some "100", false, 0⟩, ⟨some "101", false, 1005⟩],
    expected := .couldNotRun },
  { id := "no-timestamp-at-all",
    attempts := [⟨none, false, 0⟩, ⟨none, false, 3010⟩], expected := .couldNotRun },
  { id := "no-retry", attempts := [⟨some "100", true, 0⟩], expected := .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule : ∀ f ∈ fixtures, f.expected = grade f.attempts := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun, .notApplicable],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-14.test.ts` replays -/

def Attempt.json (a : Attempt) : String :=
  jsonObject 10 [
    ("timestamp", jsonOption jsonString a.timestamp),
    ("signed", jsonBool a.signed),
    ("afterMs", jsonInt a.afterMs)
  ]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [("attempts", jsonArray 8 (f.attempts.map Attempt.json))]),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-14.json",
    json := tableJson "events-14" [
        eventsSpec "630" "5f456fff049d69ee6d8c46f25ed1ea4560a6b9172c94b24540d7a8911a4adcd9",
        eventsSpec "626" "2dbac6ea2e0ceec8f91c7ceb2e72a8c674da941937e612206483f9c7e83e9624"
      ] [] (fixtures.map Fixture.json) }

end Conformance.Events14
