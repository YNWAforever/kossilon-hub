# E6 fictional onboarding and acceptance

The workflow uses the already-initialized E4D Beta preview shell and one new Neon project in the existing free sandbox organization. Alpha is the protected E5F baseline. The shell is reused because Vercel has previously assigned a production target to the first deployment of a fresh project and the sandbox permits one custom environment. No new production target, DNS alias, cron or messaging credentials are requested.

## Commands

Run from the repository root with signed-in Neon and Vercel CLIs, Bun, and local Playwright Chromium. Use a sandbox-only credential from an OS-encrypted store in `E6_FICTIONAL_CREDENTIAL`. Keep it the same across retries. Use a new permitted run identifier when starting again after cleanup.

```powershell
bun --no-env-file tools/hosted-rehearsal/e6/onboard.ts 20261215-1234abcd --dry-run
bun --no-env-file tools/hosted-rehearsal/e6/onboard.ts 20261215-1234abcd
bun --no-env-file tools/hosted-rehearsal/e6/accept.ts 20261215-1234abcd
bun --no-env-file tools/hosted-rehearsal/e6/cleanup.ts 20261215-1234abcd
```

The acceptance command also reads the local redacted Alpha manifests from E5F and requires its OS-sealed credentials through `E6_ALPHA_CREDENTIAL`, `E6_ALPHA_DATABASE`, `E6_ALPHA_STORAGE`, `E6_ALPHA_STORAGE_ACCESS`, and `E6_ALPHA_STORAGE_SECRET`. None are required by CI. The operator inspects the outcome and runs cleanup against the same run identifier. A short-lived Beta child branch is the recovery target. The local receipts under ignored `logs/e6/` contain no connection strings, keys, or browser session values.

## Interruption and constraints

Use the same run ID and review the journal before retrying. The journal records intent before writes and verifies actual provider state before moving on. A non-idempotent pending operation with no result stays blocked until its scope and absence are reconciled. The lock file is left by forced process termination. Check the recorded PID and actual provider state before removing a stale lock. Neon CLI uses a plaintext temporary `.neon.env.tmp` in the ignored run directory. It is deleted in a `finally` block. After abrupt process termination, remove only that exact temporary file before retrying.

The PDF is generated fictional data with a marked simulated scan verdict. Hosted verification uses the same reviewed application source as E5F. It does not certify a live scanner, backup retention or production recovery. Backup verification here is a Neon point-in-time branch and its separate storage endpoint. No customer records are accepted. The sole fictional Auth credential uses the same sandbox-only Better Auth compatibility procedure used during E5F.

The cleanup command requires the completed `beta.json` receipt. If provisioning stops before that receipt, retain the journal and reconcile the exact run name and resource IDs in the provider inventories before any manual cleanup. Partial preview bindings and a non-idempotent submission with no observable result halt the run for that reconciliation.
