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
import Conformance.Events1
import Conformance.Events2
import Conformance.Events3
import Conformance.Events4
import Conformance.Events5
import Conformance.Events6
import Conformance.Events7
import Conformance.Events8
import Conformance.Events9
import Conformance.Events10
import Conformance.Events11
import Conformance.Events12
import Conformance.Events13
import Conformance.Events14
import Conformance.Events15
import Conformance.Events16
import Conformance.Events17
import Conformance.Events18
import Conformance.Events19
import Conformance.Events20
import Conformance.Events21
import Conformance.Events22
import Conformance.Events23

namespace Conformance

/-- Every exported fixture table, one per modeled rule. -/
def allTables : List RuleTable :=
  [S237.table, PostResponseContentType.table, HeaderMismatch.table,
    SubscriptionAck.table, CacheHintValues.table,
    ToolOrder.table, CheckEras.table,
    RequestIds.table, TaskLifecycle.table, UndeclaredUnknownTask.table,
    EventsSetup.table,
    Events1.table,
    Events2.table,
    Events3.table,
    Events4.table,
    Events5.table,
    Events6.table,
    Events7.table,
    Events8.table,
    Events9.table,
    Events10.table,
    Events11.table,
    Events12.table,
    Events13.table,
    Events14.table,
    Events15.table,
    Events16.table,
    Events17.table,
    Events18.table,
    Events19.table,
    Events20.table,
    Events21.table,
    Events22.table,
    Events23.table]

end Conformance
