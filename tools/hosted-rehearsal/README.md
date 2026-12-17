# Guarded hosted provisioning rehearsal

The runnable fictional tenant stage, including scoped Neon storage, deployed Auth/browser E2E and redacted verification receipts, is documented in [e5f/README.md](./e5f/README.md).

This tool creates and removes a small disposable resource set for one fictional firm. It is separate from the local operator console. It neither imports the customer application nor selects arbitrary provider accounts, regions, names or endpoints.

## Closed sandbox policy

The policy is in `guards.ts` and is not configurable through command-line flags or environment variables.

| Provider      | Required target                              | Rehearsal resource                                  | Observed before success                                                                                                           |
| ------------- | -------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Vercel        | The `ynwaforevers-projects` sandbox team     | New empty project named `kossilon-e5e-<run>-<firm>` | Correct project and team, Vercel Authentication on all deployments, zero deployments, zero aliases and zero environment variables |
| Neon          | Free organization `org-soft-sunset-25251479` | New PostgreSQL 18 project in `aws-ap-southeast-1`   | Correct organization and plan, PostgreSQL 18, one default branch                                                                  |
| Cloudflare R2 | Account bound to the existing Wrangler login | New APAC bucket with the same unique name           | Exact bucket name, r2.dev URL disabled and no connected custom domains                                                            |

Paid Neon organizations and the other Vercel team are rejected even if already authenticated. A run identifier must be `YYYYMMDD-` plus eight lowercase hex characters. Names are derived from it and the fictional firm `alpha` or `beta`. The journal has a 24-hour lease for creation. Cleanup remains available after that lease expires. No live domain, production project, production database or production bucket is accepted as a target.

## Operator commands

Prerequisites on the current Windows workspace are the authenticated Vercel CLI, Neon CLI and cached Wrangler CLI. On other platforms, the corresponding commands must be available on `PATH`. Existing CLI sessions are used directly. No provider tokens are passed as arguments, written to the journal or printed by the tool. Output containing provider credentials is never persisted; Neon creation requests `--no-secrets`. Run from the repository root.

```powershell
# Create, inspect and automatically clean up one sandbox firm.
node --experimental-strip-types tools/hosted-rehearsal/main.ts run --firm alpha

# If a journal reports rollback_blocked, retry cleanup using its printed run identifier.
node --experimental-strip-types tools/hosted-rehearsal/main.ts cleanup --run-id 20261215-1234abcd
```

`run` generates a fresh run identifier. Journals are saved as mode-restricted JSON files under the ignored `logs/e5e-rehearsal/runs` directory. A run never reuses an existing identifier. Reports contain only provider names, resource identifiers, names and redacted verification metadata. Raw provider output and internal error details are excluded.

## Sequence and failure behavior

1. Validate the closed plan, 24-hour lease and every provider's authenticated target identity. No resource writes happen during these checks.
2. Check that all three planned names are absent. A collision or identity failure marks the run `rejected` without creation or deletion.
3. Create resources in order: Vercel project, Neon project, R2 bucket. Each creation is recorded before the next operation.
4. Inspect each resource and compare the observed data with strict schemas. The successful state is `ready` with `verified: true`. A run with automatic cleanup then proceeds directly to removal.
5. Remove resources in reverse order: R2 bucket, Neon project, Vercel project. Each provider adapter checks target ownership again before deletion. The orchestrator confirms absence through provider lookups after each deletion.
6. Any creation or inspection failure after writes begin triggers rollback of resources already created. If creation was ambiguous, the orchestrator looks up only the deterministic name that passed the absence preflight. Unknown error details are discarded.
7. If cleanup fails, the run becomes `rollback_blocked`, stops further deletions, retains the journal and exits nonzero. Fix the provider issue and use the cleanup command. Only journal-owned or uniquely planned resources are considered.

A clean verified run ends in `cleaned`. A failed run that rolled back ends in `rolled_back`. A rejected preflight ends in `rejected` with all steps pending. Cleanup is idempotent for `cleaned` and `rolled_back` runs. The provider code is `tools/hosted-rehearsal/providers-cli.ts`; the state machine is `tools/hosted-rehearsal/orchestrator.ts`.

## Automated checks

```powershell
npm.cmd run test:hosted-rehearsal
```

This uses injected in-memory providers and requires no cloud credentials or network. It covers plan derivation and rejections, provider identity checks, evidence validation, all-preflight-before-create ordering, successful reverse cleanup, collisions, wrong targets, ambiguous creation failure, inspection failure, blocked cleanup, retry, persistence, expiry and strict CLI adapter parsing. It is included in CI.

## Scope and limits

This rehearsal automates and verifies **resource lifecycle only**:

- Vercel project: empty and protected, with no source deployment, custom domain, environment variables, scheduled task or messaging setup.
- Neon project: empty PostgreSQL 18 project. No application schema migration, Auth configuration, role credential handoff or runtime connection test is performed by E5E.
- R2 bucket: private empty bucket. No scoped runtime R2 key is generated and no object is written by E5E.

Scoped application runtime credentials and customer data remain outside this tool. Earlier E4D checks exercised scoped bucket credentials and deployed fictional app behavior separately. A full customer provisioning flow still needs guarded credential issuance, schema/auth provisioning, runtime configuration, application verification and replacement-workspace cutover before onboarding a real firm. This tool must not be used as a production provisioning system.
