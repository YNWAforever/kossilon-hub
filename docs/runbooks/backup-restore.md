# Backup And Restore Runbook

For an enrolled workspace, see [signed recovery evidence](./workspace-controls.md) for the receipt contract. The local E5 backup monitor and the historical drill receipts below are separate evidence. The application never starts a backup or restore in response to a receipt.

## REQUIRES EXPLICIT APPROVAL: Rehearsal

1. Create a timestamped logical backup from the approved Neon staging branch.
2. Restore it into an isolated database.
3. Read the restored ledger and full catalog first. Run `npm.cmd run db:migrate` only for a verified contiguous source history. Historical divergent databases must retain the ordinary migrator's refusal and use a separately reviewed, exact-target historical release package. A logical restore may renumber internal dropped-column slots, so re-observe the strict package guard; never bypass a fingerprint refusal.
4. Run the repository integration tests with `TEST_DATABASE_URL` pointing at the restore.
5. Record row counts for `companies`, `annual_return_cases`, `documents`, `document_upload_intents`, `work_items`, `notification_outbox`, and `timeline_events`.

Approval is required before any staging or production backup export, restore, destructive cleanup, or retention-policy change.

## Rollback evidence

Keep the migration identifier, restore timestamp, schema checksum, and test output together. Never place connection strings or access tokens in the evidence bundle.

## Same-version local rehearsal evidence

A synthetic, disposable rehearsal can establish local mechanics while approved Neon staging and production gates remain blocked. It does not replace a provider backup, application-role/RLS test, native Auth/HTTP/browser recovery, object-storage restore or production RTO/RPO acceptance.

- Verify exact repository/HEAD/executing bytes and the owned disposable target before any DB client, fixture, dump, restore or cleanup. Require container/project identity, immutable image, endpoint/port mapping, no shared mounts and actual server/DB/user identity; loopback, a test name or a historical fixed port is insufficient. Old fixed-target historical rehearsal scripts are not authorized by this runbook alone.
- Record precise synthetic record IDs, the real migration ledger and all public row projections plus the complete physical catalog/role contract. Row counts alone cannot detect a value changed in place. Retain correct existing full-row/catalog comparison logic.
- Bind a custom-format logical dump to its SHA256, source version, target/server identity and recovery point. Restore only to a newly verified empty DB, with exit-on-error and a single transaction. Do not replay migrations or seed over a failed or divergent restore.
- Verify complete restored data/catalog and representative application case reads with allowed and denied roles. A GET may perform lazy writes: its actual write point must pass schema admission too. A missing catalog fact must not silently create case parties during readback.
- Counter-check a truncated archive leaves no partial user schema, an equal-row-count data change fails full projections, and missing DDL fails catalog/admission. Preserve original failure output and roll back controlled data/catalog faults.
- Record local elapsed restore plus readback time separately from operational RTO. A source marker committed after the dump demonstrates the backup recovery point and possible lost-write interval; it does not prove a production zero-loss RPO or an SLA.
- Dispose only of the exact owned resources after final identity/data-inventory checks. Whole owned tmpfs disposal can remove immutable synthetic history without disabling retention triggers. Keep the target IDs, archive checksum, timings, raw outcomes, source fingerprints and cleanup proof together.

Current local checkpoint: UC193 and the UC189 GET party-seed prerequisite are recorded under `docs/audit-remediation/cosec-20261024-restore-5aa3e18c/`. Consult its concrete candidate and blockers; the directory name is not an authorization or a success receipt.

## Full R2 restore procedure (owner-run; not yet exercised)

Status: **design only**. Bucket versioning/retention has not been confirmed, R2 read credentials have not been supplied, and
no restore target has been approved. Do not treat this section as a completed drill.

Prerequisites:

- Bucket versioning (or a scheduled object backup) enabled and its retention recorded against the pilot's RPO.
- Read-only pairing credentials for the check, plus a separately approved write path for the restore itself.
- A Postgres branch restored with `drill:backup` from the same recovery point, so database and object expectations agree.
- A staging target (separate bucket/prefix or staging branch) — never restore directly over the live bucket first.

