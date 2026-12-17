# G2 internal live-email readiness

G2 adds one narrow live-email lane for protected staging. It sends a fixed internal readiness message through Resend to one explicitly allowlisted internal address. It is separate from customer notifications, company reminders, Neon Auth sign-in email and every company contact record. Keep PR #260 in draft and automations paused.

## Required protected staging settings

Configure these only in the custom preview environment. Supply the API key through Vercel's sensitive environment-variable settings. Never put it in chat, Git, evidence, screenshots or command output.

| Name                             | Value                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `KOSSILON_LIVE_EMAIL_STAGE`      | `internal`                                                                                                                                                                                                                     |
| `KOSSILON_LIVE_EMAIL_API_KEY`    | A dedicated staging-scoped Resend key with sending access and permission to retrieve an email's delivery status. Status readback requires an appropriate full-access staging key. Never reuse or expose a production key here. |
| `KOSSILON_LIVE_EMAIL_FROM`       | A plain verified sender address such as `noreply@example.test`                                                                                                                                                                 |
| `KOSSILON_LIVE_EMAIL_RECIPIENTS` | One to five comma-separated approved internal mailboxes                                                                                                                                                                        |
| `KOSSILON_LIVE_EMAIL_REPLY_TO`   | One of the approved internal mailboxes above                                                                                                                                                                                   |

The `RESEND_API_KEY` and `EMAIL_FROM` names belong to other application paths. G2 deliberately reads only the `KOSSILON_LIVE_EMAIL_*` names. Do not copy a production key or change production bindings for a staging exercise.

Confirm the sender domain, SPF, DKIM and DMARC with the provider or DNS records before enabling the stage. Tests use reserved example addresses. Use only operator-approved addresses in staging. Replies go directly to an internal mailbox outside the application.

For a readiness check without delivery, leave the provider settings absent, set `KOSSILON_LIVE_EMAIL_STAGE=disabled` and keep `KOSSILON_PAUSE_CLIENT_MESSAGING=1` and `KOSSILON_PAUSE_AUTOMATIC_REMINDERS=1`. Expect **未啟用** on `/pilot`, no approval form and no send action. If there is no other eligible staff member, the panel explains the missing owner. Do not reactivate an offboarded account to clear this check.

## Safety rules

- Requires `VERCEL_ENV=preview`, the verified E5F/F4B workspace binding, migration `0094_pilot_live_email_readiness.sql`, the `email-first-pilot` profile and the explicit `internal` stage.
- Rechecks the current Admin, approver revision and separate accountable staff owner's active revision.
- Accepts only an address present in `KOSSILON_LIVE_EMAIL_RECIPIENTS`. Approval payloads cannot add arbitrary recipients or customer addresses.
- `.invalid` mock addresses cannot enter the live lane. F4B simulation remains separate.
- Four separate tables store approvals, messages, events and suppressions. G2 does not use the customer outbox, company contacts or reminder workflow.
- `KOSSILON_PAUSE_CLIENT_MESSAGING` disables approval and sending. Revocation of pending approvals remains available. Keep automatic reminders paused throughout any internal exercise.
- One approval permits at most one provider submission and expires within 24 hours. Five provider attempts are permitted per workspace in a rolling 24 hours. Failed, uncertain and uncertain-before-result reservations count toward the quota.
- The message is fixed internal readiness content with a message UUID reference. No company, client, filing deadline, contact or reminder body is included.
- The transport checks the recipient and `reply_to` against the approved list and refuses redirects. A change to the key, sender or reply-to invalidates a pending approval. Reconcile outstanding receipts before rotating these settings.

## Administrator journey

