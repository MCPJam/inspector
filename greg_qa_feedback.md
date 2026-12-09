**QA SESSION FEEDBACK REPORT**

Greg Ardis (Dardis)  —  Senior MCP Server Developer, Asana

Session Date: March 26, 2026  |  Duration: \~1 hour  |  Recorded via Attio

# **Bugs & Issues Hit During Session**

| Timestamp | Severity | Issue | Description |
| :---- | :---- | :---- | :---- |
| 7:26 \- 8:17 | **HIGH** | **Node v25 / Zod compatibility crash** | CLI inspector crashes with Zod errors on Node v25. MCP Jam does not support Node v25. |
| 10:50 \- 12:12 | **HIGH** | **Asana OAuth quick connect fails (401 / failed to fetch)** | Connecting to Asana MCP server via quick connect fails with 401 then 'failed to fetch'. Browser console shows callback failure. Auth consent screen never appeared on retry. |
| 26:22 \- 26:56 | **MEDIUM** | **Multiple quick connect servers fail silently** | After connecting Notion, Excalidraw disconnected silently. Calendar also disappeared. No indication of why servers dropped. |
| 43:03 \- 43:16 | **MEDIUM** | **No loading indicator when clicking eval suites** | Clicking a test suite causes content to disappear with no loading spinner. Greg thought it was broken. |
| 17:47 \- 18:13 | **MEDIUM** | **Empty state across all tabs without server connected** | Every tab (App Builder, Views, Eval CICD) shows nothing until a server is connected. No guidance or CTA. |
| 18:06 \- 18:13 | **LOW** | **No search bar in server registry** | Greg had to scroll through the full registry list to find Excalidraw. No search/filter functionality. |

# **Detailed Issue Breakdowns**

## **1\. Node v25 / Zod Compatibility Crash  \[7:26 \- 8:17\]**

When Greg launched MCP Jam from the CLI, it immediately crashed with a Zod validation error tied to Node v25. Prathmesh confirmed this was a version incompatibility issue: *"I think the issue is because you're running Node v25. I think we don't support it. There's some mismatches here with Zod."*

The workaround was to use the web app instead or downgrade to Node v24. Prathmesh flagged it for the error Slack channel. This is a blocking issue for any developer running Node v25.

**Recommendation:** Add Node v25 to the supported version matrix or surface a clear error message with version requirements instead of a raw Zod crash.

## **2\. Asana OAuth Quick Connect Failure  \[10:50 \- 12:12\]**

Greg attempted to connect his Asana MCP server via the new quick connect feature. The first attempt returned a 401 (not on the allow list). The second attempt, after being added, showed "failed to fetch" with no auth consent screen. Prathmesh asked Greg to open the browser console, which revealed: *"Blocked by client... callback failed... Failed to fetch."*

Prathmesh also noted the error toast appeared in the bottom right, which is not the ideal location: *"It showed up there in the bottom right. It's not the best place for it. It should show up on the right side, logs."*

**Recommendation:** Investigate the OAuth callback flow for stale/failed auth state. Surface connection errors in the logs panel, not just as ephemeral toasts. Handle 401 recovery gracefully.

## **3\. Servers Disconnect Silently  \[26:22 \- 27:18\]**

After connecting to Notion in the Chat tab, Greg noticed that Excalidraw had silently disconnected and the Calendar server had disappeared. There was no notification or indication that connected servers had dropped: *"Don't have access to Excalidraw... wonder what happened, it disconnected somehow... that was weird."*

**Recommendation:** Add persistent connection status indicators per server and notify users when a server disconnects unexpectedly.

## **4\. Missing Loading Indicator on Eval Suites  \[43:03 \- 43:16\]**

When Greg clicked on an eval suite, the content disappeared while loading with no spinner or skeleton UI. He was confused: *"I wonder if having like a loading icon here would make this clearer. Because I was like, why does it disappear when I click this? And it's because it's loading, but I didn't even notice this."*

**Recommendation:** Add loading spinners or skeleton states whenever content is being fetched, especially when navigating between eval suites.

## **5\. Empty States Across All Tabs  \[17:47 \- 18:13\]**

Before connecting a server, every tab (App Builder, Views, Eval CICD) shows nothing. Prathmesh described the problem himself: *"If you click through any of these tabs, dude, you will just see nothing on everything."*

**Recommendation:** Add meaningful empty states with CTAs guiding the user to connect a server. Each tab should explain its purpose even without data.

