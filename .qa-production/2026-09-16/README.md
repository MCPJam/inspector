> RETIRED September 16, 2026: these QA organizations were deleted at Prathmesh’s request. Do not use this guide or its organization links. See deletion-verification.json for cleanup status.

# Production pricing QA organizations

Owner: prathmesh@mcpjam.com
Overrides expire: 2026-09-30T07:27:28.509000+00:00

Seven dedicated organizations were appended using Convex administrative import. Each has exactly one owner membership (Prathmesh) and one empty Pricing QA project. WorkOS organization and membership synchronization verified. Pricing overrides were applied through the existing audited userOps mutation. No subscriptions or purchases were created.

| QA organization | Effective catalog plan | Open project | Plans |
| --- | --- | --- | --- |
| QA Pricing 2026-09-16 - New Free | `free` | [Open](https://app.mcpjam.com/p/v971pkm72f2ejxxhgxab0xdass8ehc5p/home) | [Plans](https://app.mcpjam.com/organizations/nx7fcwd71jfwyq8e9ege947jx58egrmx/plans) |
| QA Pricing 2026-09-16 - Pro | `pro` | [Open](https://app.mcpjam.com/p/v97aztf1rjsf17ttxs267h9gsh8eh3m6/home) | [Plans](https://app.mcpjam.com/organizations/nx7dxxd33vpdpqbkjr0hb6fqps8egmg5/plans) |
| QA Pricing 2026-09-16 - Team | `team` | [Open](https://app.mcpjam.com/p/v974z5jxbxd83pxff1avdpnrbs8ehpdr/home) | [Plans](https://app.mcpjam.com/organizations/nx7cx4zvfav9c6swv6jj6wam8n8egp82/plans) |
| QA Pricing 2026-09-16 - Legacy Free | `free_v1` | [Open](https://app.mcpjam.com/p/v978hjg1zbzmapr514h8hcvxk18ehk37/home) | [Plans](https://app.mcpjam.com/organizations/nx72axehpn543fgrcv5q2wrvkd8eh09m/plans) |
| QA Pricing 2026-09-16 - Legacy Team | `team_v1` | [Open](https://app.mcpjam.com/p/v97cyfr4xx88sp2typxfrm0gt58egjtd/home) | [Plans](https://app.mcpjam.com/organizations/nx72mxc4s7kge1j12fvnxterbx8ehqh9/plans) |
| QA Pricing 2026-09-16 - Enterprise | `enterprise` | [Open](https://app.mcpjam.com/p/v97376nbq951z9z5cnwj22cpa58egxh1/home) | [Plans](https://app.mcpjam.com/organizations/nx7atf0t875a60anadp5hn147h8eh1wn/plans) |
| QA Pricing 2026-09-16 - Plan Transition | `pro` | [Open](https://app.mcpjam.com/p/v9727jfkwhdp71dy3p86h5n0e98ehrag/home) | [Plans](https://app.mcpjam.com/organizations/nx7828zcty75ymnxeqe20j4t558eg521/plans) |

## Scope and rollback

- Existing organizations and global settings were not modified. Production remains PRICING_V2_MODE=targeted and RATE_CARD_MODE=shadow.
- No user enrollment, feature flags, teammate invitations, production deployments, purchases, credit grants, or test runs were performed.
- Clear an override with userOps/pricing:clearPricingOverride, using its exact organization ID and a reason; it also expires automatically. The underlying catalog is free_v1, so expiry returns these disposable QA orgs to legacy Free.
- The Plan Transition org starts on Pro; use its organization ID for upgrade/downgrade experiments.

## Verification and remaining QA

- Readback confirms the seven expected catalog plans and pricing versions. New Free reports topUpEligible=false; the other six report true.
- All seven organizations and owner memberships are WorkOS-synced. Each has one project and no Stripe subscription.
- Checked existing organizations nx7253gsjn9a8dj2ygx902bpsh86511g and nx7e0f06nhjkvmezttqjsh8q5d88bap8: original Team/Free plans, no overrides.
- Production Inspector plans page shows the QA organization and expected Free plan. However its billing page still shows Buy credits and Auto-reload: the latest successful Inspector deploy (35064288768, SHA 3226de704de988b2e102cc4c8b65cb9d5f34fe45) predates merged PR #5162. No global deployment was triggered.
- Add the chosen second internal tester to these QA organizations to exercise creator-versus-teammate restrictions. With only Prathmesh as owner, own-resource editing remains allowed.
- Overrides do not create a paid subscription or exercise Stripe checkout/renewal/allowance issuance. Fee mode stays shadow.
