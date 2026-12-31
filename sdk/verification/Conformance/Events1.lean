import Conformance.Verdict
import Conformance.Table

/-!
# events-1 · a purely additive change does not end a subscription

**Source.** `modelcontextprotocol/ext-events` at `537c03d`,
`specification/beta/events/events.mdx`, line 205:

> Purely additive changes MUST NOT terminate subscriptions.

What ends a subscription, line 358:
> Only `notifications/events/terminated` ends the subscription

What "additive" is, lines 171 and 173:
> - New optional fields MAY be added.
> - Enums SHOULD NOT be narrowed.

The other causes a server may end a subscription for are in the paragraph
before the rule: the event type was removed (`NotFound`, line 202) or the
principal lost access (`Forbidden`, line 205). A termination that names one of
those is not evidence about the change.

**The check.** It lists the event types, opens a stream, lists again while it
watches, and grades what the stream did once the type had changed.

**What is proved here.** A failure needs a purely additive change and a
termination that names no other cause (`failed_iff`); a pass needs the same
change and a later event (`passed_iff`); without a purely additive change the
rule says nothing (`unjudged_change_is_not_applicable`).
-/

namespace Conformance.Events1

/-! ## What changed -/

/-- One property of an event type's `inputSchema` or `payloadSchema`. -/
structure Field where
  name : String
  type : String
  required : Bool := false
  deriving DecidableEq, Repr

inductive Change where
  | none
  /-- The type gained optional fields and is otherwise as it was. -/
  | additive
  | other
  deriving DecidableEq, Repr

def Change.wire : Change → String
  | .none => "none"
  | .additive => "additive"
  | .other => "other"

/-- How a schema's fields changed. Their order carries no meaning. -/
def change (before after : List Field) : Change :=
  if !before.all (after.contains ·) then .other
  else if after.all (before.contains ·) then .none
  else if after.all (fun f => before.contains f || !f.required) then .additive
  else .other

theorem same_fields_is_no_change (fields : List Field) :
    change fields fields = .none := by
  simp [change]

theorem additive_keeps_every_field (before after : List Field)
    (h : change before after = .additive) : ∀ f ∈ before, f ∈ after := by
  intro f hf
  unfold change at h
  split at h
  · cases h
  · rename_i kept
    have kept : before.all (after.contains ·) = true := by simpa using kept
    simpa using List.all_eq_true.mp kept f hf

/-! ## The verdict -/

/-- What the stream did after the change. -/
inductive After where
  | event
  /-- `notifications/events/terminated`, with the code in its `error`. -/
  | terminated (code : Option Int)
  | nothing
  deriving DecidableEq, Repr

structure Observation where
  /-- The stream was confirmed with `notifications/events/active`. -/
  opened : Bool := true
  change : Change := .additive
  after : After
  deriving DecidableEq, Repr

def notFound : Int := -32023
def forbidden : Int := -32024

/-- The termination names a cause that is not a schema change. -/
def otherCause (code : Option Int) : Bool :=
  code = some notFound || code = some forbidden

def grade (o : Observation) : Verdict :=
  if !o.opened then .couldNotRun
  else if o.change ≠ .additive then .notApplicable
  else match o.after with
    | .event => .passed
    | .terminated code => if otherCause code then .couldNotRun else .failed
    | .nothing => .couldNotRun

theorem failed_iff (o : Observation) :
    grade o = .failed ↔
      o.opened = true ∧ o.change = .additive ∧
        ∃ code, o.after = .terminated code ∧ otherCause code = false := by
  rcases o with ⟨opened, change, after⟩
  cases opened <;> cases change <;> rcases after with _ | code | _ <;>
    simp [grade]

theorem passed_iff (o : Observation) :
    grade o = .passed ↔
      o.opened = true ∧ o.change = .additive ∧ o.after = .event := by
  rcases o with ⟨opened, change, after⟩
  cases opened <;> cases change <;> rcases after with _ | code | _ <;>
    simp [grade] <;> split <;> simp

/-- Ending a subscription over any other change is not this rule's concern. -/
theorem unjudged_change_is_not_applicable (o : Observation) (open_ : o.opened = true)
    (h : o.change ≠ .additive) : grade o = .notApplicable := by
  simp [grade, open_, h]

/-! ## Fixtures -/

structure Fixture where
  id : String
  observation : Observation
  expected : Verdict
  deriving Repr

