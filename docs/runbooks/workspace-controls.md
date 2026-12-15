# Workspace controls and recovery evidence

E8A assumes one firm per application database. The signed input is an attestation by a trusted backup job. Operations compares the submitted results and ages. The app cannot independently prove how the job ran. The issuer must verify the source, isolation and completeness of each drill.

## Enroll a workspace

1. Obtain owner approval for the exact firm, deployment, database, branch, Auth issuer and private bucket. Set separate maximum ages for capture and isolated restore in whole hours. Record any approved retention floor separately. The migration supplies no business defaults.
2. Rehearse `0089_tenant_trust.sql` on an isolated database. Use the [release procedure](./releases.md) for a historical ledger. Never run the generic migrator against divergent history. The application tolerates an 0088 ledger. The new controls require both the 0089 ledger entry and physical structures.
3. Generate a different `TRUST_WORKSPACE_ID` UUID per workspace. Use the approved runtime values to compute a lowercase SHA-256 digest of the exact UTF-8 `JSON.stringify` array below, with no newline. The database name and branch must come from `current_database()` and `current_setting('neon.branch_id', true)` on the approved connection. If either is unavailable, stop.

```js
const scope = createHash("sha256")
  .update(
    JSON.stringify([
      TRUST_WORKSPACE_ID,
      VERCEL_ENV,
      FIRM_ID,
      database,
      branch,
      storageIdentity,
      R2_BUCKET_NAME,
      NEON_AUTH_URL,
    ]),
    "utf8",
  )
  .digest("hex");
```

`VERCEL_ENV` is `production` or `preview`. For Cloudflare R2, use the lowercase account ID with the default S3 endpoint. For the branch-specific Neon adapter, `R2_ACCOUNT_ID` is `neon-object-storage` and `storageIdentity` is the exact HTTPS storage origin in `R2_ENDPOINT`, without a trailing slash. Its first host label must match the connected branch. The runtime declines ambiguous custom endpoints, native bucket bindings, demo mode and simulated providers. A copied enrollment on a different branch will fail verification.

4. The database owner enrolls one row in `trust_workspace` with `id`, `scope_sha256`, `capture_hours`, `restore_hours` and optionally `retain_until`. The application cannot enroll a workspace through a request. Use separate runtime and owner roles. Give the runtime read access to these tables, column-level update on `trust_workspace.retention_hold` for the hold action, insert on receipts and events, and the sequence access needed to append events. Keep enrollment, resolution writes and policy changes with the owner. Keep protected evidence outside the tenant database for disaster recovery.
5. Put a dedicated random `TRUST_RECOVERY_SECRET` of at least 32 characters in the approved secret stores of the producer and that workspace. Never share keys between workspaces or with the alert reader. Keep them out of logs, command arguments and receipts. Only the protected preview should receive rehearsal credentials. No deployment or real provider setup is implied by this document.

## Send a receipt

Send `POST /api/trust/recovery` over HTTPS, with `Content-Type: application/json`. The `X-Kossilon-Signature` header is the lowercase hexadecimal HMAC-SHA256 of the exact UTF-8 request body using that workspace's dedicated secret. Sign the bytes once and transmit the same bytes. Refuse redirects and keep the destination fixed in the producer. Limit the body to 8,192 bytes. An example of producing the signature in a trusted Node job follows.