1. Sign in as a verified Admin on the protected preview and open `/pilot`. The **內部實郵準備** panel shows the sender, reply-to mailbox, approved recipients, quota and any suppression entries. It never displays the API key.
2. Select an allowlisted internal recipient and a distinct active staff owner. Choose an expiry of 1 to 24 hours and record approval. Replacing an approval revokes the prior open approval.
3. Choose **發送內部測試**. The server reserves a durable `sending` row and consumes the approval, rechecks revisions, expiry, recipient, suppression, quota and emergency pauses immediately before the provider call, then sends one request using a deterministic provider idempotency key.
4. The provider's message ID is stored. A repeated send request for that approval returns the existing record and makes no second provider call. Timeouts, server errors and missing or unusable provider IDs produce an `uncertain` result with no automatic retry.
5. After delivery, choose **核對送達**. The server uses the provider's `last_event` only when the response ID matches the stored message ID. A missing or mismatched ID leaves the receipt and suppression list unchanged.
6. A bounce, complaint or provider suppression adds the address to the suppression list. New approvals for a suppressed address are refused.

## Stop and failure handling

- Revoking an approval blocks reservations. A revocation that lands before the final pre-provider transaction also cancels the reserved send.
- An already in-flight provider request cannot be recalled. Revoke the approval and use the provider dashboard for any urgent incident response.
- `sending` means the provider might have accepted a request whose result was not recorded. Do not retry. Use the stored approval and provider dashboard to reconcile.
- `uncertain` means no provider message ID was recorded. Do not edit the row to retry. Revoke the approval and investigate with the provider before creating a new approval.
- `unavailable` during receipt reconciliation means no provider status was recorded. It is safe to reconcile again because event writes are idempotent.
- A failed or uncertain provider attempt still counts toward the rolling quota.

## Automated verification

```powershell
npm.cmd run test -- --project unit src/features/pilot/live-email.test.ts src/features/pilot/live-email-panel.test.tsx
npm.cmd run test -- --project db src/features/pilot/live-email.integration.test.ts
```

The unit contracts use loopback mocks and never call Resend. The PostgreSQL integration suite uses fictional internal fixtures, mocked provider responses and transaction rollback. It verifies one-recipient payloads, explicit reply-to, idempotency, zero retry after uncertain outcomes, pause/revocation enforcement, owner revision drift, provider-key drift, suppression after bounce/complaint, quota and untouched contacts, outbox and reminders.

## Hosted readiness evidence still required

A real staging-only Resend credential and the operator's approved internal addresses are required before the live-delivery step can run. Record, with addresses redacted if desired:

1. deployed commit and trusted attestation
2. provider identity and verified sending-domain evidence (Resend domain status plus SPF, DKIM and DMARC)
3. sanitized capability output showing live credentials only in `KOSSILON_LIVE_EMAIL_*`, with no customer email or WhatsApp widening
4. approval ID, recipient allowlist membership and revision checks
5. one provider message ID and accepted receipt
6. final delivery reconciliation to `delivered`, duplicate-send refusal and zero client outbox/contact changes
7. post-run revocation, secret removal if temporary, and restored protection

Do not claim the live-delivery step from mocked tests alone.

## G2B controlled internal delivery

G2B is one supervised internal delivery exercise. It is not the first client reminder. Keep `EMAIL_FIRST_PILOT_PROFILE` and `KOSSILON_PAUSE_AUTOMATIC_REMINDERS=1` throughout. Never set `KOSSILON_OPERATING_PROFILE=standard`, create a company contact, activate a company reminder or point the exercise at production.

The **G2B 準備檢查** box in `/pilot` lists blockers without showing the API key. Once the five settings parse, the protected Admin can see the sender, reply-to and allowlisted internal recipients there for review. `preflight.unresolvedSends` counts `sending` and `uncertain` rows. While either exists, the repository refuses new approvals and new provider attempts. A repeated request for the same approval returns its existing record without contacting Resend.

### Before arming the lane

