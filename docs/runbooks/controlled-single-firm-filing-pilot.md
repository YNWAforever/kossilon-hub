# Controlled single-firm filing pilot — draft plan

> **Draft only. No authority to activate.** This plan does not change production
> settings, enable automation, approve a provider, invite a firm, or authorize
> client contact. Every capability window described below requires separate,
> named, written approval. Until then, production remains on the paused
> `email-first-pilot` profile with all emergency pauses in force.

## Purpose

Prove one nominated annual-return filing can move from staff preparation through
approved communication, client intake, document review and handoff for **one firm**
with complete evidence and no unapproved side effects.

This is a controlled learning exercise, not a public launch. Passing it does not
authorize automatic reminder sweeps, broad messaging, a scanner rollout, live
payments or onboarding a second firm.

## Baseline at drafting

Recorded read-only on 25 December 2026. Re-capture and verify every value before
any future authorization; this snapshot is context, not approval or a promise
that the deployment remains unchanged.

- Production served merge `ade53ebf870d0863f1d7f7fa3e8e837a758c5372` with
  `environment=production` and `dataMode=production`.
- The schema ledger contained 89 entries, including migrations `0104` and `0105`.
  The merged scheduler run recorded all ten approved jobs as succeeded.
- `/api/capabilities` reported `email-first-pilot` with no outbound client
  channels, automatic reminder sweeps disabled, document intake disabled and
  document scan release disabled.
- All six emergency pauses were enabled. Email and document storage were
  configured; WhatsApp and the document scanner were not configured.
- Production had no upload intents. Fourteen document-analysis jobs were
  deferred as `awaiting-scan-verdict`, with no attempts consumed.

The older [controlled pilot release runbook](./controlled-pilot-release.md)
records its own historical release state and remains the source for the F1/F4B
gate model. Take a fresh baseline rather than copying a prior receipt.

## Preflight baseline — 25 December 2026

Refreshed read-only on 25 December 2026 after the 14:00 UTC scheduled tick.
This record does not authorize the pilot, change production controls, or satisfy
the authorization gates below. Re-capture every value immediately before any
future execution window.

| Item                      | Observed value                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Production and demo SHA   | `053175791c0369913da01f150dbe3e539972952e`                                                                                        |
| Attestation               | `vercel-git-and-build`                                                                                                            |
| Production identity       | `environment=production`, `dataMode=production`                                                                                   |
| Demo identity             | `dataMode=demo`                                                                                                                   |
| Control-state SHA-256     | `7df3ff7878accc0ffde01eecf5dd314b12f4c75140402f3cde14320941537d3f`                                                                |
| Operating profile         | valid `email-first-pilot`; no outbound client channels; automatic reminder sweeps off; document intake disabled; scan release off |
| Emergency pauses          | all six enabled: client links, staff invitations, client messaging, automatic reminders, document intake, document scan release   |
| Configured capabilities   | firm, database, auth, document storage, email, scheduler                                                                          |
| Unconfigured capabilities | WhatsApp and document scanner                                                                                                     |
| Health                    | HTTP 200; scheduler running, platform-verified, maintenance healthy                                                               |
| Last scheduled tick       | `2026-12-25T14:00:34.249Z` on `05317579`; 10 of 10 jobs succeeded                                                                 |
| Paused job outcomes       | reminder sweep, notification dispatch and document pipeline reported `policyBlocked`                                              |
| Schema ledger             | 89 entries, including `0104_upload_object_cleanup.sql` and `0105_document_maintenance_jobs.sql`                                   |
| Safety counters           | 0 active company reminders; 0 queued or processing outbox rows; 0 unknown deliveries; 0 upload intents; 0 scan jobs               |
| Outbox                    | 4 rows remain `cancelled` / `stale-superseded`                                                                                    |
| Document analysis         | 14 jobs remain `pending` / `awaiting-scan-verdict` with attempt count 0                                                           |
| Filing locks              | 0 completed cases without a lock; 0 open cases with a lock                                                                        |
| Rollback candidate        | previous READY production SHA `b3ff64bd9b8d6fad239ba9e0b92956979f0d7ddc`; read-only rehearsal passed with no alias switch         |
| Release checks            | main CI and post-deploy smoke for `05317579` succeeded                                                                            |
| Open alert                | ops-alert issue #244 remains open from 19 December 2026 and needs review before any execution window                              |

