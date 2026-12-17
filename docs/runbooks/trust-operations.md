# Trust Operations Runbook

This runbook covers the E8A operational trust controls in the **系統運作** screen and the emergency company-reminder pause. It applies to the application's own readings and database. It does not replace the scanner, backup or release runbooks linked below.

## Trust controls

The top **信任控制與即時警報** panel derives nine controls from the same staff-gated read as the existing Operations screen. A missing read remains **控制未知** and contributes to “需要跟進” until evidence returns. Manual maintenance runs never count as scheduled platform evidence.

| Control                    | Healthy evidence                                                                           | Warning or critical evidence                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Database schema            | Applied migrations match this build.                                                       | Missing/unreadable ledger is unknown. Behind, ahead or diverged structure is critical; stop writes and follow the approved release procedure. |
| Maintenance schedule       | A recent platform-verified scheduled run completed without failed passes.                  | `never-observed` is unknown. Partial/degraded is a warning. A recent failure or a stale verified schedule is critical.                        |
| Maintenance work integrity | No unknown outcomes and no expired claim leases.                                           | An unknown started result is critical. An expired claim is a warning. Never automatically replay an unknown result.                           |
| Backup capture             | Latest signed archive and inventory receipt is within the enrolled capture window.         | Failed or expired capture is critical.                                                                                                        |
| Database recovery          | An isolated drill matches the original archive and database inventory.                     | A mismatch, failure or expired drill is critical.                                                                                             |
| Private file recovery      | The same drill matches the original archive, file count and full storage inventory digest. | Missing bytes, mismatch or an expired drill is critical.                                                                                      |
| Document scans             | No exhausted failures; no aged due or backlog work; no active retry.                       | Any exhausted failed job is critical. Active retry or aged work is a warning.                                                                 |
| Document analysis          | Same queue rule as documents.                                                              | Same queue rule as documents.                                                                                                                 |
| Notification delivery      | Same queue rule for the notification outbox.                                               | Same queue rule for the notification outbox.                                                                                                  |

Queue thresholds are explicit in `src/features/trust/controls.ts`: a due item older than **15 minutes** warns, and a pending or processing backlog whose oldest unfinished row is older than **2 hours** warns. Retrying work warns while attempts remain. Exhausted failed work is critical immediately. A timestamp that cannot be read never passes silently.

The aggregate **公司自動提醒：緊急暫停控制** card shows four real counts: active companies, queued reminders not yet handed to a transport, rows that may already be in flight, and rows already cancelled by the pause rule. It contains no recipient addresses or message content.

`/api/health` remains the secret-free endpoint for a basic uptime monitor. It returns `503` when the latest scheduled candidate is stale or failed. The trust panel does not page anyone by itself: no external alert destination or paging policy is configured by the application.

## External paging probe

An operator may connect a separate uptime/on-call service to `GET /api/trust/alerts`. Supply its own random bearer value of at least 32 characters in the deployment secret `TRUST_ALERT_PROBE_SECRET`. Keep the value in the secret setting, never in URLs, Git, receipts or chat. Without a sufficiently long configured value the route returns `503 trust_probe_unconfigured` and does no database read. Missing or wrong bearer returns `401`, unsupported methods return `405`.

The response is `no-store` JSON with only `ok`, `level`, `checkedAt`, aggregate counts and an array of alerts containing `id`, `control`, `severity`, `title`, `owner` and `nextAction`. Internal free-form summaries, recipients, queue contents, SQL errors and secrets are omitted.

| Trust level                 | HTTP status | Body                                            | Intended monitor behavior                                                                                          |
| --------------------------- | ----------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `healthy`                   | 200         | `ok: true`                                      | Clear/resolved.                                                                                                    |
| `warning`                   | 200         | `ok: false`                                     | Notify the owning team using the external monitor's non-urgent route. This includes warnings and unknown controls. |
| `critical`                  | 503         | `ok: false`                                     | Page the service owner. The same condition remains until real evidence clears it.                                  |
| Unavailable or read failure | 503         | `{ "ok": false, "error": "trust-unavailable" }` | Treat as an unresolved monitoring failure, not healthy.                                                            |

The application makes **no outbound paging call** and sends **no email or WhatsApp**. The external monitor owns delivery, retries, escalation and on-call contact details. A monitoring secret alone does not prove the external route, paging rotation or runbook ownership is configured. The current deployment does not set this optional secret; automated tests exercise the handler without any external request.

## Emergency pause of company reminders

Use this control when automated customer reminders must stop immediately, such as a suspected wrong contact, wrong company data, unintended activation or delivery incident. The current project policy remains paused. Do not invoke the control against a live tenant as a test.

### Authority and confirmation