Procedure:

1. **Single object.** List object versions for the key through the Cloudflare dashboard/API or S3-compatible tooling
   (`GET ?versions&prefix=<key>`), pick a version whose checksum matches the restored database row, and copy that version
   back over the current key. Rerun `drill:storage` and open the document preview.
2. **Whole bucket.** Restore the backup into a separate staging bucket/prefix, point a staging app and the restored
   database at it, run `drill:storage` there, and compare sampled checksums/counts. Only then repoint production.
3. **Verify.** Pairing check passes, sampled downloads match DB checksums, no referenced key is missing, and the document
   preview path renders. Record actual RTO/RPO, the recovery point and the tooling version in a receipt.
4. **Clean up.** Remove temporary buckets/keys under an explicit approval; keep the receipt and drill branch identity.

A partial restore that only passes the pairing check is not a full restore: it proves the references line up, not that
historical bytes were recoverable.

## Executed drill — 2026-11-10

The owner-approved restore-branch drill **passed**:

- Created `backup-drill-20261109-180800` from production branch `br-muddy-mountain-aov8bbku`.
- The branch became ready and its restored database verified: `schema_migrations` **67 ids**,
  `request_access_requests` present, **443** `maintenance_runs`, **3** `companies`.
- The drill branch was deleted and a follow-up list confirmed no leftover drill branches.

## Object-storage pairing check (R2, read-only)

The Postgres drill proves the database half only. `npm run drill:storage` checks the other half without listing or
reading objects:

- Samples current `document_versions` rows (plus legacy documents without versions) up to `--limit` (default 100).
- HEADs each referenced R2 key and compares stored `checksumSha256`/`sizeBytes` metadata with the database.
- Fails closed on a missing object, unreadable HEAD, incomplete metadata, checksum/size mismatch or an empty sample.
- Writes `docs/releases/storage-pairing-latest.json` with `--write`; never deletes or mutates anything.

Credentials may be supplied as `R2_ACCOUNT_ID`/`R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`/`R2_BUCKET_NAME` or as a
JSON file at `%USERPROFILE%\.kossilon-r2.json` (override with `R2_CREDENTIALS_FILE`); the database URI comes from
`DATABASE_URL` or `DATABASE_URL_FILE`. Values are never logged. Run:

```bash
npm run drill:storage -- --write
```

The November 10 Neon drill recovered a production database branch. The December 1 local drill restored a synthetic filing and its current document version from a PostgreSQL archive, recovered its 44-byte object into a separate S3-compatible bucket, and verified its SHA-256 through the application adapter. [Neon branch receipt](../releases/backup-drill-latest.json) · [Paired recovery receipt](../releases/2026-12-01-pilot-paired-restore.md)

Hosted recovery still requires a read-only pairing check and a restore from the firm's R2 backup into an isolated target. Record the restored version, checksum, byte length, review outcome, recovery point and time. Use the application's authenticated read path for the final check.

Branch note: a Neon branch copy has no compute endpoint by default; the drill creates one `read_write` endpoint and
passes its id to the connection-URI request. The API key used for the drill was local-only and must be revoked/deleted
after use.

## Automated restore-branch drill (owner-approved)

Provide the Neon API key as `NEON_API_KEY`, or save it (single line, owner-only permissions) at
`%USERPROFILE%\.kossilon-neon-api-key` (override with `NEON_API_KEY_FILE`). Never commit it. Then run:

```bash
npm run drill:backup            # add -- --write to refresh docs/releases/backup-drill-latest.json
```

The drill creates an ephemeral branch from the production branch (copy-on-write at creation time), waits for it,
connects with the branch connection URI, and verifies: `schema_migrations` present with ≥67 ids, the latest
`request_access_requests` table present, non-empty `maintenance_runs`/`companies` data. It then deletes the drill
branch and verifies it is gone. It never writes to the production branch and never logs the connection URI or key.

The receipt in `docs/releases/backup-drill-latest.json` (passed true/false, branch name, facts, deletion proof) is the
pilot sign-off evidence. A failed drill leaves the runbook's pre-pilot blocker in place.