No client names, addresses, tokens, file contents or provider payloads are
recorded here.

## Remaining authorization gates

All five gates still require human input. The technical readings in the
refreshed baseline are evidence only and do not close a gate.

| Gate                                       | Status                      | Human input still required                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G0 — Plan adopted                          | Open                        | Plan review outcome and approval reference; named sponsor, release/control owner, operator, reviewer, incident/rollback owner, provider/storage and data protection/support contacts; protected evidence location; selected capability windows or explicit none.                                                                    |
| G1 — One-firm scope frozen                 | Open                        | Nomination of exactly one firm, company, return year and filing; company/requirement details; approved staff and client accounts; sender/recipients or out-of-scope decision; scanner scope or out-of-scope decision; observation window and data-boundary attestation.                                                             |
| G2 — Production baseline and control proof | Technical evidence captured | Release/control owner approval of the refreshed baseline and rollback target; rollback owner acceptance; nomination record link; ops-alert #244 disposition; named no-exception approval or exact temporary exception approvals with start/end and revert owner.                                                                    |
| G3 — Provider and recovery readiness       | Open                        | Approved sender/recipient and delivery reconciliation or out-of-scope decision; client link/invitation scope; upload storage, retention and checksum rules; scanner provider/validation or out-of-scope decision; isolated recovery target and owner where a document is in scope; approved access, retention and support contacts. |
| G4 — Time-boxed execution authorization    | Open                        | Written approval ID naming the firm, filing, people, authorized actions and capability windows, start/end times, stop/revert authority, rollback acknowledgement, privacy attestation, revocation/closure owner and required sign-offs.                                                                                             |

The pilot cannot start until G0–G4 are recorded. Automatic reminders, client
messaging, uploads and scan release stay paused.

## Scope

### In scope

- One nominated firm, one nominated annual-return company and one return year.
- One named primary operator and one named reviewer.
- Staff preparation of the filing and an auditable record of every state change.
- Only the capability windows separately listed and approved in the execution
  authorization.
- One filing journey from preparation through handoff, with exact IDs and
  outcomes captured in the protected operator record.
- Rollback verification and, when a document is accepted, isolated recovery
  verification of the matching database row and stored object.

### Out of scope

- Automatic reminder sweeps or reactivation of company reminders.
- Broad client messaging, WhatsApp, bulk actions or mass invitations.
- A second firm, additional companies or client tenants.
- Live card payments, pricing changes or automatic collection.
- Permanent scanner release, destructive retention or deletion, tenant
  offboarding, exports of client data or production environment changes.
- Any production migration, deploy or control change performed under this
  document.

Any scope expansion needs a new written decision. A successful step does not
implicitly widen the next one.

## Control envelope

The default answer is **off**. A named capability window may be requested only
for the smallest necessary period and must identify the exact setting, value,
operator, start/end time, approved recipient or file scope, and revert action.
Do not place secret values, mailbox addresses, file contents or raw tokens in
this repository.

| Control                            | Drafting baseline                                                     | Rule until separately approved                                                                               |
| ---------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Operating profile                  | `KOSSILON_OPERATING_PROFILE=email-first-pilot`                        | Do not switch to `standard` or an untested profile.                                                          |
| Automatic reminder sweeps          | `KOSSILON_PAUSE_AUTOMATIC_REMINDERS=1` and profile disabled           | Remain paused. No company reminder activation.                                                               |
| Outbound client messaging          | `KOSSILON_PAUSE_CLIENT_MESSAGING=1` and no outbound channels          | Remain paused. No provider send, including a test, without separate approval.                                |
| Client links and staff invitations | `KOSSILON_PAUSE_CLIENT_LINKS=1`, `KOSSILON_PAUSE_STAFF_INVITATIONS=1` | Remain paused unless a named single-link or invitation window is approved.                                   |
| Document intake                    | `KOSSILON_PAUSE_DOCUMENT_INTAKE=1` and profile disabled               | Remain paused unless an approved upload window exists. Accepted files remain quarantined.                    |
| Document scan release              | `KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE=1`; scanner unconfigured        | Remain paused. A missing scanner verdict cannot release a document.                                          |
| Live card payments                 | Disabled                                                              | Do not configure or use live payment credentials. Use the firm's separately approved manual process, if any. |
| Firm and data boundary             | One nominated firm                                                    | No second firm, other client data or cross-firm access. Keep personal data out of Git, tickets and chat.     |

