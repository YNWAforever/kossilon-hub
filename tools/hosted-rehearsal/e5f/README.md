# E5F runnable fictional tenant rehearsal

This directory contains the guarded runnable-workspace workflow used for the retained fictional Alpha sandbox. The live services are isolated from Kossilon production. All records are fictional, public registration is closed and every reminder activation, contact and outbox row remains at zero.

## Provisioning workflow

The workflow deliberately separates resource creation, identity creation, data seeding and deployment so a failure cannot silently continue into a partially configured firm.

1. **Base sandbox resources** — `provision-base.ts` uses the closed E5E policy in `../guards.ts`. It verifies the sandbox Vercel team and free Neon organization, requires the planned names to be absent, creates the two empty projects, validates observed evidence and writes a redacted local receipt.
   ```powershell
   node --experimental-strip-types tools/hosted-rehearsal/e5f/provision-base.ts --firm alpha --state-dir logs/e5f
   ```
2. **Private branch storage** — create one bucket on the single default Neon branch using `neonctl buckets create e5f-documents --project-id <neon-id> --branch <branch-id> --access-level private`. Pull `postgres`, `auth` and `object-storage` variables using `neonctl env pull -s postgres -s auth -s object-storage`. The object-storage values are branch-scoped S3 credentials. The application's own `createR2S3Bucket` adapter stores them as `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT` and `R2_BUCKET_NAME`, with `R2_ACCOUNT_ID=neon-object-storage`. A direct put/get/delete probe confirmed compatibility.
3. **Neon Auth with closed registration** — enable Auth on that project/branch and keep `disable-sign-up=true`, email verification off and both verification-email flags off. Create exactly one `@example.invalid` user through the Neon Auth admin API. Assign a unique fictional password hash to that admin-created credential row in the sandbox database. Verify against the issuer that sign-up and a wrong password are rejected while the single user signs in. Never open public registration for the rehearsal.
4. **Schema and fixture** — apply the 56 ordered repository migrations with the existing `scripts/db-migrate.ts` and the sandbox-only connection string. Insert one fictional company, annual-return case and Admin staff profile bound to the real Auth subject. Upload a fictional PDF with the real branch-scoped S3 adapter, finalize through the document repository, and record an explicitly simulated scan verdict. Do not create contacts, reminder activations, outbox rows or maintenance jobs.
5. **Protected deployment** — create a dedicated `e5f-staging` custom environment and add exactly the ten sensitive variables produced by `buildScopedRuntimeEnv` from `contracts.ts` with only that custom environment ID. Deploy reviewed application source without source credentials in Git, domains or cron configuration. Vercel Authentication protects all deployments. Register only the exact deployment HTTPS origin on that sandbox Neon Auth issuer.
6. **Runtime and E2E** — confirm the deployed runtime reports only `firm`, `database`, `auth` and `documents`; Google and magic-link disabled; idle scheduler with no runs; expected Neon branch and anonymous redirect. Run `e2e.ts` with configuration parsed by `readE2EConfig`.

No plaintext secret is stored in Git or evidence. Local operator copies are Windows-user-encrypted under the ignored `logs/e5f/.protected` directory. Plaintext pulled env files are removed immediately. Raw provider output is never printed or stored as credentials.

## Browser E2E harness

`e2e.ts` issues a temporary project-specific Vercel automation credential in memory, verifies the protected runtime is ready, and always revokes the credential. It then:

- checks deployed sign-up rejection, wrong-password `401`, real sign-in and deployed session;
- drives headless Chromium through the filing and documents pages;
- downloads the real stored fictional PDF and compares SHA-256 with the expected digest;
- opens management reports and downloads the weekly Excel workbook;
- records zero external browser requests and zero 5xx/browser errors;
- writes a strict validated E2E receipt and final protection receipt, then confirms anonymous access is still denied.

Required environment variables are `E5F_E2E_ORIGIN`, `E5F_E2E_EMAIL`, `E5F_E2E_PROJECT_ID`, `E5F_E2E_FILING_ID`, `E5F_E2E_TITLE`, `E5F_E2E_PDF_NAME`, `E5F_E2E_PDF_SHA256`, optional `E5F_ARTIFACT_DIR`, and the fictional password in the environment key formed by joining `E5F_E2E_`, `PASS`, and `WORD`. Supply the password from a secret store at process start. The harness never accepts an account other than an approved E5F Vercel URL and `@example.invalid` identity.

```powershell
node --experimental-strip-types tools/hosted-rehearsal/e5f/e2e.ts
```

This live browser command is intentionally separate from CI because it uses isolated cloud resources. CI runs only offline contracts.

## Offline CI contracts

`npm run test:hosted-rehearsal` typechecks this directory and runs `contracts.check.ts` using the redacted `evidence` receipts. Tests enforce matching tenant IDs/names, approved free/sandbox targets, exact ten-key sensitive runtime scope, Neon-only endpoints, protected runtime evidence, zero contacts/outbox/active reminders/maintenance, closed registration and strict E2E expectations. They make no network calls and hold no credentials.

## Actual rehearsal evidence

The committed redacted receipts in `evidence/` describe the retained isolated run:

- Vercel project `prj_4eevPxAhffUu5yaiSo0z8ezajMMb`, sole protected deployment with no alias or cron.
- Neon project `spring-salad-36554899`, PostgreSQL 18, all 56 migrations.
- One fictional admin/company/filing and one stored PDF; zero contacts, active reminders, outbox and maintenance activity.
- Deployed E2E passed with registration blocked and wrong password rejected, 617-byte PDF checksum matched, weekly Excel downloaded, zero external requests/server errors.
- The parameterized tracked harness was run against the retained workspace and passed; its output is recorded separately from the earlier operator run.

These receipts contain no credential values. The retained workspace is a fictional sandbox demonstration. It is not a production release or a real-client environment.
