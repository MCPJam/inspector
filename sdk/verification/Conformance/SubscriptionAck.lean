import Conformance.Verdict
import Conformance.Table

/-!
# `modern-subscription-ack-precedes-notifications`: an ordering rule

**Source.** Core spec at `8c5d07c80`,
`docs/specification/2026-07-28/basic/patterns/subscriptions.mdx`, lines 54–58:

> The server **MUST** send `notifications/subscriptions/acknowledged` as the
> first message carrying the subscription's ID … and **MUST NOT** send any
> notification on the subscription before it.

**Ruling SUB-A1 (Marcelo, 18 Dec): strict.** "The first message carrying
the subscription's ID" means any such message: a tagged log or progress
message before the acknowledgement fails, as a change notification does
(`Reading.strict`). Before the ruling the check counted only the four change
notifications (`Reading.changesOnly`). Under both readings a change
notification before the acknowledgement fails (`change_before_ack_fails`).

**A tagged message with no acknowledgement fails.** Under the strict reading
the acknowledgement can no longer be the first message once another message
carrying the subscription's ID has arrived, however late the server sends it
(`strict_message_before_ack_fails`). Only a stream with no such message and no
acknowledgement shows nothing (could not run). The first version of this model
reported could not run for a stream that carried only a tagged log; the
fixture `log-without-ack` pins the fix.

**Reading the check makes that this file keeps:** the acknowledgement is
matched by method; its tag is another check's rule.
-/

namespace Conformance.SubscriptionAck

/-- A message on the listen stream, by what the rule cares about. -/
inductive Msg where
  | ack
  /-- One of the four change notifications. -/
  | change
  /-- Anything else carrying the subscription's ID: a log, a progress update. -/
  | other
  deriving DecidableEq, Repr

inductive Observation where
  /-- The server advertises nothing a subscription could ask for. -/
  | nothingSubscribable
  /-- The listen request failed or its stream broke. -/
  | streamFailed
  /-- The messages that arrived within the observation window, in order. -/
  | messages (ms : List Msg)
  deriving DecidableEq, Repr

inductive Reading where
  | changesOnly
  | strict
  deriving DecidableEq, Repr

/-- The reading the SDK grades by: Marcelo's ruling on SUB-A1, 18 Dec. -/
def current : Reading := .strict

def Reading.wire : Reading → String
  | .changesOnly => "changes-only"
  | .strict => "strict"

/-- Which messages may not come before the acknowledgement. -/
def Reading.forbidsEarly : Reading → Msg → Bool
  | .changesOnly, m => m == .change
  | .strict, m => m != .ack

/-- The messages before the first acknowledgement (all of them if none). -/
def beforeAck : List Msg → List Msg
  | [] => []
  | .ack :: _ => []
  | m :: rest => m :: beforeAck rest

def grade (r : Reading) : Observation → Verdict
  | .nothingSubscribable => .notApplicable
  | .streamFailed => .couldNotRun
  | .messages ms =>
    if (beforeAck ms).any r.forbidsEarly then .failed
    else if ms.contains .ack then .passed
    else .couldNotRun

theorem change_in_beforeAck_forbidden (r : Reading) (ms : List Msg)
    (h : (beforeAck ms).contains .change = true) : (beforeAck ms).any r.forbidsEarly = true := by
  cases r <;> simp_all [Reading.forbidsEarly, List.any_eq_true] <;>
    exact ⟨.change, by simpa using h, by decide⟩

/-- Under either reading, a change notification before the acknowledgement fails,
whether or not an acknowledgement ever arrives. -/
theorem change_before_ack_fails (r : Reading) (ms : List Msg)
    (hEarly : (beforeAck ms).contains .change = true) :
    grade r (.messages ms) = .failed := by
  have hForbidden := change_in_beforeAck_forbidden r ms hEarly
  simp [grade, hForbidden]

/-- Under the strict reading, any message that comes first and is not the
acknowledgement fails, whether or not an acknowledgement ever arrives. -/
theorem strict_message_before_ack_fails (m : Msg) (hm : m ≠ .ack) (rest : List Msg) :
    grade .strict (.messages (m :: rest)) = .failed := by
  cases m <;> simp_all [grade, beforeAck, Reading.forbidsEarly]

/-- Under either reading, an acknowledgement first and then anything passes. -/
theorem ack_first_passes (r : Reading) (rest : List Msg) :
    grade r (.messages (.ack :: rest)) = .passed := by
  simp [grade, beforeAck]