The existing emergency pauses remain authoritative even if a feature profile
would otherwise allow an action. Clearing one pause does not widen another.
A temporary change must be recorded as a time-boxed exception with an explicit
revert owner; it must not be left in place after the exercise.

## Roles

Fill these in the protected operator record before requesting authorization.
Names and contact details belong there, not in this document or its commit.

| Role                      | Responsibility                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------- |
| Firm sponsor              | Nominates the firm, filing, business outcome and acceptable observation window.                     |
| Release / control owner   | Approves any temporary capability window, confirms baseline and owns restoration or rollback.       |
| Primary operator          | Prepares the filing, performs approved steps and captures timestamps, IDs and outcomes.             |
| Independent reviewer      | Reviews the evidence or document against the current version and records a clear decision.          |
| Incident / rollback owner | Can invoke emergency pauses or deployment rollback and owns stop/escalation communication.          |
| Provider / storage owner  | Supplies approved sender, recipient, scanner or storage evidence where that capability is in scope. |
| Data protection / support | Confirms retention, recovery target, approved access and support contact for the nominated firm.    |

The primary operator and reviewer should be distinct people where the workflow
permits separation. Any exception is recorded and approved before the exercise.

## Authorization gates

None of these gates is satisfied by this draft. Record an approval reference,
scope, owner and timestamp for each gate that applies.

### G0 — Plan adopted

- The draft is reviewed against the current production release and existing
  [release](./releases.md), [pilot launch](./pilot-launch.md) and
  [document quarantine](./document-quarantine.md) rules.
- The pilot sponsor, operators, reviewer, incident owner, rollback owner and
  evidence location are named in the protected operator record.
- The selected filing and the exact optional capability windows are listed.

### G1 — One-firm scope frozen

- Exactly one firm, company, return year and filing are nominated.
- The approved staff accounts, client account (if used), sender and recipients
  (if any), scanner scope (if any) and observation end time are recorded.
- No other firm, company or client is included. No real personal data is placed
  in Git or the evidence bundle.

### G2 — Production baseline and control proof

- Fresh `/api/version`, `/api/capabilities`, `/api/health`, deployment identity
  and schema-ledger evidence match the approved release.
- A compatible READY rollback deployment is recorded; a rollback rehearsal has
  been run without changing production traffic.
- All emergency pauses and the `email-first-pilot` scope are confirmed before
  the execution window. Any planned single-capability exception is written down
  with its exact revert action.
- There are no unresolved unknown sends, unexplained outbox rows, exhausted
  document jobs or stale scheduler readings.

### G3 — Provider and recovery readiness (when applicable)

- Any email step has an approved sender, recipient, message scope and a plan to
  reconcile one provider outcome. Unknown or duplicate outcomes stop the run.
- Any upload or scanning step has an approved storage path, retention rule,
  scanner provider or an explicit decision to remain quarantined/manual.
- If a real document will be accepted, the isolated database-and-object restore
  target is named and verified in advance.
- Capabilities not in scope remain unconfigured or paused and are recorded as
  such.

### G4 — Time-boxed execution authorization

- Separate written approval names the firm, filing, people, exact actions,
  capability windows, start time, end time and stop authority.
- The approval confirms that automatic reminders and broad client messaging
  remain off unless explicitly listed.
- The incident and rollback owners confirm they are reachable for the window.
- Production configuration is changed only by the release process, not by this
  plan and not by the named operator working alone.

## Authorization intake template

Copy this blank template into the approved protected operator record and fill it
there. Do not commit a completed copy to this repository or paste secrets,
recipient addresses, tokens, file contents or client-identifying data into Git,
tickets or chat. A blank required field, unchecked mandatory box, missing
approval reference or unexplained baseline difference leaves the corresponding
gate open. Mark a conditional item not applicable only with a named reason and
approval reference.

