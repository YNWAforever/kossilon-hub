# ComSec OS SaaS readiness

13 December 2026 · Hong Kong company secretarial teams

**Recommendation.** Offer a guided, invite-only annual return pilot to one firm. Ask the operations lead to pick a filing that needs a signed document and nominate a reviewer. The buying decision should turn on a measurable result. Can a second staff member find the missing evidence and finish the handover with fewer manual follow-ups?

Keep other firms on the read-only demo until each has an isolated environment or the product has proven separation between firms. The current app has useful staff, team and client permissions within a firm. Independent firms sharing one installation need another boundary.

## What was verified

The GitHub [main revision](https://github.com/YNWAforever/kossilon-hub/commit/eab52e1d1031180a84e3c911fb3090d5fc2fbe93) matched the Vercel production and demo aliases. This review covered the public site, demo staff journey, GitHub checks, source and release notes. It excluded authenticated production records, provider sends, file uploads and production database changes. The changes below are local until released.

| Area | Evidence on the deployed version | Decision |
| --- | --- | --- |
| Service health | At 02:24 SGT, [health](https://kossilon-hub.vercel.app/api/health) reported a successful platform-verified tick 207 seconds earlier, within the 600-second threshold. All 16 GET checks in the [smoke suite](../src/features/operations/post-deploy-smoke.ts) passed directly. The signup POST was omitted. | The site was available at the time checked. A healthy tick covers only the [enabled jobs](../src/server/maintenance-trigger-runtime.ts#L13). |
| Release monitoring | GitHub returned 22 failed scheduled smoke runs for this SHA. The [latest job](https://github.com/YNWAforever/kossilon-hub/actions/runs/48952715823/job/150563468417) reported zero steps. [Issue 244](https://github.com/YNWAforever/kossilon-hub/issues/244) is still open. | Check Actions allocation, billing and usage limits. Earlier release notes reported a spending-limit problem. The current API result alone does not establish the cause. Restore regular execution and monitor missed checks independently of the runner. |
| Pilot delivery | [Capabilities](https://kossilon-hub.vercel.app/api/capabilities) reported email and storage configured, WhatsApp and document scanning unconfigured. The seven scheduled jobs on main include sweeps and dispatch, with no scan drain. | Start with email. Verify receipt in an approved mailbox. Keep real documents out until the scan and review path has been exercised. |
| Pilot release | [Compatibility PR 252](https://github.com/YNWAforever/kossilon-hub/pull/252) and [filing journey PR 251](https://github.com/YNWAforever/kossilon-hub/pull/251) are open. Both passed Node 22, Node 24 and the PostgreSQL 18 historical layout job. The [252 final job](https://github.com/YNWAforever/kossilon-hub/actions/runs/46711284081/job/142893947541) and [251 final job](https://github.com/YNWAforever/kossilon-hub/actions/runs/46710751154/job/142893994352) each failed with zero steps. | Keep the existing release order. Confirm the live ledger again before any migration. Neither open branch is included in this change. |
| Firm boundaries | [Firm identity](../src/server/runtime-env.ts#L174) is deployment configuration. [Companies](../src/server/db/schema.sql#L39) use global registration identifiers. [Staff profiles](../src/server/db/schema.sql#L203) attach a role and team to a user. An active administrator has firm-wide [case scope](../src/features/annual-return/permissions.ts#L191). | Pilot a single operating firm. Do not treat a new team, company record or pilot enquiry as provisioning another firm. |
| Commercial model | [Service subscriptions](../src/server/db/schema.sql#L819) track a client company's services and renewals. [Payments](../src/server/db/schema.sql#L140) belong to filing cases. | Keep software plans, invoices and entitlements separate from a firm's client accounts. Validate willingness to pay before implementing checkout. |

## Changes in this branch

| Priority | Location | What a visitor experienced | Change and reason |
| --- | --- | --- | --- |
| High | [Marketing](../src/features/marketing/page.tsx#L80) | Four competing actions, with member login first. Pricing ended at “TBC”. | Try the demo and request a pilot are the two main actions. Member login stays in navigation. The pilot section explains manual review and pending pricing. |
| High | [Demo entry](../src/features/auth/demo-identity-picker.tsx#L11) | A credential form and invitation instructions appeared before the fictional staff identities. | Select a role directly. The page names the language, sample data and read-only limits. A failed selection can be retried. |
| High | [Sample filings](../src/lib/annual-return-store.ts#L374) | In the live staff demo all four active filings were 123–186 days overdue. Neither upcoming bucket had work. | A fresh page load anchors dates to the Hong Kong business day. Show one overdue and three upcoming filings, including one within seven days. The client preview, payment examples and review history use the same calendar. Production deadlines are unchanged. |
| Medium | [Demo banner](../src/components/demo-banner.tsx#L30) | After entering the workspace, prospects had to find their way back to marketing to request a pilot. | Keep a direct application link in the demo. The public entry language is remembered in the tab when storage is available. The workspace remains in Traditional Chinese. |
| Medium | [Intake](../src/features/auth/request-access-form.tsx#L56) | Prospects reached the existing-member invitation flow. | The pilot path collects an optional goal, asks applicants to omit client details and explains the review. Existing-member login and access requests remain available separately. |

After both sites deploy, run `npm run demo:preflight` and follow the [presenter script](demo/guided-script-15min.md). Production must serve the pilot form at `/request-access?intent=pilot` and `/en/request-access?intent=pilot`. The plain URLs retain the member flow. Check the email fallback separately if the review table is unavailable.

**How to handle an enquiry.** The admin queue displays a [Chinese note](../src/features/onboarding/pilot.ts#L17) beginning with 試行查詢 and the selected goal, followed by the applicant's message. This is free text supplied by the applicant. Verify the firm and agree on scope before any invitation. The [existing queue](../src/features/onboarding/repository.ts#L50) retains one pending request per email. A second submission leaves the original unchanged. Approval and [actual provisioning](../src/features/admin/request-access-queue.tsx#L121) are separate operations. No schema change, analytics service or billing integration is required for this branch.

### Local verification

- All 3,255 unit tests in 345 files passed on Node 22.23.5, including the demo preflight against locally rendered markup. The final typecheck passed. The Operations test now preloads its split route before waiting for the health view, following the other route tests.
- The browser run passed 62 checks at 390 and 1280 CSS pixels covering public entry, demo navigation, keyboard use, automated accessibility scans and request persistence. A follow-up run passed 16 entry and accessibility checks after switching the picker to the shared heading and button. The marketing suite also checks 320-pixel reflow and rendering without JavaScript.
- PostgreSQL 17 ran with an empty temporary database and only migrations 0083 and 0084. A pilot submission stored the selected workflow and note in one pending row. Resubmitting the address preserved the first row. Zero requests remained after testing and the disposable instance was removed. This exercise did not test the historical production schema or real invitations.
- For local development, use the Node 22 or 24 versions in [CI](../.github/workflows/ci.yml). On this machine, Node 26's built-in Web Storage interfered with two jsdom suites. Both passed when run with `NODE_OPTIONS=--no-experimental-webstorage`. The application runtime configuration is unchanged.
- The production build and lint ran locally. The existing `WorkQueueRoute` export in [work-queue.tsx](../src/routes/work-queue.tsx#L49) produces a Fast Refresh warning and a bundler warning. Move shared exports out of the route module in a performance pass.
- **Not verified** — real client login, inbox receipt, live scanning, hosted recovery, end-to-end accessibility with assistive technology or slow-motion inspection of every transition.

## Release and product priorities

| Order | Owner | Work | Evidence to proceed |
| --- | --- | --- | --- |
| 1. Restore release checks | Engineering | Restore Actions capacity and rerun the failed jobs. Require the existing checks. Compare both aliases to main and rehearse a missed-check alert. | Final jobs pass, the scheduled check actually runs and an owner can see an alert if checks stop arriving. |
| 2. Deliver one controlled filing | Engineering and pilot lead | Deploy and verify the compatibility correction from 252. With separate owner approval, apply the reviewed historical 0086 transaction only against the confirmed layout. Verify the ledger and eligible recipients before enabling the journey in 251. | One nominated company, contact, case and reviewer. A single email is linked to its provider reference and reaches the recipient. The invitation opens the assigned filing. |
| 3. Prove document handling | Operations and reviewer | Configure an approved scanner and scheduled processing. Use an agreed harmless sample. Rehearse rejection, replacement, verification and recovery of the paired database record and stored object in isolation. | The reviewer sees the submitted version, a rejected item remains actionable, verification stops the next chase, and the restored file matches the original checksum. |
| 4. Make onboarding repeatable | Product and support | Guide an admin through firm setup, team, company, primary contact, filing and first review. Show the next incomplete step and who can resolve it. Assign an owner for access requests and recovery. | A second operator completes setup without engineering help. Support can see the last successful reminder and the reason any item is blocked. |
| 5. Prepare a second firm | Platform engineering | Choose dedicated environments per firm or explicit firm membership across records, storage, jobs, exports and audit logs. Test two independent firms with overlapping company data. Include backups, restore and offboarding. | Tests prove each firm can operate and restore its own records independently. Agree on support, retention, export and deletion terms before expanding. |
| 6. Test paid packaging | Founder | Offer one assisted pilot covering annual returns, document review and handover. Compare a monthly fee by active company band with a fixed firm fee in buyer interviews. Include client portal users. Quote integrations separately until their support cost is known. | Record actual pilot effort, recurring service costs, who approves payment and a renewal decision. Publish pricing only after those assumptions have been tested. |

## How to judge the pilot

Before starting, pick comparable recent filings and record manual chase count and time spent locating the latest evidence. Start with a two-week observation window and report raw counts alongside medians. These are proposed measures. There is no measured conversion or revenue uplift yet.

| Question | Measure | What to do with the result |
| --- | --- | --- |
| Can a buyer see value? | During guided demos, count prospects who independently find the overdue case, missing signed NAR1 and responsible colleague within two minutes. | If they struggle, improve the first dashboard task before adding more modules. |
| Can the team activate? | Record elapsed time from approval to invitation, first login and first assigned filing viewed. Separately count pending requests and invitations. | Identify whether intake, manual provisioning or the first screen causes delay. |
| Does it save work? | Compare manual follow-ups per completed filing and median minutes to review evidence with the baseline. Count duplicate reminders separately. | Expand only when effort falls, the reviewer trusts the record and no duplicate reminders occur. |
| Will a firm renew? | Ask the operator to run another case without help and the buyer to accept or decline a paid extension. Record the reason. | Prioritise repeat use and the purchase decision over raw demo visits. |

For the first cohort, use a manual scorecard with anonymous firm codes and counts. Keep names, messages and documents inside the approved workflow. If demand justifies funnel analytics, add explicit request intent and source fields with reviewed retention and access rules. Free-text labels are unsuitable for authoritative reporting.
