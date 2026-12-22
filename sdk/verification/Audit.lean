import Lean
import Conformance

/-!
Fails the build if any theorem in the `Conformance` library rests on an axiom
other than Lean's standard three. That rejects a `sorry` (`sorryAx`),
`native_decide` (`Lean.ofReduceBool`) and any `axiom` declared to make a
proof go through. New theorems are audited without being listed here.
-/

open Lean Elab Command

/-- The only axioms a proof about a rule may use. -/
def approvedAxioms : List Name := [``propext, ``Classical.choice, ``Quot.sound]

elab "#assert_conformance_axioms" : command => do
  let env ← getEnv
  let mut audited : Nat := 0
  for (moduleName, moduleData) in env.header.moduleNames.zip env.header.moduleData do
    unless (`Conformance).isPrefixOf moduleName do continue
    for name in moduleData.constNames do
      if name.isInternal then continue
      let some (ConstantInfo.thmInfo _) := env.find? name | continue
      for axiomName in ← collectAxioms name do
        unless approvedAxioms.contains axiomName do
          throwError "{name} rests on {axiomName}, which is not an approved axiom"
      audited := audited + 1
  if audited == 0 then
    throwError "found no Conformance theorems to audit"
  logInfo m!"{audited} Conformance theorems rest only on approved axioms"

#assert_conformance_axioms
