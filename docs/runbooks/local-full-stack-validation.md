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
4. Runs
   `src/test/local-workflow-validation.integration.test.ts` through Vitest's serialized `db`
   project.
5. Compares database row counts before and after the test, then force-removes the named container
   and confirms no container with that name remains.
6. Writes redacted evidence to `logs/local-workflow-validation/<runId>.json`. The evidence directory
   is ignored by Git and never contains the generated database password or connection URL.

## Workflow covered by the integration test

The test uses generated local-only teams, staff identities, company identifiers and an
`example.test` session adapter. The adapter supplies the verified-user payload through the existing
`AuthDependencies` seam; the application still performs real database staff lookup, role/team
scoping and write-schema admission.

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

## Boundaries

This validation does not prove hosted Neon Auth, a real browser session, an external provider
integration or production readiness. It loads no hosted Neon, Vercel, Stripe, storage, scanner,
email or WhatsApp credentials, makes no external provider request, and does not deploy or migrate
any hosted database. A failed `fetch` during the workflow test is treated as an error.

The database integration file is registered in `src/test/db-integration-files.ts`, so CI also runs
it against the existing migrated, seeded loopback PostgreSQL test service. The runner's offline
contracts are also exercised by `npm run test:local-workflow`.