### Intake header

- Intake format version: `v1`
- Plan reviewed: `docs/runbooks/controlled-single-firm-filing-pilot.md` at commit `__________`
- Completed by: `__________`
- Completed at (UTC): `__________`
- Protected evidence location and access owner: `__________`
- Intake status: `[ ] Draft  [ ] Ready for review  [ ] Approved  [ ] Rejected`

### Gate summary

| Gate                               | Status (Open / Partial / Closed) | Approval or record reference | Reviewed by  | Reviewed at (UTC) |
| ---------------------------------- | -------------------------------- | ---------------------------- | ------------ | ----------------- |
| G0 — Plan adopted                  | `__________`                     | `__________`                 | `__________` | `__________`      |
| G1 — One-firm scope frozen         | `__________`                     | `__________`                 | `__________` | `__________`      |
| G2 — Baseline and control proof    | `__________`                     | `__________`                 | `__________` | `__________`      |
| G3 — Provider and recovery ready   | `__________`                     | `__________`                 | `__________` | `__________`      |
| G4 — Time-boxed execution approved | `__________`                     | `__________`                 | `__________` | `__________`      |

### G0 — Plan adopted

- Plan reviewer: `__________`
- Review timestamp (UTC): `__________`
- Review outcome and conditions: `__________`
- Rules reviewed: `[ ] releases.md  [ ] pilot-launch.md  [ ] document-quarantine.md`
- Pilot sponsor: `__________`
- Release / control owner: `__________`
- Primary operator: `__________`
- Independent reviewer: `__________`
- Incident / rollback owner: `__________`
- Provider / storage owner: `__________`
- Data protection / support contact: `__________`
- Protected evidence location confirmed: `[ ] Yes`
- Draft filing reference: `__________`
- Capability windows selected:
  - [ ] None
  - [ ] Client communication
  - [ ] Client link or staff invitation
  - [ ] Document upload
  - [ ] Scanner release
- Approval reference, approver and timestamp (UTC): `__________`
- G0 decision: `[ ] Closed  [ ] Open`

### G1 — One-firm scope frozen

- Firm legal/display name: `__________`
- `FIRM_ID` slug and workspace/tenant identifier: `__________`
- Company UUID and display name: `__________`
- Registration identifiers, protected record only: `__________`
- Annual-return case UUID and return year: `__________`
- Made-up date, filing due date and current status: `__________`
- Assigned company owner ID and team ID: `__________`
- Checklist requirement IDs, due dates and current states: `__________`
- Approved staff user IDs and roles: `__________`
- Primary operator user ID and role: `__________`
- Independent reviewer user ID and role: `__________`
- Reviewer separation exception, if any: `__________`
- Client account ID, or `[ ] Client access out of scope`: `__________`
- Sender and recipient references, or `[ ] Communication out of scope`: `__________`
- Scanner/provider scope, or `[ ] Scanning out of scope`: `__________`
- Observation start and end timestamps, time zone and checkpoints: `__________`
- Data boundary attestation: `[ ] Only the nominated firm, company, filing and approved accounts are included`
- Approval reference, approver and timestamp (UTC): `__________`
- G1 decision: `[ ] Closed  [ ] Open`

### G2 — Production baseline and control proof

- Baseline captured by and at (UTC): `__________`
- Production `/api/version`: SHA `__________`; environment `__________`;
  data mode `__________`; attestation `__________`; deployment ID `__________`
- Demo `/api/version`: SHA `__________`; data mode `__________`; attestation `__________`
- Control-state SHA-256: `__________`
- `/api/capabilities`: profile `__________`; validity `__________`;
  outbound channels `__________`; automatic sweeps `__________`;
  upload intake `__________`; scan release `__________`
- Emergency pause states: `__________`
- `/api/health`: HTTP status `__________`; `ok` `__________`; scheduler
  running/evidence/last tick `__________`; maintenance state `__________`
