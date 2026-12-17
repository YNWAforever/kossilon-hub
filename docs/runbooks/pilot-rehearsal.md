# F4B protected rehearsal

For the separate G2 internal live-email readiness lane, see [pilot-live-email.md](./pilot-live-email.md). G2 does not widen F4B simulation or customer notification delivery.

Use a protected, cron-free preview, preverified fictional staff identities and `.invalid` addresses. Omit live delivery credentials. Keep all automatic reminders paused. Leave production and client contacts untouched.

The server requires `VERCEL_ENV=preview`, `KOSSILON_OPERATING_PROFILE=email-first-pilot` and a workspace enrolled under [workspace controls](./workspace-controls.md). It checks the database, branch, firm, authentication issuer and storage scope. A missing or mismatched binding or missing migration `0093_pilot_activation_controls.sql` blocks the new controls.

Migration 0093 is optional for existing application writes. It adds three tables without modifying contacts, reminders or messages. Review application role permissions separately before a hosted rehearsal. The application needs reads and inserts on the new tables, plus updates on approvals and invitations. No public access is granted.

## Approve a simulation

1. Set `KOSSILON_EMAIL_STAGE` and supply `KOSSILON_SIMULATION_FROM` with a test sender such as `pilot@example.invalid`. Missing or unknown stages disable the simulator. A stage supplied outside the pilot profile locks sensitive operations.
2. In `/pilot`, a current Admin chooses a distinct active staff owner, stage ceiling and validity of 1–24 hours. Each provider or recipient scenario needs one to five `.invalid` addresses. The server derives the sender fingerprint and workspace scope.
3. Run a simulation against the displayed approval. The lower of the configured and approved stages applies. The server rechecks staff access revisions, expiry, pauses and sender identity. A replacement retires the previous approval. A revoked or expired approval cannot restore an earlier grant.
4. Verify the history, zero actual sends, unchanged outbox, unchanged contacts and paused reminders. Revoke the approval and verify its ID cannot run again.

| Stage               | Effect                                                   |
| ------------------- | -------------------------------------------------------- |
| `disabled`          | No simulation                                            |
| `simulated`         | One fixed fictional recipient                            |
| `isolated_provider` | One simulated message to the first approved test address |
| `pilot_recipients`  | One simulated message per distinct approved test address |

All scenarios use the in-process simulated transport. Each approval covers ten simulated messages in total. A batch that would exceed the limit is refused in full. The separate history records the actor, approval, stage, count and time. It excludes addresses, message bodies and provider IDs. These records cannot serve as evidence of real delivery.

## Manage staff access

An Admin issues a code for an existing verified test identity. The panel uses a 24-hour lifetime. Only a hash is stored. The raw code is shown once. Keep it out of URLs, logs, tickets and screenshots. If lost, revoke the invitation and issue another. Staff and Managers require an active team.

The invited user signs in first and enters the code on the sign-in screen. The server accepts only the code from the browser and requires the matching verified email and user ID from the same authenticated session. It locks the invitation, rechecks inviter access and the team, refuses existing staff or client identities, then records a staff link and an access event in one transaction.

Use the existing staff handover and disable controls for offboarding. Application access stops on disable. Re-enabling an account requires a session created after reactivation. The identity administrator retains responsibility for provider accounts, email verification, session revocation at the provider and account deletion.

## Independent emergency stops

Use `1` to pause. Unset, blank, `0`, `false`, `off` or `no` clears that individual override. Other nonblank values pause the feature. Clearing an override cannot widen the operating profile. Check the effective profile and `emergencyPauses` on `/api/capabilities`.

| Runtime setting                        | Effect                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `KOSSILON_PAUSE_CLIENT_MESSAGING`      | Block outbound enqueue, dispatch, the app's email webhook and new simulations or approvals.                          |
| `KOSSILON_PAUSE_AUTOMATIC_REMINDERS`   | Refuse company activation, automatic queueing, scheduled sweeps, claims and dispatch starts for scheduled reminders. |
| `KOSSILON_PAUSE_CLIENT_LINKS`          | Block link creation, public reading and reply submission.                                                            |
| `KOSSILON_PAUSE_STAFF_INVITATIONS`     | Block invitation creation and acceptance.                                                                            |
| `KOSSILON_PAUSE_DOCUMENT_INTAKE`       | Refuse upload intent creation and finalisation.                                                                      |
| `KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE` | Block starting staff and scheduled scan work.                                                                        |

Environment changes take effect when the running instance receives them. An immutable preview may require replacement. Pausing preserves pending records and cannot recall an operation already in flight. To stop individual approvals, invitations or links immediately, use their revocation actions. These remain available during a pause. The Operations emergency pause handles company reminders.

## Release status

The `/pilot` page renders a release-status panel above the simulation controls. It reads the running deployment's attested version, the installed migration record, the effective simulation stage, emergency-control state and live counts of active company reminders and customer outbox rows. Unknown or conflicting versions and non-zero safety counters are displayed as items requiring attention.

The operator-gate section always distinguishes the F4B simulation scope from real email delivery, production rollout and document scan release. Those three capabilities remain outside this preview authorization and require separate approval. The panel reports runtime state. It does not replace the external hosted-acceptance evidence, migration rehearsal or F1 release assessment.

## Automated checks

Use a migrated and seeded disposable loopback PostgreSQL database. The tests use transaction-local fictional workspace bindings and roll back their fixtures.

```powershell
npm.cmd run test -- --project unit src/features/pilot src/features/identity src/features/runtime/operating-profile.test.ts
npm.cmd run test -- --project db src/features/pilot/controls.integration.test.ts
```
