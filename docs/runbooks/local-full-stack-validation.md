# Local full-stack workflow validation

Use this check to exercise the application's real authorization, server-command and PostgreSQL
repository paths without Neon, hosted providers or production credentials.

## Commands

Run the runner's own safety contracts offline:

```powershell
npm.cmd run test:local-workflow
```

Run the complete isolated workflow on PostgreSQL 18:

```powershell
npm.cmd run validate:local-workflow
```

The full run requires Docker daemon access and a local `postgres:18-alpine` image. It uses
`--pull=never`, so it never fetches an image unexpectedly. If the image is not present, pull it
locally before running the validation.

## What the runner does

1. Creates a uniquely named disposable container, publishes PostgreSQL only on an ephemeral
   `127.0.0.1` port, and verifies its run label, image, running state and database/user identity.
2. Refuses anything other than PostgreSQL 18 and verifies that the new database has no migration
   ledger before any schema write.
3. Runs the canonical migrations and the annual-return reference seed using `bun --no-env-file`.
   Child processes receive an allowlisted environment, an empty `DOTENV_CONFIG_PATH`, loopback-only
   database URLs and all six pilot pause switches set to `1`.
4. Runs `src/test/local-workflow-validation.integration.test.ts` and
   `src/test/local-document-filing-validation.integration.test.ts` through Vitest's serialized
   `db` project.
5. Compares database row counts before and after the test, then force-removes the named container
   and confirms no container with that name remains.
6. Writes redacted evidence to `logs/local-workflow-validation/<runId>.json`. The evidence directory
   is ignored by Git and never contains the generated database password or connection URL.

## Workflows covered by the integration tests

The test uses generated local-only teams, staff identities, company identifiers and an
`example.test` session adapter. The adapter supplies the verified-user payload through the existing
`AuthDependencies` seam; the application still performs real database staff lookup, role/team
scoping and write-schema admission.

### Onboarding, case setup and work queue

- An unprovisioned session is refused.
- A cross-team staff actor cannot create a client in another team.
- An Admin creates a client with no contacts; the client, secretary officer and zero-contact state
  persist and read back.
- A duplicate CR is refused without creating another company.
- An Admin creates a future annual-return case from an active checklist template. The case,
  checklist, payment, work item, timeline entries and audit rows persist.
- Team and ownership scopes control case reads and work-queue visibility.
- A Manager assigns the generated work item to an eligible Staff member; a stale assignment version
  is refused with `409`.
- The assigned Staff member sees the updated queue item. The case owner adds a persisted note, and
  an out-of-scope actor cannot read it.
- An invalid status jump is refused and leaves the case status unchanged.
- Reminder evidence is empty, the company remains unactivated, and contact, outbox, reminder-event
  and WhatsApp message counts remain zero.
- Teardown removes only this run's exact rows and verifies every tracked count returns to zero.

### Documents, payment evidence and filing readiness

- With all pause switches active, document upload intent creation is refused before any row is
  written. The disposable test then enables only document intake and scan release in-process,
  keeping automatic reminders, client messaging, client links and staff invitations paused, and
  restores the original environment in `finally`.
- An out-of-scope staff actor cannot create a document upload intent.
- A checklist document finalizes into quarantine, marks its checklist item received, and cannot be
  downloaded. A temporary scan-release pause is enforced.
- A provider-clean verdict bound to the wrong document version is refused and leaves the intent
  quarantined.
- A version-bound local clean verdict releases the document for authorized download with exact
  bytes, while an out-of-scope staff actor remains denied.
- Human evidence review verifies the checklist item, links the matching requirement instance, and
  does not yet make the case ready while payment is outstanding.
- A payment proof upload passes the same intake and scan gates. Recording and reviewing its actual
  amount marks the invoice paid in full.
- Readiness moves from blocked to `readyToPrepare` and `readyForApproval`, with `readyToTransmit`
  still false because package approval and an external destination remain outstanding.
- A marked local test document produces a rejected scan verdict, remains unservable and retains its
  stored bytes for quarantine handling.

### Incorporation and corporate changes

- A local incorporation case receives its seeded checklist, refuses out-of-scope checklist updates
  and detail reads, and records received/verified timestamps.
- An invalid status jump is refused. The linear status sequence completes into a real company and
  secretary officer with the annual-return basis date set one year after incorporation.
- A follow-on address-change request refuses out-of-scope creation and reads, records checklist
  verification and refuses an invalid transition. Completing the filed request updates the
  company's registered office and completes its work item.
- The incorporated company remains unactivated for reminders, with zero contacts and outbound
  messages throughout.

## Boundaries

This validation does not prove hosted Neon Auth, a real browser session, an external provider
integration or production readiness. It loads no hosted Neon, Vercel, Stripe, storage, scanner,
email or WhatsApp credentials, makes no external provider request, and does not deploy or migrate
any hosted database. A failed `fetch` during the workflow test is treated as an error.

The document journey uses an in-memory storage bucket and a deterministic local scanner adapter
that reads stored bytes, returns a version-bound checksum for the clean case, or a marker-based
rejection for the unsafe case. It validates the application's storage, scan-verdict, quarantine and
approval contracts. It does not establish R2 availability or real malware-scanner coverage.

Both database integration files are registered in `src/test/db-integration-files.ts`, so CI also
runs them against the existing migrated, seeded loopback PostgreSQL test service. The runner's
offline contracts are also exercised by `npm run test:local-workflow`.