The repository includes an offline-tested producer adapter at `tools/recovery-producer/main.ts`. It signs and submits operator-supplied backup evidence after reading the dedicated secret from the process environment. See [pilot launch](./pilot-launch.md#f1-evidence-and-recovery-producer). It does not generate the underlying backup or restore evidence itself.

```js
import { createHash, createHmac } from "node:crypto";
const body = JSON.stringify(receipt);
const signature = createHmac("sha256", signingKey).update(body, "utf8").digest("hex");
```

Every receipt carries `version` equal to `1`, a new UUID `id`, `scope`, `kind`, `observedAt` and `submittedAt`. Use UTC timestamps with exactly three fractional digits. Observation must precede or equal submission. Neither may be in the future, and both must arrive within five minutes of observation. Keep clocks synchronized.

| Kind             | Additional fields and producer obligations                                                                                                                                                                                                                                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `capture`        | Include `archiveSha256`, positive `archiveBytes`, `databaseSha256`, `storageSha256` and nonnegative integer `objects`. Compute from a completed, independently preserved recovery point.                                                                                                                                                             |
| `capture-failed` | No additional fields. Report a failed attempt promptly so an older success cannot hide it.                                                                                                                                                                                                                                                           |
| `restore`        | Include `captureId`, `isolated` set to `true`, the observed `archiveSha256`, `databaseSha256`, `storageSha256` and `objects`. Use `null` for an unverified database digest and `null` for both storage fields on storage failure. Use the registered archive digest to identify an inaccessible archive and send all verification results as `null`. |

All hashes are lowercase SHA-256 in hexadecimal. Use identical canonical inventory rules at capture and recovery. Include migration history and ordered application table content in the database digest. The private object digest covers the complete sorted inventory of keys, lengths and SHA-256 values computed over the bytes. Empty storage still needs a digest. A listing, a sampled read or a database-only clone cannot establish complete recovery. Never submit object names, document bytes, customer data, tokens, SQL errors, provider links or local registry snapshots.

The newest capture attempt and newest drill are assessed independently. The drill must reference an accepted capture from the same scope. Its two recovery readings always refer to the same drill. A digest or count mismatch is stored as negative evidence. A new backup alone cannot clear it. The time limits use observation time, including the exact expiry boundary. Missing credentials, an unavailable read or a missing observation remain unknown.

| HTTP result                       | Response procedure                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `201`                             | Receipt recorded. Check Operations for verification status. A recorded failure also returns 201.                                                                                                              |
| `400`, `401`, `405`, `413`, `415` | Correct the contract, signature, method, size or content type. Do not log the signed payload.                                                                                                                 |
| `409`                             | Check workspace identity, migration, capture ID and ordering. A reused receipt ID, duplicate archive digest or older observation cannot refresh the clock. Reconcile an uncertain submission before retrying. |
| `503`                             | Check secret configuration and database availability. Keep recovery unverified until it can be confirmed.                                                                                                     |

## Admin review

In **系統運作 → 事務所資料與保留管理**, choose **核對事務所資料**. Confirm the firm and counts. Each action requires a separate confirmation and rechecks the active Admin, enrollment and inventory inside a transaction. Reload after an uncertain result. The system records the actor, time, inventory digest, review digest and blockers. It records the file digest for exports. The browser verifies that digest before starting a local download. The audit event proves generation only. Verify receipt of the file independently.

- **匯出事務所資料** generates an allowlisted JSON portfolio of up to 2,000,000 bytes. It covers companies, contacts, officers, shareholdings, controllers, annual returns and checklists, incorporation, corporate changes, subscriptions, payments, document metadata, verified version checksums and upload scan status. Treat this file as confidential. Larger exports stop without truncation. Private bytes, identity numbers, account credentials, raw scan receipts, internal audit records, messages, working files and backup archives remain outside this export.
- **設定保留令** stops the scheduled outbox redaction update and blocks offboarding requests. An enrolled future `retain_until` also prevents redaction and offboarding until that time. The app provides no release button. Arrange separate preservation with the storage, identity, scanner and backup owners. A hold cannot restore data already removed or prevent privileged operations outside this application.
- **申請保留期審核** records a request and blocks offboarding while pending. It leaves dates and expiry processing unchanged. Use the hold separately when preservation is required.
- **申請終止服務審核** requires a current portfolio export, fresh recovery checks, complete local version and provider scan evidence, paused reminders, no unresolved deliveries, no hold or pending retention review and no outstanding offboarding request. It records a review request only. It never removes data, revokes access, changes a contact or sends a message.

The owner reconciles each review against the source inventory and external providers. Confirm protected export handover, Auth accounts and sessions, private files and versions, quarantined evidence, scan receipts, archives, pending messages and applicable holds. Keep an independent decision record. An owner can append its digest in `trust_review_resolutions` against the exact `request_seq` after review. This closes that request only. Releasing a hold, changing retention, revoking access, destroying records or moving production requires separate target-specific authorization. There is no automatic deletion job.

## Verify offline

Use a disposable loopback PostgreSQL instance with the repository migrations. Run the focused suite on an empty database and then the complete suite with repository fixtures. The empty fixture exercises review submission. The seeded fixture contains legacy files that must block it. The tests simulate a branch identifier inside rolled-back transactions, use generated secrets and send no live requests.

```powershell
npm.cmd run test -- --project unit src/features/trust src/features/operations/server-fns.test.ts src/features/operations/schema-health.test.ts
npm.cmd run test -- --project db src/features/trust/tenant.integration.test.ts
```

The external pager is independent. See [trust operations](./trust-operations.md) for the read-only probe. An operator must own the destination, supply a separate credential securely and approve the escalation rota before connection.