## **6\. No Search Bar in Server Registry  \[18:06 \- 18:13\]**

When asked to connect to Excalidraw, Greg had to manually scroll through the registry. Prathmesh acknowledged: *"I should give you a search bar here to make it easy to find Excalidraw, for sure."*

**Recommendation:** Add search/filter to the server registry.

# **UX Feedback & Feature Requests**

## **Quick Connect is a "Complete Game Changer"  \[12:29 \- 12:59\]**

Greg's strongest positive reaction during the session was to quick connect. His exact words: *"The quick connect thing is a complete game changer because if you make me go here, go add server, and then I'm like, what the f\*\*\* do I do here? I'm probably just going to give up because I'm going to use this to do my work at work. And this is a huge amount of overhead unless I actually know what to do already... But if you can just click connect and it finds this and does the whole OAuth flow and everything for me, that is way better."*

This validates the quick connect direction as critical for onboarding and retention. Without it, even ICP users like Greg would give up.

## **Workspace Sharing & Team Setup  \[14:55 \- 17:08\]**

Greg wants to be able to share his connected server configuration (especially sandbox/staging environments) with teammates. His key request: *"If I had already connected to Asana sandbox, and I wanted to send that to her, that would be very useful... I can just take my setup and give it to her basically."*

He also noted workspaces were confusing: *"It was unclear to me what a workspace even was at first until you just explained it right now... if you can make it clear that's somewhere where you could all have the same servers, same apps connected, that would be helpful."*

He also wanted both a shared team workspace and a private personal workspace: *"I would also like to have my own private workspace just to f\*\*\* around and connect everything and do whatever. Like a shared space here would be amazing."*

## **App Builder Naming & UX Confusion  \[18:32 \- 25:18\]**

Greg initially had no idea what the App Builder tab was for: *"I don't even conceptually know what an app builder should be. So that's my first question is like, what is the point of the App Builder tab?"*

The tools listing on the left sidebar led him to expect a Postman-like "click and run" interaction, not a natural language chat interface. The aha moment only came when he saw the "draw me a dog" example actually work: *"As soon as I saw this example of like saying 'draw me a dog' then I understand what this page is for."*

His suggestions were concrete and actionable:

* NUX flow: Highlight the chat input, fade everything else out, and pre-fill a sample prompt (e.g., "draw me something" for Excalidraw, "get your current user" for Asana)

* Add a CTA near the tools panel: "These are available tools for the LLM to use — talk to the LLM to actually use them"

* Consider hiding the tools panel by default to avoid the Postman mental model

* Rename "App Builder" to something that better reflects it's a chat-based testing sandbox

* The Chat tab is essentially the same page without tools shown — consider consolidating

## **Chat Tab: Server Selection UX  \[27:15 \- 28:28\]**

The horizontal checkmarks at the top for selecting which servers to chat with were confusing to Greg: *"This is a bit weird with the check marks at the top... horizontally like this wasn't clear to me that you could like check and uncheck them."*

He suggested vertically stacking connected servers in the sidebar, or showing them in the chat window before typing, with a clear way to toggle them on/off.

## **Eval CICD: Detailed Feedback  \[28:58 \- 55:47\]**

This was the longest and richest section of the QA session. Greg explored evals from scratch having never used them. Key feedback points:

**Generate Evals — LLM provider list (30:05)**

Alphabetical ordering is fine since there are only \~8-9 providers, but having OpenAI and Anthropic at the top would be slightly better.

**Negative tests concept (30:51 \- 31:13)**

"That concept is new to me" — but the mouseover tooltip ("mark as negative test") helped. Still not entirely clear what it means. Consider inline explanation.

**Expected tool call setup is overwhelming (31:44 \- 32:19)**

"This is a lot... a lot to parse" — the tool descriptions, filter options, and expected output fields felt dense, especially for a first-time user unfamiliar with the specific MCP server (Notion in this case).

**Expected vs. actual diff is unclear (33:36 \- 34:14)**

"I like the expected versus actual, but I'm finding this hard to figure out what actually went wrong." Greg wants an AI-generated summary of the differences (e.g., "notion\_search was called 3 times instead of once; page\_size was missing").

**Trace section is very helpful (34:28 \- 35:18)**

Once Greg discovered the trace, he said: "The trace is very helpful because now I understand what happened... I was like I don't really get why this happened and the next thing told me exactly what happened." But the term "trace" was initially opaque. Consider renaming to something like "What the AI actually did."

