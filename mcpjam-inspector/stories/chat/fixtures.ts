import { Database, FileText, Search, Ticket } from "lucide-react";
import type { ToolCallGroupItem } from "@/components/chat-v2/thread/parts/tool-call-group";

export const TOOL_CALLS: ToolCallGroupItem[] = [
  {
    id: "1",
    toolName: "search_issues",
    summary: "Searched issues for \"login loop\"",
    status: "done",
    durationMs: 640,
    icon: Search,
    input: { query: "login loop", state: "open" },
    output: { total: 3, ids: ["ENG-412", "ENG-398", "ENG-377"] },
  },
  {
    id: "2",
    toolName: "get_issue",
    summary: "Read ENG-412",
    status: "done",
    durationMs: 210,
    icon: Ticket,
    input: { id: "ENG-412" },
    output: { title: "Safari redirects back to /login", priority: "high" },
  },
  {
    id: "3",
    toolName: "query_sessions",
    summary: "Counted affected sessions this week",
    status: "done",
    durationMs: 1840,
    icon: Database,
    input: { sql: "select count(*) from sessions where redirect_loop" },
    output: { count: 1284 },
  },
  {
    id: "4",
    toolName: "read_file",
    summary: "Opened auth/callback.ts",
    status: "done",
    durationMs: 95,
    icon: FileText,
    input: { path: "auth/callback.ts" },
    output: "export async function callback(req) {\n  // ...\n}",
  },
];

export const REASONING = `**Finding the loop**
The user says Safari keeps bouncing them back to the sign-in page. Three open issues mention a login loop, so I'll start with the newest.

**Checking the callback**
ENG-412 points at the OAuth callback. The cookie is set with SameSite=Strict, which Safari drops on the cross-site redirect.

**Sizing the impact**
About 1,300 sessions hit the loop this week, all on Safari 18. Switching the cookie to SameSite=Lax should fix it without widening access.`;
