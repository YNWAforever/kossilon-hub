# H4E operator approval packet — NOT YET APPROVED

Release candidate: `pilot-rc-2026-12-18`  
Frozen runtime commit: `941c2d30012ab4298adaad7198e384c4cf08db40`  
Runtime tree: `348b779be11437c9ea047616693720b6e725f595`  
Release evidence commit: `66cb24c8030c7fbeae87957a464ae8d7bd29afd3`  
Draft PR: #260  
Production baseline: `c6066af33729ed5dd2ec880a0cc6c4cae8196ebb`

This packet records the decisions needed before a real firm may be invited. It is prepared, not approved. Production remains untouched and all reminders remain paused.

## Decision 1 — Freeze and release candidate acceptance

Decision owner: release owner  
Status: **PENDING**

- [ ] Confirm `pilot-rc-2026-12-18` or the final tagged evidence head is the reviewed candidate.
- [ ] Confirm every source or migration change since the frozen runtime commit is absent; post-freeze changes may cover docs, evidence, approvals and runbooks only.
- [ ] Confirm the H4C release slices and the nine migrations `0089`–`0097` are accepted for review.
- [ ] Record the reviewed exact-head CI run and approve moving from draft preparation to a release decision.

Reviewed by: ********\_\_\_\_******** Date/time: ********\_\_\_\_********

## Decision 2 — Production shadow deployment

Decision owner: production release owner  
Status: **PENDING** — do not merge or deploy from this packet alone.

Scope requested: deploy the frozen candidate to production in shadow mode only, with no client invitations, no real firm activation, no live uploads released and no live external provider activity.

Required operating profile and pauses:

- `KOSSILON_OPERATING_PROFILE=email-first-pilot`
- `KOSSILON_EMAIL_STAGE=disabled`
- `KOSSILON_LIVE_EMAIL_STAGE=disabled`
- `KOSSILON_PAUSE_CLIENT_MESSAGING=1`
- `KOSSILON_PAUSE_AUTOMATIC_REMINDERS=1`
- `KOSSILON_PAUSE_CLIENT_LINKS=1`
- `KOSSILON_PAUSE_STAFF_INVITATIONS=1`
- `KOSSILON_PAUSE_DOCUMENT_INTAKE=1`
- `KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE=1`

- [ ] Approve a production shadow deployment window and named operator.
- [ ] Confirm no live Stripe/checkout, real client email, WhatsApp, scanner release or bulk invitation is enabled.
- [ ] Confirm the recorded rollback deployment ID in `2026-12-18-h4e-release-candidate.json` is the rollback target.
- [ ] Confirm the operator knows the emergency pause controls and who may invoke rollback.

Approved by: ********\_\_\_\_******** Date/time: ********\_\_\_\_********

## Decision 3 — Named design partner and authorized people

Decision owner: firm owner and Kossilon operator  
Status: **PENDING** — the first firm is not authorized by this packet.

| Field                               | Approved value |
| ----------------------------------- | -------------- |
| Legal firm name                     | [to be named]  |
| Workspace / firm identifier         | [to be named]  |
| Authorized primary staff account(s) | [to be named]  |
| Reviewer account                    | [to be named]  |
| Backup / deputy operator            | [to be named]  |
| Observation start and end           | [to be named]  |

- [ ] Exactly **one** nominated firm is authorized.
- [ ] The exercise uses a manual workflow only; no unattended automation is enabled.
- [ ] Staff and reviewer identities are verified and active before opening the exercise.
- [ ] The firm accepts the limited scope and understands it is a design-partner trial.

Approved by: ********\_\_\_\_******** Date/time: ********\_\_\_\_********

## Decision 4 — Workflow and data scope

Decision owner: operator and firm owner  
Status: **PENDING**

Recommended first scope: annual-return visibility, internal portfolio/follow-up work and management reporting for one firm, using email-coordinated/manual steps outside any automatic customer channel.

| Capability                                      | Proposed first-pilot treatment                                     | Decision             |
| ----------------------------------------------- | ------------------------------------------------------------------ | -------------------- |
| Automatic reminder sweeps                       | Disabled                                                           | Pending confirmation |
| System client messaging (email/WhatsApp/in-app) | Disabled                                                           | Pending confirmation |
| Client response links                           | Disabled by pause                                                  | Pending confirmation |
| Staff invitations                               | Disabled by pause                                                  | Pending confirmation |
| New document uploads                            | Rejected/disabled by pause; no commitment to accept files          | Pending confirmation |
| Document scan release                           | Disabled; any uploaded test evidence remains quarantined           | Pending confirmation |
| Live card payments / provider checkout          | Disabled                                                           | Pending confirmation |
| Commercial plans, invoices and collections      | Observe-only/manual internal records                               | Pending confirmation |
| Manual communication outside the app            | Allowed only by separately listed operators to approved recipients | Pending confirmation |

If the firm needs real document exchange, stop this packet and complete the scanner, privacy, retention and data-processing approval track first.

Scope approved by: ********\_\_\_\_******** Date/time: ********\_\_\_\_********

## Decision 5 — Policy, security and operations

Decision owner: accountable business owner  
Status: **PENDING**

| Gate                      | Required record                                                                                                           | State   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------- |
| Retention policy          | Approved retention periods, legal holds and deletion authority                                                            | Pending |
| Recovery targets          | Approved RPO/RTO and current database/storage restore evidence                                                            | Pending |
| Data processing           | Approved customer data, locations and subprocessors                                                                       | Pending |
| Incident owner            | Named accountable person and response contact                                                                             | Pending |
| Backup / on-call          | Named backup operator and escalation rota                                                                                 | Pending |
| External pager            | Approved operator-owned destination, credentials and rota, or explicitly not required for shadow and manual-only exercise | Pending |
| Support and service terms | Support commitment, response path, pricing and rollback obligations                                                       | Pending |
| Staff readiness           | Staff scorecard and sign-off for the approved manual workflow                                                             | Pending |
| Email sender              | Approved only if separately authorized; otherwise disabled and not required                                               | Pending |
| Scanner                   | Deferred because uploads stay paused/quarantined; explicitly acknowledge files are out of scope                           | Pending |

Policy approved by: ********\_\_\_\_******** Date/time: ********\_\_\_\_********

## Decision 6 — First-firm exercise authorization

Decision owner: business owner after shadow-opening evidence passes  
Status: **NOT REQUESTED YET**

This decision must be made separately after the production shadow deployment and its checks pass. It requires:

- [ ] Production shadow version, attestation, operating profile, pause flags, health and safety counters recorded.
- [ ] F1 pilot-release evidence passes for the same candidate.
- [ ] All decisions above are recorded with named people and times.
- [ ] An observation period, success measures and stop conditions are agreed with the firm.
- [ ] A separate explicit approval names the first firm and the permitted manual workflow.

First-firm exercise approved by: ********\_\_\_\_******** Date/time: ********\_\_\_\_********

## Stop conditions

Immediately pause and contact the named incident/rollback owner for any unexpected reminder, queued/outbound message, recipient/sender, firm visibility, database/scheduler failure, document release, live payment, untrusted version, or failed rollback check. Preserve audit evidence. Do not replay unknown sends, delete audit records or disable protection controls to recover service.

## Packet status

Prepared by H4E on 18 December 2026 as a blank approval record. No production shadow deployment, firm invitation, live provider, billing or reminder activation is authorized until this packet is completed and the separate decisions are recorded.