- Schema ledger: entry count `__________`; latest migration IDs `__________`
- Safety counters: active company reminders `__________`; queued/processing
  outbox `__________`; unknown deliveries `__________`; upload intents
  `__________`; unfinished/exhausted analysis jobs `__________`; unfinished scan
  jobs `__________`
- Known non-zero baseline rows and approved disposition: `__________`
- Ops-alert review: issue/reference `__________`; reviewer `__________`;
  disposition `__________`; evidence `__________`
- Rollback candidate deployment ID and SHA: `__________`
- Read-only rollback rehearsal time, result and reference: `__________`
- Rollback owner acceptance: `__________`

Repeat the block below for every planned temporary capability exception. Write
`none` and record a named no-exception approval if every control stays paused.

- Exact setting or variable: `__________`
- Capability and approved target/scope: `__________`
- Current value: `__________`
- Temporary value: `__________`
- Approval reference and approver: `__________`
- Start and end (UTC): `__________`
- Revert action and reverting owner: `__________`
- Restored at (UTC) and verification reference: `__________`

- Pre-window baseline check by and at (UTC): `__________`
- Observed control-state SHA-256: `__________`
- Observed hash matches approved baseline: `[ ] Yes  [ ] No — explanation and approval: __________`
- Immediate pre-window safety counter recheck reference: `__________`
- Approval reference, approver and timestamp (UTC): `__________`
- G2 decision: `[ ] Closed  [ ] Open`

### G3 — Provider and recovery readiness

Complete every applicable block. An out-of-scope selection needs the named
approver and reason from G0/G4.

#### Client communication

- Scope: `[ ] In scope  [ ] Out of scope — reason/approver: __________`
- Channel and mode (application or approved manual process): `__________`
- Approved sender identity/reference: `__________`
- Approved recipient references: `__________`
- Permitted message/link type and wording scope: `__________`
- Provider owner, send limit and suppression/quota check: `__________`
- Receipt reconciliation method and owner: `__________`
- Unknown/duplicate handling owner: `__________`
- Approval reference: `__________`

#### Client access and link/invitation

- Scope: `[ ] In scope  [ ] Out of scope — reason/approver: __________`
- Approved client account or invitation reference: `__________`
- Link/invitation type, single-use rule and expiry: `__________`
- Permitted company, return year and filing: `__________`
- Creation and revocation owner: `__________`
- Approval reference: `__________`

#### Upload and storage

- Scope: `[ ] In scope  [ ] Out of scope — reason/approver: __________`
- Approved bucket/namespace and storage owner: `__________`
- Authorized uploader reference: `__________`
- Target checklist requirement ID: `__________`
- Allowed content types, maximum bytes and checksum requirements: `__________`
- Quarantine retention, deletion and hold rule: `__________`
- Approval reference: `__________`

#### Scanner

- Scope: `[ ] In scope  [ ] Out of scope — reason/approver: __________`
- Approved provider identity and version: `__________`
- Processing region, terms and retention: `__________`
- Validation references for clean and rejected verdicts: `__________`
- Provider owner and failure/timeout stop response: `__________`
- Approval reference: `__________`

#### Isolated recovery

- Scope: `[ ] In scope  [ ] Not applicable — no document accepted, approver/reason: __________`
- Named isolated database target: `__________`
- Named isolated object-storage target: `__________`
- Source capture/archive reference: `__________`
- Isolated-target confirmation (`isolated: true`) and verifier: `__________`
- Recovery owner and checksum/version comparison method: `__________`
- Recovery evidence reference: `__________`

#### Data policy and out-of-scope attestations

- Retention duration, approved access and hold/disposal rule: `__________`
- Support contact and escalation reference: `__________`
- `[ ] Automatic reminder sweeps remain off`
- `[ ] Broad client messaging and WhatsApp remain off`
- `[ ] Live card payments remain off`
- `[ ] Second firm, other companies and unapproved clients remain excluded`
- `[ ] Production configuration changes are limited to the approved G2 exceptions`
- Approval reference, approver and timestamp (UTC): `__________`
- G3 decision: `[ ] Closed  [ ] Open`

### G4 — Time-boxed execution authorization

- Approval ID and issuing authority: `__________`
- Approval issued at (UTC) and expires at (UTC): `__________`
- Approved firm, company, filing and G1 record reference: `__________`
- Authorized people and role references: `__________`

