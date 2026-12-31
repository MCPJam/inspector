import Conformance.Verdict
import Conformance.Table

/-!
# The request with no `cursor`, which events-3 and events-4 send

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 680:

> `cursor` is optional and nullable everywhere it appears: in requests,
> responses and delivered payloads. An absent `cursor` field MUST be treated
> identically to an explicit `cursor: null`. A sender MAY omit the field in
> place of writing `null`, and a receiver MUST NOT fail because it is missing.

MCPJam's normal client always writes `cursor: null`, so the checks send a raw
request. It breaks that one habit on purpose and nothing else: put the `null`
back and it is the normal client's request (`probe_lacks_only_cursor`).

`sdk/tests/events-conformance/cursor-probe.integration.test.ts` holds the
requests the checks put on the wire against the `probes` of both tables.
-/

namespace Conformance.EventsCursorProbe

inductive Mode where
  | poll
  | push
  | webhook
  deriving DecidableEq, Repr

def Mode.wire : Mode → String
  | .poll => "poll"
  | .push => "push"
  | .webhook => "webhook"

def Mode.method : Mode → String
  | .poll => "events/poll"
  | .push => "events/stream"
  | .webhook => "events/subscribe"

inductive CursorField where
  | absent
  | null
  deriving DecidableEq, Repr

def CursorField.wire : CursorField → String
  | .absent => "absent"
  | .null => "null"

structure Request where
  method : String
  /-- The params besides `cursor`, in alphabetical order. -/
  params : List String
  cursor : CursorField
  deriving DecidableEq, Repr

/-- What the normal client sends to start from now. -/
def normal (mode : Mode) : Request :=
  { method := mode.method,
    params := match mode with
      | .webhook => ["arguments", "delivery", "name"]
      | _ => ["arguments", "name"],
    cursor := .null }

/-- The same request with `cursor` left out. -/
def probe (mode : Mode) : Request := { normal mode with cursor := .absent }

theorem probe_has_no_cursor (mode : Mode) : (probe mode).cursor = .absent := rfl

theorem probe_lacks_only_cursor (mode : Mode) :
    { probe mode with cursor := .null } = normal mode := by
  cases mode <;> rfl

/-- What came back when the check sent both requests in one mode. -/
structure Leg (Answer : Type) where
  mode : Mode
  /-- The normal request, `cursor: null`. -/
  control : Answer
  /-- The request with no `cursor`. -/
  probe : Answer
  deriving DecidableEq, Repr

/-! ## Export -/

def sources : List SpecSource := [
  eventsSpec "680" "0ec08c94a3ed140386c50a0d93e52be956ee7bfddcaec1b1f831accdfa03f5e9"
]

def Request.json (r : Request) : String :=
  jsonObject 6 [
    ("method", jsonString r.method),
    ("params", jsonArray 8 (r.params.map jsonString)),
    ("cursor", jsonString r.cursor.wire)
  ]

/-- The `probes` field of both tables: the two requests of each mode. -/
def probesField : String × String :=
  ("probes", jsonArray 2 ([Mode.poll, .push, .webhook].map fun mode =>
    jsonObject 4 [
      ("mode", jsonString mode.wire),
      ("control", (normal mode).json),
      ("probe", (probe mode).json)
    ]))

def Leg.json {Answer : Type} (wire : Answer → String) (leg : Leg Answer) : String :=
  jsonObject 8 [
    ("mode", jsonString leg.mode.wire),
    ("control", jsonString (wire leg.control)),
    ("probe", jsonString (wire leg.probe))
  ]

/-- One fixture row: its id, the legs the check read, and the verdict. -/
def legsRow {Answer : Type} (wire : Answer → String) (id : String)
    (legs : List (Leg Answer)) (expected : Verdict) : String :=
  jsonObject 4 [
    ("id", jsonString id),
    ("observation", jsonObject 6 [("legs", jsonArray 6 (legs.map (Leg.json wire)))]),
    ("expected", jsonString expected.wire)
  ]

end Conformance.EventsCursorProbe
