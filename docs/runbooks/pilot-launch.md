# Design-partner pilot launch

This runbook turns the F1 assurance gate, F2 onboarding tools and F3 scorecard into a controlled launch. It prepares and records a pilot. It does not merge a branch, deploy production, contact a client, configure a provider or activate reminders.

## Release order and stop conditions

1. Review the draft release in small batches: E8A trust operations, guided import, Client Request Centre and Pilot Scorecard. Re-run CI on the exact candidate commit.
2. Rehearse migrations `0089_tenant_trust.sql`, `0090_guided_firm_migration.sql`, `0091_client_response_requests.sql` and `0092_pilot_scorecard.sql` on an isolated PostgreSQL 18 target. Update the historical-ledger package separately under [releases.md](./releases.md). Do not use the ordinary migrator against a divergent production ledger.
3. Confirm that the target runs the reviewed commit, exposes current schema, has no active company reminders or queued customer reminders, and has a current deployment rollback target.
4. Complete every F1 evidence field below. Keep the pilot stopped if any gate is blocked.

The local `db:migrate` path may add the new optional migrations while an older build continues serving. The features remain disabled until the tables exist and an active Admin uses them. Do not enable a real client send, document upload, billing change or production rollout from this runbook alone.

## F1 evidence and recovery producer

Create an evidence JSON with only reviewed values and run:

```powershell
npm.cmd run assess:pilot-release -- path/to/evidence.json
```

The command exits `0` only when every check passes and `1` for blocked gates. Its sections are:

- `commit`: `expectedSha`, `deployedSha`, `deployedAttestation`, `ciHeadSha` and `ciConclusion`. `deployedAttestation` is copied from the target's `/api/version`. Only `vercel-git`, `build-embedded` and `vercel-git-and-build` satisfy the gate. `missing` and `conflict` block release.
- `schema`: `requiredMigration` equal to `0089_tenant_trust.sql`, `applied` and `isolatedRehearsalPassed`.
- `recovery`: current and passed values for capture, database restore and storage restore.
- `providers`: approved/verified email, approved pager destination/credential/rota, document upload state and scanner state. When uploads remain disabled, `quarantinedUntilScannerApproved` must be true. `documentUploadsEnabled` must agree with the operating profile's `allows.documentScanRelease`.
- `policy`: approved retention, recovery targets, data processing and a named incident owner.
- `operations`: zero active company reminders and zero queued customer reminders.
- `operatingProfile`: the `operatingProfile` object returned by `/api/capabilities`.

The evidence file is an operator assertion. The evaluator never supplies its own values. A missing or malformed section blocks the release.

### Runtime commit attestation

`/api/version` reports how it established the commit in `attestation`.

- Vercel Git builds use the platform-provided `VERCEL_GIT_COMMIT_SHA`.
- Other trusted release jobs supply the full reviewed commit as a **build-time** value. The build rejects a malformed value or one that conflicts with the platform commit, and embeds the verified value into the server artifact:

```powershell
$env:KOSSILON_BUILD_COMMIT_SHA=(git rev-parse HEAD)
npm.cmd run build
```

- The runtime never reads `KOSSILON_BUILD_COMMIT_SHA` from its environment. Changing a runtime variable cannot rewrite the embedded value.
- If both platform and embedded values exist and disagree, `/api/version` reports `sha: "unknown"` and `attestation: "conflict"`. If neither exists it reports `unknown` / `missing`. Both block F1.

The build process still has to be trusted to set the variable only after checking out the reviewed commit. Embedding the value prevents a later runtime environment typo or override from changing the reported identity. It does not replace source review or deployment authorization.

### Operating profile

`KOSSILON_OPERATING_PROFILE` is an explicit deployment policy read from the server environment. `/api/capabilities` reports it as `operatingProfile`. Unset or blank preserves the existing `standard` behaviour. A present value must be `standard` or `email-first-pilot`; any other value returns `id: "locked"`, `valid: false` and never reflects the supplied value.

Set `KOSSILON_OPERATING_PROFILE=email-first-pilot` for the initial design-partner pilot. This profile is enforced in the application runtime, not only in evidence:

- The `email` channel is the maximum scope. [F4B](./pilot-rehearsal.md) limits it to a separate simulator. The pilot refuses customer outbox inserts, claims and dispatch starts, including previously queued emails. Manual dispatch reports zero claims. The app's magic-link delivery webhook also refuses email. WhatsApp navigation stays hidden even with configured bindings.
- Automatic annual-return and service-subscription reminder sweeps are skipped and automatic reminder rows are refused before a database write. Manual follow-up types remain distinguishable. The database activation state and F1 operations counts still apply independently.
- New document upload intents and finalized bytes may enter **quarantine only**. Staff scans and scheduled document-pipeline scans are refused, so this profile cannot release newly uploaded bytes. Existing verified documents are governed by their recorded scan lineage. A separate future approved profile is required before scanner release can be enabled.