Repeat the block below for each authorized action window.

- Step/action and capability gate: `__________`
- Named operator and required approver: `__________`
- Start and end (UTC): `__________`
- Exact capability/window approval reference: `__________`
- Stop/revert owner and escalation contact reference: `__________`

- Observation checkpoints and end time (UTC): `__________`
- Primary stop authority and backup: `__________`
- Emergency-pause invocation owner: `__________`
- Rollback owner, target deployment and acknowledgement: `__________`
- `[ ] Automatic reminder sweeps remain off`
- `[ ] Broad client messaging and WhatsApp remain off`
- `[ ] Live card payments remain off`
- `[ ] No second firm, other company, unapproved client or unlisted production change is authorized`
- `[ ] All evidence stays in the protected location; no secrets or personal data enter Git, tickets or chat`
- Revocation/closure owner, method and planned close time (UTC): `__________`

| Role                      | Named approver/reference | Decision (Approve / Reject) | Timestamp (UTC) | Approval reference |
| ------------------------- | ------------------------ | --------------------------- | --------------- | ------------------ |
| Firm sponsor              | `__________`             | `__________`                | `__________`    | `__________`       |
| Release / control owner   | `__________`             | `__________`                | `__________`    | `__________`       |
| Incident / rollback owner | `__________`             | `__________`                | `__________`    | `__________`       |
| Provider / storage owner  | `__________`             | `__________`                | `__________`    | `__________`       |
| Data protection / support | `__________`             | `__________`                | `__________`    | `__________`       |

- Approval reference, timestamp (UTC) and any conditions: `__________`
- G4 decision: `[ ] Closed  [ ] Open`

### Closure record

- Remaining conditions or follow-ups: `__________`
- Evidence bundle reference: `__________`
- Gate summary updated by and at (UTC): `__________`
- Final gate review outcome: `[ ] Pass  [ ] Revise  [ ] Stop`

## Execution plan

### 1. Preflight and freeze

Capture the live version, environment, data mode, operating profile, capability
summary, pause state, scheduler health, rollback target, ledger count and the
nomination record. Check the safety counters for active reminders, queued
customer messages, unresolved provider outcomes and document queues. Stop if
anything differs from the approved baseline or cannot be explained.

Record the exact company, return year, filing/case ID, checklist requirement
IDs, assigned owner, reviewer and due dates in the protected record.

### 2. Staff preparation

Working only within the nominated filing, confirm the checklist, parties,
deadlines and missing evidence. If the chosen scope includes a reminder, record
the intended single recipient and approval before any send. Leave automatic
sweeps and unrelated queues alone.

Before leaving this step, confirm that no unintended reminder, message, contact
change or file was created.

### 3. Approved client communication (conditional)

Only if a specific communication window is approved, send or expose one link to
the named recipient through the approved channel. Record the message/outbox ID,
sender, recipient authorization, timestamp and provider reference. Reconcile a
terminal outcome before continuing. Never retry an unknown send; pause and ask
the provider owner to investigate instead.

If no communication capability is approved, record the step as not in scope
and continue only with an approved manual handoff.

### 4. Client access and upload (conditional)

The invited client opens only the assigned filing. A single approved upload
must use the intended requirement, company and file. Record the upload-intent
and document/version IDs, byte count, SHA-256 and declared content type.
Confirm the file starts `quarantined` and cannot be downloaded or released
outside approved roles. Reject cross-company, mismatched-checksum or oversized
uploads.

If intake remains paused, record the step as skipped; do not describe a manual
copy as an application upload.

### 5. Scan and independent review (conditional)

Use only an approved scanner path. Verify the verdict is bound to the exact
current version, checksum and byte count. A clean result may make only that
version available to authorized staff; a rejected result remains isolated and
visible for investigation. A superseded or mismatched version cannot reuse an
earlier verdict.

The independent reviewer checks the version shown against the recorded
checksum and records approval or rejection with a reason. A stale-version
conflict must be resolved by reloading rather than forcing a decision.

### 6. Handoff and completion