**UI: collapsible sections needed (35:28 \- 37:09)**

"It's a little bit overwhelming how much stuff is on my screen... if tool calls and trace were collapsed by default, it would be easier to grok." Suggested putting trace first or making both sections collapsible.

**AI Triage: skips the problem, jumps to solution (49:05 \- 51:15)**

"The way it's worded is like 'enforce a mandatory search object.' That makes me think that's how you fix it. But it doesn't really tell me what's wrong... it kind of skips to the solution." Greg wants a clear "Problem" section followed by "How to fix it."

**AI Triage: suite-level vs. iteration-level (51:56 \- 55:04)**

Greg was confused that the AI triage summarized failures across the entire suite rather than per-iteration. His feedback: "I'd like to see individual iterations and why those are failing... this recommendations thing is useful but I think it'll be more useful on a specific iteration rather than on the suite as a whole because I can only imagine a lot of these problems are quite different from each other." He still sees value in suite-level triage but wants it clearly labeled as such.

## **Feature Request: Eval Monitors & Trending  \[56:02 \- 60:03\]**

In the final five minutes, Prathmesh asked Greg what he'd want to see in Eval CICD for an "API help" debugging scenario. Greg outlined a comprehensive monitoring vision:

* Per-commit pass rate: percentage of suites that passed on each commit, visible at a glance

* Trending over time: averages across the last N commits or a configurable time window (e.g., last 24 hours, last week)

* Configurable threshold monitors: set an acceptable pass rate (e.g., 90%), define the window (single commit, last 5 commits average), and fire a Slack alert when it drops below

* Best practices guidance: when setting up monitors, link to a best practices page and pre-fill recommended defaults (e.g., "last 3 commits under 90% pass rate triggers alert")

* Greg noted: "Do we always want a 100% pass rate? Is that reasonable to expect, or will LLMs make mistakes?" — flexibility to set thresholds is key

## **Greg's Understanding of Evals (Validation)  \[37:25 \- 39:22\]**

After exploring the feature, Greg articulated the distinction between evals and end-to-end tests perfectly: *"Our end-to-end tests are pretty deterministic. They test that you make an HTTP request to the MCP server trying to call a specific tool, and that tool will be called. Whereas this is very non-deterministic. This is using natural language and hoping that your server calls the right tool... evals are testing, does it figure that out to use the correct tool?"*

Prathmesh reacted: "Dude, that's a great explanation. Holy shit." This validates that the eval concept is learnable through the product UX alone, even for someone who has never used evals before. However, Greg also noted that most of his team likely doesn't understand evals yet, reinforcing the need for educational content.

Greg suggested adding a "Why evals?" expandable section or tooltip on the eval page that explains the difference, ideally linking to the learning platform.

# **Key Takeaways**

**1\. Quick Connect is the \#1 onboarding unlock.**

Even the most qualified ICP user said he'd "give up" at the manual server setup. Quick connect must work flawlessly across all servers.

**2\. The eval experience is powerful but overwhelming at first.**

Greg went from not understanding evals to articulating the concept perfectly within \~10 minutes. But the UI needs collapsible sections, better loading states, and clearer labeling (especially "trace" and "negative test").

**3\. AI Triage needs a problem/solution split.**

Currently it jumps to recommendations without explaining what went wrong. Adding a "Problem" then "Fix" structure, and showing triage per iteration (not just per suite), would make debugging actionable.

**4\. Workspaces need better framing.**

Greg didn't know what a workspace was until it was explained verbally. Adding CTAs for team invites and a clear explanation would unlock the collaboration use case.

**5\. App Builder needs a rename and a NUX.**

No one intuits that it's a ChatGPT-like testing sandbox. A guided first-use experience with a pre-filled prompt would fix this.

**6\. Node v25 support and OAuth stability are table-stakes bugs.**

Both are blocking issues for ICP users. The Node crash prevents CLI usage entirely, and the OAuth failure kills the quick connect value prop.

**7\. "Why evals?" education is a growth lever.**

Greg confirmed his own team doesn't understand evals. In-product education (expandable tooltip, link to learning platform) would help drive adoption within enterprise teams.

**8\. Eval monitors with thresholds and Slack alerts are the next big feature.**

Greg's vision for configurable pass-rate thresholds, trending over commits, and alerting maps directly to how MCP teams would use this in production.