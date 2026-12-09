**MCPJam engineering practices**

We want to ship changes confidently, catch problems before customers do, and recover when something breaks. We already have many of the right tools. The work is making them reliable and consistent across the product.

Our code lives in three places:

- **Inspector:** the product UI, server, desktop app, SDK and CLI.
- **Backend:** Convex data, permissions, billing and eval processing.
- **Webapp:** the marketing site, which also serves information needed for some OAuth connections.

**What we need and why**

| Practice | What it means for MCPJam | Why we need it |
|---|---|---|
| Required checks | Tests, type checks and builds must pass before code can merge. Important browser tests must pass before release. | A test that can fail without stopping a change provides little protection. |
| Customer-flow tests | Test connecting a server, calling a tool, running an eval and reading its saved result through the actual app and backend. | Individual pieces can work while the complete experience is broken. |
| Permission and billing tests | Check who can access each resource, duplicate payments, retries, refunds and cancelled work. | These mistakes can expose customer data or charge people incorrectly. |
| Cross-repo tests | Check that the SDK, Inspector and backend agree on inputs, outputs and errors. Check supported older clients too. | Each repo can pass its own tests while disagreeing with another repo. |
| Clear code standards | Use strict types, validated inputs, consistent errors, focused modules and independent code review. | Humans and coding agents need code they can understand and change safely. |
| Useful monitoring | Track failed requests, stuck runs, payment problems, provider errors and unexpected spending. Connect failures to the code version that shipped. | We need to know what broke, who is affected and where to investigate. |
| Safe releases and recovery | Record exactly what shipped, test it in a representative environment, and practice rollback and backup restoration. | Fixing an incident should not depend on one person's memory. |
| Tests for our eval quality | Use known examples to check whether generated scenarios, scores and findings are correct. | An eval can run successfully and still give the customer the wrong answer. |

**Use the tools we already have.** Each testing tool answers a different question:

| Tool | Its job |
|---|---|
| TypeScript and linting | Catch type mistakes and enforce code rules. |
| Vitest and Testing Library | Check logic and component behavior. |
| `convex-test` | Check backend behavior, including permissions and billing. |
| Real backend integration tests | Check that our services actually work together. |
| Playwright | Check what a customer can do in a real browser. |
| Sentry | Show actionable application errors and affected releases. |
| Axiom | Investigate operational logs, traces and reliability problems. |
| PostHog | Understand product usage and customer behavior. |

A passing test should prove an outcome. A bug fix should include a test that catches the original bug. Avoid chasing a test-count or coverage-percentage target. For critical logic, generated test inputs and deliberately introduced code mistakes can help reveal weak tests, but those are supporting techniques.

**Coding agents follow the same standards as engineers.** Give them a clear task, expected behavior, a repeatable test environment and limited access. Require them to run the relevant checks and show the results. A human reviews the change, including any tests or assertions the agent changed. Making a failing test disappear is not fixing the product.

**Every important failure needs an owner.** An alert should explain the customer impact, point to useful evidence and identify who responds. A short runbook explains how to investigate and recover. Test that alerts actually reach someone. Keep credentials and sensitive customer content out of logs.

**The review found specific gaps behind these recommendations:**

- Inspector's six test groups run, but are not required for merge. [Test workflow](/Users/prathmesh/inspector/.github/workflows/test.yml).
- Staging browser tests can fail without blocking the workflow. [Staging smoke](/Users/prathmesh/inspector/.github/workflows/post-deploy-smoke.yml:139).
- Backend's local mirror check passed, while comparison with Inspector reported eight differences. These need investigation; they are not eight confirmed production bugs. [Comparison script](/Users/prathmesh/mcpjam-backend/scripts/check-mirrors.ts).
- The marketing repo had no required main-branch checks or effective branch rules. Its existing workflow checks production accessibility to agents, rather than testing PRs. [Workflow](/Users/prathmesh/mcpjam-webapp/.github/workflows/agent-readiness.yml).

Based on repository and GitHub checks performed September 8, 2026. Full test suites, live monitoring settings and backups were not verified. This is a guide to the practices and their purpose, with no delivery schedule or effort estimates.