The pilot profile is an email-only scope with automation paused and new documents held in quarantine. It does not assert that a provider is approved or reachable, and it does not replace the provider evidence fields above. An invalid profile locks the controls listed here instead of falling back to standard.

F1 accepts only `id: "email-first-pilot"`, `valid: true` with email as the sole outbound channel, automatic sweeps disabled, document intake set to `quarantine-only`, and scan release disabled. Evidence that claims uploads are enabled while the profile forbids release is blocked as a conflict.

After a backup job has produced real evidence for an enrolled workspace, prepare a receipt without submitting it:

```powershell
node --experimental-strip-types tools/recovery-producer/main.ts path/to/evidence.json
```

For a restore, the worker must explicitly supply `isolated: true` after verifying the identity of the separate recovery target. Missing or false isolation evidence stops the producer before signing. Follow the [recovery receipt contract](./workspace-controls.md#send-a-receipt) for partial results and the original capture ID.

Review the resulting receipt, then submit it with a dedicated `TRUST_RECOVERY_SECRET` and `TRUST_RECOVERY_ENDPOINT` held in the approved secret store:

```powershell
node --experimental-strip-types tools/recovery-producer/main.ts path/to/evidence.json --submit
```

The producer validates the timestamp and evidence shape, signs the exact transmitted JSON with HMAC-SHA256 and refuses redirects. It never prints the secret or endpoint. `201` means recorded, including a recorded failed capture. A non-201 result is not recorded. The approved backup job must confirm that the supplied scope belongs to the enrolled workspace and must verify the capture and isolated-restore evidence before invoking the adapter. The producer does not query the target database identity, create backups, inspect restored tables or list private objects by itself. Those values must come from the approved backup and isolated-restore workers.

## F2 guided firm migration

Use **月表匯入 → 引導公司匯入** with a fictional worksheet first. The single sheet has columns `CR`, `BR`, `CompanyName`, `IncorporationDate`, `BasisDate`, `RegisteredOffice`, `CompanySecretary`, `OwnerEmail`, `ReturnYear`, `MadeUpDate`, `FilingDueDate`.

- Headers may be reordered. Every value must be text and dates use `YYYY-MM-DD`.
- The filing columns are optional together. When supplied, they must match the basis date, its calendar year and the 42-day filing deadline.
- The responsible owner is an existing active Admin, Manager or Staff account. The imported company takes that owner's team.
- Preview reports duplicate identifiers, existing companies, invalid dates or text, and missing or ambiguous owners. Existing companies are never updated.
- Apply is atomic and records an import receipt. Imported companies begin with reminders paused and no contacts or outbox rows. Re-preview after any partial selection or stale result.

## F2 Client Request Centre

In **試行控制中心 → 客戶回覆連結**, an active Admin can create a details-confirmation or deadline-acknowledgement link for an active company. The server stores only a SHA-256 hash of the 256-bit token and a minimal snapshot of the requested facts. The raw link is displayed once.

- Copy the fragment link manually through an approved channel. The application sends no email or WhatsApp message.
- A link expires after 24 hours, 3 days, 7 days or 30 days and can be revoked while still open.
- The public response page reads `/respond#<token>` into memory, clears the address fragment, and reveals only the recorded snapshot. It never exposes the company ID or unrelated records.
- Confirmation acknowledges the request. A correction or delay requires an explanation. A response is single-use and creates a system timeline event with request ID, kind and choice only.
- Responses do not update company contacts or data. A staff member reviews the response and makes any approved change through normal screens.

## F3 Pilot Scorecard and decision

The scorecard records the design partner's onboarding time, staff minutes per filing, client-response baseline and target, handover and recovery verification, operator-reported unauthorized sends and the buying decision with a source note. It separately reads live system safety counters for missed deadlines, active reminders, unfinished messages and average response time.

| Outcome  | Rule                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------- |
| Stop     | Any safety failure or a negative buying decision.                                                             |
| Revise   | At least one performance target is missed or at least one evidence item is unknown, without a stop condition. |
| Continue | Every performance, safety, evidence and willingness check passes.                                             |

The scorecard is advisory. A continue result does not authorize billing, client communication, a production release or an increase in pilot scope. Review and record the decision with the firm owner.

## Verification commands

```powershell
npm.cmd run test:recovery-producer
npm.cmd run test -- --project unit src/features/pilot
npm.cmd run test -- --project db src/features/pilot/migration.integration.test.ts
npm.cmd run test -- --project db src/features/pilot/client-request.integration.test.ts
npm.cmd run test -- --project db src/features/pilot/scorecard.integration.test.ts
```

These checks use fictional rows and disposable loopback PostgreSQL. A passing local check is evidence for the implementation only. Operator approval and an approved protected hosted target remain required for any real pilot.