Advance the filing only through allowed status transitions and required
evidence checks. Record the filing reference, handoff/completion action, actor
and timestamp. Confirm the case is not left with a contradictory completed/open
lock state and that no unrelated work item or notification was raised.

Where the chosen scope stops before completion, record the last completed step
and the explicit reason. Do not mark an unexercised filing complete.

### 7. Reconciliation, recovery and control restore

Reconcile every notification, provider reference, document verdict and staff
decision. Confirm no unapproved recipient, duplicate attempt, unexpected active
reminder, live charge or cross-firm visibility occurred.

When a document was accepted, restore its matching database record and stored
object into the approved isolated target and compare the SHA-256 and version
identity. When no document was accepted, mark recovery not applicable and do
not claim document recovery passed.

Close every temporary window, revoke temporary links/approvals, restore the
paused baseline and re-read `/api/capabilities` and `/api/health`. Capture the
final exit decision and any follow-up owner.

## Acceptance checklist

Mark each item `Pass`, `Fail`, or `N/A — not in approved scope`. `N/A` must be
agreed at authorization and never counts as evidence that a capability works.

### A. Authority and scope

- [ ] A1. Written approvals name one firm, one filing, the operator, reviewer,
      incident/rollback owner and observation window.
- [ ] A2. The scope states which conditional windows (communication, client
      link/invitation, upload, scanner release) are included or excluded.
- [ ] A3. Any production control or configuration change was approved through
      the release process and is not part of this draft or its repo commit.
- [ ] A4. No client names, addresses, tokens, file contents or other sensitive
      evidence were written to Git, tickets or chat.

### B. Baseline and safety controls

- [ ] B1. Production `/api/version` matches the approved SHA and trusted
      attestation; environment and data mode are production.
- [ ] B2. Before opening any window, `/api/capabilities` reports
      `email-first-pilot`, no unintended outbound channels, automatic reminders
      off, upload/scan capabilities in the approved paused state and all six
      emergency pauses enabled.
- [ ] B3. Zero active company reminders, zero queued customer messages, zero
      unknown provider outcomes and no unexplained outbox rows were recorded.
- [ ] B4. The scheduler is platform-verified and healthy, the schema ledger
      matches the build, and a recent scheduled run completed without failed
      jobs.
- [ ] B5. A compatible READY rollback deployment is recorded and the rollback
      rehearsal passes without switching production.
- [ ] B6. Every temporary capability exception has an exact start/end time,
      named owner, approved target and tested revert action.

### C. Filing journey evidence

- [ ] C1. The company, return year, filing ID, checklist requirement IDs, due
      dates, assigned owner and independent reviewer are recorded.
- [ ] C2. Staff preparation changed only the nominated filing and did not
      create an unapproved reminder, message, contact change or upload.
- [ ] C3. If communication is in scope: one approved recipient received one
      approved message/link; the outbox ID, provider reference and terminal
      delivery outcome are recorded and reconciled.
- [ ] C4. If client access is in scope: the named client opened only the
      assigned filing and no other company or firm data was visible.
- [ ] C5. If upload is in scope: the uploaded file matches its approved
      requirement, company, size, content type and SHA-256; it entered
      `quarantined` and was inaccessible outside authorized roles.
- [ ] C6. If scanning is in scope: the verdict names the exact current version,
      checksum and provider reference. Clean makes only that version available
      to authorized roles; rejected remains isolated; a replacement cannot
      inherit the old verdict.
- [ ] C7. The independent reviewer saw the current version and recorded an
      explicit decision; a stale-version attempt was refused.
- [ ] C8. Status changes followed allowed transitions, completion blockers held,
      and the final handoff/completion record has actor, time and filing
      reference.
- [ ] C9. No unapproved recipient, message, WhatsApp send, automatic reminder,
      live charge, bulk action, second firm or cross-firm access occurred.

### D. Reconciliation, recovery and closure

- [ ] D1. Every outbox row is terminal and reconciled; duplicate and unknown
      sends are zero. Any unknown outcome paused the exercise and was retained
      for investigation rather than retried.
- [ ] D2. Document queues have no exhausted unexpected failures; any deferred
      analysis remains safely pending without consuming attempts.
