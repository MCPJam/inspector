import Conformance.Verdict
import Conformance.Table
import Conformance.S237

namespace Conformance

/-- Every exported fixture table, one per modeled rule. -/
def allTables : List RuleTable := [S237.table]

end Conformance
