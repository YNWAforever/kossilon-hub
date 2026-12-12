# Kossilon as the first customer

13 December 2026 · Proposed product design · Based on [afa4e9c](https://github.com/YNWAforever/kossilon-hub/commit/afa4e9c0072dcedb2973aece51fa94c035eaf45f)

## Decision and goal

The owner chose Option C. Kossilon will use ComSec OS internally while the team tests its value with other Hong Kong company secretarial firms. The first sprint, its targets and the commercial experiments below are proposals.

**First outcome.** A secretary opens 今日工作 and, within 30 seconds, identifies the earliest due filing that needs attention, its owner, the missing evidence and whether an automatic reminder can help. A colleague covering the case should reach the same conclusion. Use the existing deadline order, including overdue filings, with case ID as the tie-breaker. A reminder problem never changes that order.

The last release check found three filings, two inside the reminder window, one contact problem and zero eligible reminders. A filing can need attention even when the system has nothing to send. This is the first distinction to make clear to staff. These counts are a point-in-time example, never UI defaults.

## Approaches

| Direction | Benefit | Trade-off |
| --- | --- | --- |
| Internal operations first | Optimise directly for Kossilon's staff | Local habits may become assumptions every customer has to live with. |
| External SaaS first | Invest early in firm provisioning, billing and isolation | Large upfront investment before proving a repeatable daily use case. |
| **C. Kossilon first, external validation in parallel** | Test one task internally, then ask other firms to do it on fictional data | Requires two separate measures of success and disciplined control of customer data. |

Use the existing Today page for staff, Operations for the overall reminder preview and the filing for delivery evidence. Keep the existing workbook import and assignment screens. The first sprint needs no new dashboard, data migration or integration. My proposed boundary is an isolated usability trial with fictional data in the production-mode staff interface. A live staff rollout would be a later release decision.

## First sprint proposal — two weeks

### Week 1 · Establish the baseline and connect the existing views

Observe two Kossilon staff members using the current workflow with synthetic examples in an isolated environment. Record time, accuracy and screen changes. Ask each to identify the case, owner, missing document and next safe action without coaching. Capture the same measures after the change on equivalent, unseen examples.

Extend only annual-return rows in **今日工作 → 今日要追**. Keep the existing company, year, owner, deadline and case link with its return path. Show the first missing or rejected document and the reminder decision without expanding the row. Put the remaining document names behind the existing disclosure with an accurate count. This example uses a fictional case.

```text
今日工作  /  今日要追                                  到期日先後
示例公司 A    2026 · 陳小姐                            尚餘 5 日
欠缺已簽署的 NAR1          沒有主要聯絡人 · 不會自動提醒
                                                       開啟案件
```

| Decision for this filing | Show in Today | Staff response |
| --- | --- | --- |
| Due, configured and reachable | 符合電郵提醒條件 | Check the filing's delivery evidence before following up manually. Eligibility makes no delivery claim. |
| Missing contact, unreachable address, unavailable channel or missing portal address | Use the specific reason already shown in Operations | Ask the appropriate owner to check the cause. A saved contact change can enable a scheduled send. |
| A required document is rejected and the current milestone has been used, in either order | 文件已退回 · 需人手跟進 | Open the filing and review the reason. |
| No applicable automatic action, including a spent milestone | 本次沒有自動提醒 | Keep the outstanding task visible. Never imply delivery or completion. |
| Historical import excluded from automation | 歷史匯入 · 不會自動提醒 | Leave the existing work list rules intact. |
| Reminder data unavailable | 提醒狀態未能確認 | Keep the filing usable and offer a read-only retry. Never display a successful decision from stale data. |

Only the normal case link and retry belong in this change. No send, activate, contact edit, assignment or approval controls. Keep the existing delivery evidence as the authority for queued, provider-accepted, failed and uncertain outcomes. The standing pilot limits remain in force. No client outreach or contact changes, WhatsApp disabled, and uploads quarantined pending an approved scanner.

### Week 2 · Test repeat use and buyer interest

1. **Internal usability.** Run five tasks per person before and five after, using matched examples. Include a missing contact, a rejected document, an already-used milestone, an eligible email and an unavailable preview. Start the clock with Today loaded in deadline order. Stop when the person names the earliest due filing, owner, outstanding evidence and safe next action. Count navigation to another screen, excluding expansions within a row. Require at least eight of ten correct post-change answers within 30 seconds, no mistaken claims of delivery and fewer median screen changes than the baseline. If the baseline already needs zero changes, keep it at zero. Test one handover with a different colleague. These are proposed decision thresholds for a small trial.
2. **Portfolio check.** Exercise 100 synthetic companies, including more than 50 matching filings. Verify the second page, search, deadline sorting, role changes and return navigation. Confirm the action and owner on the sample case without a spreadsheet. Zero messages, outbox writes or changes to contacts are acceptable during the exercise.
3. **External validation.** Aim for three conversations with independent firm operators. Use the existing public read-only demo to discuss the filing and a synthetic walkthrough to show the proposed Today experience. Today is production-only. Do not give prospects access to Kossilon's workspace. Ask how they handled their last missed handover, how often it happens, who decides on software and which result would justify a paid pilot. Invitations and outreach require separate approval.
4. **Decision.** If staff miss the target, fix the largest observed source of delay. If staff succeed but buyers see little value, test another stated pain point. If at least two firms want a follow-up and one names a buyer and a concrete pilot scope, design an isolated second-firm deployment and discuss a paid pilot. Count actual commitments separately from interest.

## Implementation boundaries for review

- Extend [Today](../../../src/routes/today.tsx) and the [annual-return work page](../../../src/features/annual-return/work-view-repository.ts). Reuse the existing scoped work query and the Hong Kong business date. Keep counts, cursors and sort order unchanged. Other work types and the other four tabs retain their current behavior.
- Use one bounded server-side read for the visible page, up to 50 case IDs, with the same authenticated case filters. Use the annual candidate rules from the [preview repository](../../../src/features/operations/reminder-preview-repository.ts) and [preview decisions](../../../src/features/operations/reminder-preview.ts). Avoid loading the 5,000-row Operations preview for each page. A missing join, failed request or truncated result is unknown unless the server positively determines an exclusion or no action.
- Return only the case ID and a decision code, reason or channel where applicable. Keep personal contact details, provider references and document contents out of this response. Preserve Admin, team Manager and assigned or reviewing Staff scope. Clients and inactive users cannot read it. Recheck scope on every retry. Do not join firms or add a cross-firm dashboard.
- Cover decision parity with Operations on the same snapshot, duplicate rows, stale responses after navigation, denied access, loading and failure, Hong Kong midnight, keyboard use and mobile widths. Use synthetic test data and an isolated email sink. The implementation owner can choose the query shape, component boundaries and test fixture construction within these constraints.

## What follows · proposed order

| When | Kossilon | External SaaS |
| --- | --- | --- |
| Weeks 3–4 | Design an explicit pause and activation control per company. Verify that saving a contact while paused cannot trigger delivery, including previously queued messages. | Show a fictional handover to prospective buyers. Record what they would pay to improve and who could authorise a pilot. |
| Month 2 | If the controls pass, rehearse a small workbook import with duplicate, mapping and correction cases. Repeat with a second operator. | If demand warrants it, design an isolated second workspace. Test firm boundaries across access, storage, background jobs, export and recovery before accepting another firm's records. |
| Month 3 | Measure time per handover and repeat use. Verify real delivery, document scanning and hosted recovery separately when approved. | Offer a scoped paid trial only after the operating and isolation checks pass. Compare a fixed firm fee with active-company bands before implementing subscriptions. |

**Decision requested.** Start with Today if the immediate problem is deciding which filing needs attention. If staff cannot begin until the portfolio is loaded, move the pause controls and workbook rehearsal ahead of Today. That path gets more companies ready sooner, but postpones the handover experiment.