- [ ] D3. If a document was accepted, the isolated restore of its database row
      and stored object matches the recorded version, byte count and SHA-256.
- [ ] D4. If no document was accepted, record recovery as not applicable and do
      not mark file recovery accepted.
- [ ] D5. Every temporary capability window is closed, temporary links and
      approvals are revoked, and `/api/capabilities` confirms controls are
      restored to the paused baseline or stricter.
- [ ] D6. The protected evidence bundle is complete and contains no secrets,
      recipient addresses, message bodies or file contents.
- [ ] D7. The owner records Pass, Revise or Stop with reasons and an explicit
      next decision. No automatic expansion follows from this checklist alone.

## Stop conditions

Pause the exercise and notify the incident/rollback owner if any of these
occurs:

- An unexpected scheduled reminder, company activation, outbound message,
  provider attempt or unapproved recipient appears.
- `/api/version` or its attestation differs, `/api/health` fails, the scheduler
  is stale or failing, or the schema ledger is ahead, behind or diverged.
- A second firm, wrong company, wrong role or cross-firm data is visible.
- A document is released without a matching approved clean verdict, a
  quarantined/rejected file becomes downloadable, or a replacement inherits a
  stale verdict.
- A delivery result is unknown, duplicated or conflicts with provider evidence;
  do not retry it in the application.
- A live payment, trial charge, pricing change or unapproved configuration
  change appears.
- A rollback target or recovery check fails, an approval expires, or the
  named owner becomes unreachable.

Use the existing emergency pauses first, preserve rows, objects and logs, and
do not delete evidence or reset records. Roll back the application only through
[the release runbook](./releases.md) to a compatible deployment; keep additive
schema and audit history. Restarting after a stop requires a new written
authorization.

## Evidence register

Keep the detailed record in the approved protected operator location. Only a
sanitized, non-sensitive summary belongs in a repository release note.

| Evidence                        | Minimum content                                                                                   | Owner                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------- |
| Authorization                   | Gate references, scope, named roles, window and stop conditions                                   | Firm sponsor / control |
| Release baseline                | `/api/version`, deployment ID, ledger category/count, `/api/health`, `/api/capabilities` summary  | Control owner          |
| Filing identity                 | Firm/company/return-year/case IDs, checklist IDs, due dates and assigned roles                    | Primary operator       |
| Communication (if in scope)     | Approval ID, outbox ID, provider reference, terminal reconcile result; no body or address in Git  | Provider owner         |
| Document and scan (if in scope) | Version ID, checksum, size, quarantine state, scanner reference/verdict and reviewer decision     | Reviewer / storage     |
| Handoff                         | Allowed status transitions, actor/timestamp, handoff or filing reference                          | Primary operator       |
| Recovery and rollback           | Isolated restore result (when applicable), rollback rehearsal result and compatible deployment ID | Incident owner         |
| Closure                         | Control restoration proof, reconciled counts, stop/near-miss notes and final owner decision       | Control owner          |

## Exit decision

- **Pass:** every in-scope acceptance item passes; safety counters remain clean;
  no unauthorized event occurred; recovery and rollback evidence is complete
  where applicable; controls are restored. The owner may then consider a
  separate next step, not automatic expansion.
- **Revise:** the safety envelope held but a filing, usability or evidence gap
  remains. Keep the same narrow scope, assign an owner and re-approve any retry.
- **Stop:** any stop condition or unsafe outcome occurred. Contain, investigate,
  preserve evidence and require a fresh approval before any further exercise.

The pilot is not complete when the filing merely changes status. It is complete
only when the operator can reconcile what happened, prove the nominated firm's
data stayed within scope, and show that the system returned to the paused
baseline without unauthorized automation.

## Related runbooks

- [Controlled pilot release](./controlled-pilot-release.md)
- [Production shadow opening](./production-shadow-opening.md)
- [Pilot operations](./pilot-operations.md)
- [Pilot launch](./pilot-launch.md)
- [Workspace controls](./workspace-controls.md)
- [Document quarantine](./document-quarantine.md)
- [Backup and restore](./backup-restore.md)
- [Pilot integrations](./pilot-integrations.md)
- [SaaS readiness](../saas-readiness.md)
