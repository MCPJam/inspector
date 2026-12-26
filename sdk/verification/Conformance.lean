import Conformance.Verdict
import Conformance.Table
import Conformance.S237
import Conformance.PostResponseContentType
import Conformance.HeaderMismatch
import Conformance.SubscriptionAck
import Conformance.CacheHintValues
import Conformance.ToolOrder
import Conformance.CheckEras
import Conformance.RequestIds
import Conformance.TaskLifecycle
import Conformance.UndeclaredUnknownTask
import Conformance.EventsSetup

namespace Conformance

/-- Every exported fixture table, one per modeled rule. -/
def allTables : List RuleTable :=
  [S237.table, PostResponseContentType.table, HeaderMismatch.table,
    SubscriptionAck.table, CacheHintValues.table,
    ToolOrder.table, CheckEras.table,
    RequestIds.table, TaskLifecycle.table, UndeclaredUnknownTask.table,
    EventsSetup.table]

end Conformance
