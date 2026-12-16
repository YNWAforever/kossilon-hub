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