def fixtures : List Fixture := [
  { id := "field-added-and-next-event-arrives", observation := { after := .event },
    expected := .passed },
  { id := "field-added-then-terminated-as-unsupported",
    observation := { after := .terminated (some (-32026)) }, expected := .failed },
  { id := "field-added-then-terminated-with-no-code",
    observation := { after := .terminated none }, expected := .failed },
  { id := "field-added-then-access-revoked",
    observation := { after := .terminated (some forbidden) }, expected := .couldNotRun },
  { id := "field-added-then-type-removed",
    observation := { after := .terminated (some notFound) }, expected := .couldNotRun },
  { id := "field-added-then-silence", observation := { after := .nothing },
    expected := .couldNotRun },
  { id := "no-change", observation := { change := .none, after := .event },
    expected := .notApplicable },
  { id := "no-change-and-terminated",
    observation := { change := .none, after := .terminated (some (-32026)) },
    expected := .notApplicable },
  { id := "breaking-change-and-terminated",
    observation := { change := .other, after := .terminated (some (-32026)) },
    expected := .notApplicable },
  { id := "stream-never-opened",
    observation := { opened := false, change := .none, after := .nothing },
    expected := .couldNotRun }
]

/-- Change any `expected` above and this proof fails. -/
theorem expectations_follow_from_rule :
    ∀ f ∈ fixtures, f.expected = grade f.observation := by
  decide

theorem every_verdict_exercised :
    ∀ v ∈ [Verdict.passed, .failed, .couldNotRun, .notApplicable],
      ∃ f ∈ fixtures, f.expected = v := by
  decide

structure SchemaFixture where
  id : String
  before : List Field
  after : List Field
  expected : Change
  deriving Repr

def note : Field := { name := "note", type := "string" }
def sequence : Field := { name := "sequence", type := "integer", required := true }

def schemaFixtures : List SchemaFixture := [
  { id := "unchanged", before := [note, sequence], after := [note, sequence],
    expected := .none },
  { id := "reordered", before := [note, sequence], after := [sequence, note],
    expected := .none },
  { id := "optional-field-added", before := [note, sequence],
    after := [note, sequence, { name := "added", type := "string" }],
    expected := .additive },
  { id := "two-optional-fields-added", before := [note],
    after := [{ name := "a", type := "string" }, note, { name := "b", type := "integer" }],
    expected := .additive },
  { id := "required-field-added", before := [note], after := [note, sequence],
    expected := .other },
  { id := "field-removed", before := [note, sequence], after := [sequence],
    expected := .other },
  { id := "field-retyped", before := [note], after := [{ note with type := "integer" }],
    expected := .other },
  { id := "field-renamed", before := [note], after := [{ note with name := "remark" }],
    expected := .other },
  { id := "field-made-required", before := [note], after := [{ note with required := true }],
    expected := .other },
  { id := "optional-field-added-and-one-removed", before := [note, sequence],
    after := [sequence, { name := "added", type := "string" }], expected := .other }
]

theorem schema_expectations_follow_from_definition :
    ∀ f ∈ schemaFixtures, f.expected = change f.before f.after := by
  decide

/-! ## Export: the table `sdk/tests/verification/events-1.test.ts` replays -/

def sources : List SpecSource := [
  eventsSpec "205" "6ce862a17281d4976db60478ca16c67c95d65cb12526a14e3f67675ac9b903d3",
  eventsSpec "358" "3ba97d3fc9ba148ace0145ae1be2d1b96dee82606f7ef9ed0fdf58f52aaa691c",
  eventsSpec "171-174" "8e011dc334eee8dc8a929bd6690c6b665405d8e92cbe9e6e23c1433ad70e87a8"
]

def After.json : After → String
  | .event => jsonObject 8 [("kind", jsonString "event")]
  | .terminated code => jsonObject 8 [("kind", jsonString "terminated"),
      ("code", jsonOption jsonInt code)]
  | .nothing => jsonObject 8 [("kind", jsonString "nothing")]

def Fixture.json (f : Fixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("observation", jsonObject 6 [
      ("opened", jsonBool f.observation.opened),
      ("change", jsonString f.observation.change.wire),
      ("after", f.observation.after.json)
    ]),
    ("expected", jsonString f.expected.wire)
  ]

def Field.json (f : Field) : String :=
  jsonObject 8 [("name", jsonString f.name), ("type", jsonString f.type),
    ("required", jsonBool f.required)]

def SchemaFixture.json (f : SchemaFixture) : String :=
  jsonObject 4 [
    ("id", jsonString f.id),
    ("before", jsonArray 6 (f.before.map Field.json)),
    ("after", jsonArray 6 (f.after.map Field.json)),
    ("expected", jsonString f.expected.wire)
  ]

def table : RuleTable :=
  { file := "events-1.json",
    json := tableJson "events-1" sources
      [("schemas", jsonArray 2 (schemaFixtures.map SchemaFixture.json))]
      (fixtures.map Fixture.json) }

end Conformance.Events1