- Only an active Admin can see the action. The request derives the actor from the authenticated session and the server rechecks the current user, staff profile and Admin role inside the write transaction.
- The first button opens a confirmation dialog. The second button sends the typed confirmation `{ confirm: "pause-all" }`. Cancelling calls nothing.
- The server function is available only in live production mode. Test and demo modes cannot execute it.
- A failed request returns one generic message. It does not expose SQL errors, tokens, recipients or message content.

### Exact effect

The operation sets `companies.reminder_activation_id = null` for every currently active company. It relies on the existing 0087 `guard_company_reminders` trigger rather than duplicating cancellation SQL.

The trigger:

1. increments each company's `reminder_revision` and cancels unstarted scheduled customer reminders, setting status `cancelled` with `last_error_code='company_reminders_paused'`;
2. applies only to the six annual-return and service-subscription reminder types approved in 0087;
3. skips redacted rows and any row with `dispatch_started_attempt` already recorded.

The action also writes one `company_reminders_paused` timeline event per paused company with actor, scope `global_kill_switch`, that company's unstarted reminders cancelled by this action and that company's possibly in-flight reminders left untouched.

It does **not** send email or WhatsApp, edit primary or secondary contacts, change scanner configuration, stop unrelated maintenance jobs, erase evidence, or recall a message already handed to a provider. It is idempotent: repeating it pauses zero additional companies and creates no duplicate timeline events.

### Reading the result

| Result field                    | Meaning                                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pausedCompanies`               | Companies whose activation was cleared in this transaction.                                                                                                           |
| `cancelledQueuedReminders`      | Unstarted rows newly cancelled by the 0087 trigger in this transaction.                                                                                               |
| `inFlightRemindersNotCancelled` | Active-company reminder rows that already had a dispatch-started marker. The provider may have accepted them. They are deliberately left untouched for investigation. |

If the in-flight count is above zero, inspect provider delivery evidence and reconcile manually. Do not blindly resend. After containment, verify the trust card shows zero active companies for a fully paused tenant, inspect failed queues, confirm no new outbox rows appear, and record the incident and approval to resume. Reactivation remains per company and per explicit approved preview; never bulk-reactivate.

## Automated drill

The safety action is exercised only on a disposable migrated database with fictional rows:

```powershell
# With TEST_DATABASE_URL pointing to a fresh disposable, loopback-only migrated database:
npm.cmd run test -- --project db src/features/trust/repository.integration.test.ts
```

The test confirms Staff, Manager and mismatched Admin identities are refused. It seeds unstarted pending, retry and claimed reminder rows, an in-flight row, a manual staff alert and an exhausted failure. After the Admin action it verifies the trigger cancelled exactly the unstarted scheduled reminders, preserved unrelated/in-flight rows, incremented revisions, wrote per-company audit events, made a repeat call idempotent, and left no recipient address in the audit metadata. The isolated transaction rolls back and the disposable container is removed by the operator runner.

## Related operating procedures

- Follow [backup and restore](./backup-restore.md) for approved drills and [workspace controls](./workspace-controls.md) for the signed receipt contract, enrollment and Admin review procedures. Local operator receipts cannot establish hosted recovery status.
- **Pilot launch**: follow [pilot-launch.md](./pilot-launch.md) for the release evidence gate, signed recovery producer, guided firm import, Client Request Centre and Pilot Scorecard.
- **Releases and rollback**: follow [releases.md](./releases.md) and the relevant migration runbook. A schema divergence alert means stop writes and reconcile through the approved release process. Do not edit migration history or run a generic migration against a divergent production ledger.
- **Document scanning**: follow [document-quarantine.md](./document-quarantine.md) and [the E7 staging implementation](../../tools/hosted-scanner/README.md). E7 validates an isolated staging endpoint only. Real-client documents and production provider terms remain separate approvals. A queued scan alert may be expected while no production provider is configured; it still blocks release rather than clearing itself.
- **Reminder activation policy**: per-company activation starts paused and resumes paused after a primary contact change. The emergency control in this runbook is a global containment action and never authorizes automatic reactivation.
- **Secret rotation and provider rollback**: keep staging-only scanner token, cron secret and automation bypass values in approved secret stores with operator-encrypted local copies. Revoke temporary bypass credentials after use and check the project has none left. Rotate a provider key by deploying a new scoped secret, verifying, then revoking the old key. Do not print values in commands or evidence.

## Known scope limits

The application accepts signed observations from an enrolled backup producer. Backup capture and recovery drills run outside the app. An external pager still requires an operator-owned destination, credentials and escalation rota. Tenant controls cover scoped portfolio exports, outbox preservation and review requests. External holds, destructive offboarding and any release decision remain separate owner operations.