/-! ## Fixtures: `sdk/tests/support/subscription-fixture.ts` -/

/-- The fixture handler each run uses. -/
inductive Mode where
  /-- `createSubscriptionFixtureHandler()`: acknowledges, then changes. -/
  | default
  /-- `createSubscriptionFixtureHandler` with every subscribable capability off. -/
  | nothingSubscribable
  | notificationBeforeAck
  | noAck
  | silent
  /-- A tagged log and no acknowledgement. -/
  | logNoAck
  | logOnStream
  | logBeforeAck
  | errorStatusStream
  deriving DecidableEq, Repr

def Mode.wire : Mode → String
  | .default => "default"
  | .nothingSubscribable => "nothing-subscribable"
  | .notificationBeforeAck => "notification-before-ack"
  | .noAck => "no-ack"
  | .silent => "silent"
  | .logNoAck => "log-no-ack"
  | .logOnStream => "log-on-stream"
  | .logBeforeAck => "log-before-ack"
  | .errorStatusStream => "error-status-stream"

/-- What each handler puts on the stream, in the rule's terms. -/
def Mode.observe : Mode → Observation
  | .default => .messages [.ack, .change]
  | .nothingSubscribable => .nothingSubscribable
  | .notificationBeforeAck => .messages [.change, .ack]
  | .noAck => .messages [.change]
  | .silent => .messages []
  | .logNoAck => .messages [.other]
  | .logOnStream => .messages [.ack, .change, .other]
  | .logBeforeAck => .messages [.other, .ack, .change]
  | .errorStatusStream => .streamFailed

structure Fixture where
  id : String
  revision : Revision := .v2026_07_28
  mode : Mode
  /-- The verdict under the current reading, written down by hand. -/
  expected : Verdict
  /-- Written down by hand: the two readings SUB-A1 chose between grade it differently. -/
  contested : Bool := false
  deriving Repr

def applies : Revision → Bool
  | .v2026_07_28 => true
  | _ => false

def Fixture.verdictUnder (f : Fixture) (r : Reading) : Verdict :=
  if applies f.revision then grade r f.mode.observe else .notApplicable

def fixtures : List Fixture := [
  { id := "ack-then-changes", mode := .default, expected := .passed },
  { id := "nothing-subscribable", mode := .nothingSubscribable, expected := .notApplicable },
  { id := "notification-before-ack", mode := .notificationBeforeAck, expected := .failed },
  { id := "no-ack", mode := .noAck, expected := .failed },
  { id := "silent-stream", mode := .silent, expected := .couldNotRun },
  { id := "log-without-ack", mode := .logNoAck, expected := .failed, contested := true },
  { id := "log-after-ack", mode := .logOnStream, expected := .passed },
  { id := "log-before-ack", mode := .logBeforeAck, expected := .failed, contested := true },
  { id := "stream-error-status", mode := .errorStatusStream, expected := .couldNotRun },
  { id := "revision-2025-11-25", revision := .v2025_11_25, mode := .default,
    expected := .notApplicable }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = f.verdictUnder current := by
  decide

/-- The hand-written `contested` marks are exactly the fixtures a ruling changes. -/
theorem contested_iff_readings_differ :
    ∀ f ∈ fixtures,
      f.contested = (f.verdictUnder .changesOnly != f.verdictUnder .strict) := by
  decide

/-! ## Export: the table `sdk/tests/verification/subscription-ack.test.ts` replays -/

def source : SpecSource :=
  coreSpec "docs/specification/2026-07-28/basic/patterns/subscriptions.mdx" "54-58"
    "0c07c5578cc7b3d4a50b1645f968bafc44c4a751da939df125345061c8b421c4"

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("protocolVersion", jsonString f.revision.wire),
    ("mode", jsonString f.mode.wire),
    ("expected", jsonString f.expected.wire),
    ("contested", jsonBool f.contested),
    ("ifChangesOnly", jsonString (f.verdictUnder .changesOnly).wire)
  ]

def table : RuleTable :=
  { file := "subscription-ack.json",
    json := tableJson "modern-subscription-ack-precedes-notifications" [source]
      [("ruling", jsonObject 2 [
        ("id", jsonString "SUB-A1"),
        ("decidedOn", jsonString "2026-12-18"),
        ("reading", jsonString current.wire),
        ("alternative", jsonString Reading.changesOnly.wire)
      ])]
      (fixtures.map Fixture.json) }

end Conformance.SubscriptionAck