1. Keep Alpha and production separate. The approved rehearsal target is the existing protected Alpha preview only. No production binding, production contact or real client mailbox enters this exercise.
2. Arrange operator-owned inputs outside this repository: a dedicated staging Resend key allowed to send and read delivery status, a verified sender domain with SPF, DKIM and DMARC evidence, one explicitly approved internal recipient, a reply-to in that same allowlist, and a separate active staff owner. Never paste any of these values into chat, commits, screenshots or evidence. Do not reactivate the offboarded G1 test account to create an owner.
3. Confirm the remaining budget (`quota.remaining` greater than zero) and that the chosen recipient is absent from `suppressions`. Do not exercise with an address that has previously bounced or complained.
4. Configure only the five `KOSSILON_LIVE_EMAIL_*` variables in Alpha's `e5f-staging` sensitive settings. Set `KOSSILON_LIVE_EMAIL_STAGE=internal` while keeping `KOSSILON_PAUSE_CLIENT_MESSAGING=1` and `KOSSILON_PAUSE_AUTOMATIC_REMINDERS=1` during this configuration review. The lane stays locked while the messaging pause is on.
5. Deploy or verify the reviewed draft head in the protected preview with no cron, alias or production target. Check `/api/version` matches that revision and anonymous requests still redirect to Vercel sign-in. Confirm `/api/capabilities` reports no `email` or `whatsapp` capability unless another approved pilot capability explicitly exists.
6. As the staging Admin, open `/pilot`. With messaging still paused, confirm the sender, reply-to and internal allowlist parse and match the approved inputs, with no send action offered. Remaining blockers must be only the expected messaging pause or an operator-fixable eligibility item such as the second owner, an unresolved send or quota. If the addresses are wrong or any unexpected blocker remains, stop before arming.
7. Clear only `KOSSILON_PAUSE_CLIENT_MESSAGING` for the exercise window and keep `KOSSILON_PAUSE_AUTOMATIC_REMINDERS=1`. The email-first pilot still prevents customer outbox dispatch, app magic-link sends and automatic reminders, and the G2 lane remains the only live provider path. Refresh `/pilot`; the G2B box must say the preflight passed. Restore the messaging pause immediately after the run.

### One-run acceptance

1. Record the pre-state counts for the four G2 tables, `company_contacts`, `notification_outbox` and companies with an active reminder.
2. Approve one allowlisted internal recipient for no more than one hour, naming a distinct active staff owner. Record only the approval UUID in the evidence.
3. Send once. Record the internal message UUID, one provider message ID, the accepted event and any sanitized provider status. Do not record the API key or message body in logs.
4. Ask the approved internal mailbox holder to confirm receipt if feasible, and click **核對送達** until the receipt is `delivered`. A repeat send or a paused/revoked approval must make no additional provider call. A redirect, missing/mismatched provider ID, timeout or uncertain outcome stops the exercise: do not retry it in the app.
5. Confirm client contacts, customer outbox rows and active company reminders are unchanged (zero in the current Alpha staging fixtures). A successful run may add only rows in the four G2 tables and its maintenance evidence.
6. Shut down immediately: set `KOSSILON_LIVE_EMAIL_STAGE=disabled`, restore `KOSSILON_PAUSE_CLIENT_MESSAGING=1` and `KOSSILON_PAUSE_AUTOMATIC_REMINDERS=1`, revoke any open approval and remove a temporary key from Vercel. Confirm `/pilot` returns to **未啟用**, with no approval or send controls.

### Evidence to retain

| Item                         | Required evidence                                                                            |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| Revision and target          | Draft PR head, protected deployment ID, `/api/version` SHA and custom environment ID         |
| Secret-free capability check | Profile, both pauses, no `email`/`whatsapp` capability or widened channel scope              |
| G2B preflight                | Passed check with blockers empty before arming                                               |
| Approval                     | Approval UUID, allowlisted recipient membership, distinct active owner and expiry            |
| Provider outcome             | Exactly one provider message ID, accepted/delivered status and reconciliation result         |
| Negative checks              | Duplicate-send refusal, pause stop, revocation stop, unresolved-send block                   |
| Safety counts                | Four G2 tables plus contacts, customer outbox and active reminders before and after          |
| Shutdown                     | Disabled stage, restored pauses, cleared temporary key, revoked access, anonymous protection |

The current Alpha staging state is intentionally disabled and lacks the approved staging credential, sender/recipient allowlist and second active staff owner. It is prepared for G2B but not authorized to send until an operator supplies those inputs and reviews the blocked preflight.
