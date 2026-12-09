# Evals user segmentation and monetization

[Editable Excalidraw diagram](./evals-persona-segmentation.excalidraw)

Short answer:

- An IC working for a company should not automatically pay.
- The interface—CLI versus hosted app—is not the right primary segmentation variable.
- Every eval requires an MCPJam API key, including free local evals.
- Payment should follow the job being performed and the value MCPJam supplies.

Your two proposed groups overlap. An engineer can maintain an open-source MCP server as part of their paid job. Another company-employed engineer may experiment locally without any team requirement or budget. Employment status does not reliably reveal willingness to pay.

A better segmentation is:

| Segment | Job | Product | Buyer |
|---|---|---|---|
| Community builder | Learn, debug, or publish an MCP server | Authenticated free local client, Inspector, SDK, conformance, basic evals | None |
| Professional IC working locally | Develop a company server and catch defects before sharing code | Same authenticated free local product | IC is a future champion |
| Shipping team | Verify behavior in the real clients customers use and prevent regressions | Paid Live Client Matrix, retained comparisons, CI checks | Engineering manager |
| Platform organization | Govern multiple servers, teams, and releases | Enterprise policy, SSO, audit history, private infrastructure | Platform or engineering leader |

```mermaid
flowchart LR
    subgraph Identity[User identity]
        OSS[Community or OSS developer]
        IC[Company IC developer]
        Gate[Required MCPJam API key]
    end

    subgraph Job[Job being done]
        Local[Local feedback and debugging]
        Evidence[Verified live-client evidence]
        Governance[Organization governance]
    end

    subgraph Offer[MCPJam offer]
        Free[Community — free]
        Team[Team — paid]
        Enterprise[Enterprise — paid]
    end

    OSS --> Gate
    IC --> Gate
    Gate --> Local
    Gate --> Evidence
    Gate --> Governance

    Local --> Free
    Evidence --> Team
    Governance --> Enterprise

    CLI[CLI] -. interface .-> Gate
    App[Hosted app] -. interface .-> Gate
```

The professional IC does not become chargeable merely because their employer has money. Both community and company users authenticate before an eval. They become users of a paid workflow when they request company-level evidence or managed infrastructure.

A useful explanation for GTM is:

> We require identity for every MCPJam eval, but we do not charge developers because they work for a company. We charge companies when MCPJam supplies evidence and infrastructure that the authenticated local toolchain cannot provide: execution in real MCP clients, CI release gates, retained comparisons, and organization governance.

The interface is a delivery surface, not a persona. The same engineer might run both:

```bash
# One-time setup: signs in, creates a project-scoped API key, and stores it
mcpjam login

# Free: fast feedback on their machine
mcpjam eval run

# Paid: verified execution in real client environments
mcpjam eval run --live-clients claude-desktop,cursor,chatgpt
```

The CLI therefore supports both free and paid jobs behind the same identity gate. Likewise, the hosted app might show a free uploaded result or a paid cross-client dashboard. Pricing by interface would create arbitrary behavior: users would choose whichever interface avoids the charge, even when the underlying value is identical.

Use these variables for segmentation instead:

- Who consumes the result: only the developer, or a team/release process?
- What is being tested: a local approximation, or real client environments?
- What happens if the result is wrong: more debugging time, or a customer-facing regression?
- Is the run ad hoc, or a required CI/release gate?
- Does the customer need history, comparison, attestation, policy, or audit evidence?
- Who owns the budget: the developer, engineering manager, or platform lead?

The current segmentation is about **5/10** under the monetization framework. It correctly identifies commercial users, but employer type and interface do not map cleanly to value or willingness to pay. It reaches 10/10 when interviews confirm the paid jobs, buyers, package leaders, and observable qualification signals—such as multiple target clients, CI usage, retained baselines, and organization policy.
