# E7 hosted document scanner (staging)

This directory contains the dedicated, protected staging scanner used to validate the application's live document-scanning adapter. It is an operator-owned ClamAV service. It is not the Kossilon production app and is not deployed by the application's CI or build.

The [document quarantine runbook](../../docs/runbooks/document-quarantine.md) remains the authority for production use. Real client files and production scanner approval are outside this staging exercise. Only generated fictional files have been submitted.

## Architecture and data boundary

```text
protected preview
  -> HTTPS Cloudflare Worker (bearer token required)
  -> one Durable Object (serialized scans, capped request body)
  -> one dedicated ClamAV container (standard-1, no outbound internet)
  -> local clamd Unix socket (INSTREAM, in-memory scan)
```

- `worker/src/index.ts` contains the thin Cloudflare runtime integration: a Durable Object bound to a container, single-flight request handling, strict response parsing, and provider receipts. The Durable Object receives bounded bytes and the expected SHA-256. It checks the digest again before passing bytes to the container.
- `handler.ts` and `policy.ts` hold the pure public boundary: constant-time bearer comparison, request limits, method/media/checksum validation, strict JSON response parsing, and no-store responses. They have no Cloudflare runtime imports and run in the offline test suite.
- `container/main.go` starts the pinned `clamd`, waits for its Unix socket, exposes a private HTTP health/scan port, and sends input to `clamd` with the `zINSTREAM` command. It never writes a submitted file to disk. A received file larger than 10 MiB or an empty body is refused before scanning. Only a valid `stream: OK` or `stream: ... FOUND` response becomes a verdict.
- `container/e7-clamd.conf` disables ClamAV's TCP socket and freshclam/milter, logs no samples or filenames, and caps stream, file, scan, recursion, time and queue resources. `container/e7-fictional-test.ndb` adds the inert marker `KOSSILON-E7-FICTIONAL-HOSTED-SCAN-TEST`, which ClamAV labels `.UNOFFICIAL`. It exists only in this staging image; standard bundled signatures are also loaded.
- `container/Dockerfile` compiles the wrapper in a separate pinned Go builder stage and copies only the static binary and scanner configuration/signature into the pinned official ClamAV image. The container runs as the unprivileged `clamav` user. Wrangler builds and pushes the final image.
- The Worker returns only `{ verdict, reference, signature? }` to the application. The Durable Object keeps a minimal independent provider receipt for 24 hours: `reference`, provider, engine version, verdict, signature for detections, input SHA-256, byte count, duration and timestamp. It does not keep file content, encoded filename, content type, bearer token or request logs. Receipt retrieval is authenticated and the expiry alarm removes old entries.

## Secrets and deployment

Do not put a real token in this directory, a command line argument, a receipt or chat. Generate a long random staging token, store operator copies using Windows-user encryption outside version control, and give the value to Wrangler as a write-only secret. The app receives only the scanner URL and token in its isolated staging environment. The E7 staging setup used the existing protected Alpha preview slot; no production project, database, bucket or scheduler was changed.

Review the config and authenticate the intended Cloudflare sandbox account first. Deployment is an explicit operator action, not a CI side effect:

```powershell
# Example only: authenticate interactively and check whoami first.
npx wrangler@4.173.1 whoami
npx wrangler@4.173.1 deploy --config tools/hosted-scanner/wrangler.staging.jsonc --containers-rollout immediate
# Pipe a generated staging-only value from your protected input into stdin.
Get-ProtectedScannerToken | npx wrangler@4.173.1 secret put SCANNER_API_KEY --config tools/hosted-scanner/wrangler.staging.jsonc
```

The Worker's `workers_dev` URL is public only at the transport layer: every route returns `401` without the exact bearer and `503` when the secret is absent. There is no CORS allowance, no redirect following, no preflight endpoint, and no unauthenticated health data. After deployment, verify the returned Worker URL matches the intended account/name before setting `DOCUMENT_SCANNER_URL`.

## Automated tests

The pure Worker contract has no cloud dependency:

```powershell
npm run test:hosted-scanner
```

The Go wrapper tests can be run in the pinned, network-disabled builder image:

```powershell
docker run --rm --network none --readonly --tmpfs /tmp --entrypoint sh `
  -v "$PWD/tools/hosted-scanner/container:/src:ro" `
  golang@sha256:8bee1901f1e530bfb4a7850aa7a479d17ae3a18beb6e09064ed54cfd245b7191 `
  -ec 'cd /src && GOCACHE=/tmp/go-build GOFLAGS=-buildvcs=false go test ./...'
```

The local container smoke rehearsal is separate from these tests. It builds the pinned image, starts it with `--network none`, a read-only root, no capabilities and an in-memory `/tmp`, then runs an in-namespace client against clean and fictional-marker files. The E7 report records the observed ClamAV 1.4.7 engine and signature hashes. No hosted result is inferred from the deterministic CI fixture.

## Live rehearsal outline

1. Deploy this exact image/Worker config to an isolated sandbox account. Set only the generated bearer secret. Record the Worker URL, image digest, engine version and signature snapshot; never record the token.
2. Check anonymous health/scan `401`, wrong bearer `401`, valid health `200`, clean fictional scan `clean`, marker scan `infected` with a matched receipt, checksum mismatch `400`, wrong media type `415`, wrong method `405`, unknown receipt `404`, and oversize `413`.
3. In the protected fictional tenant, add `DOCUMENT_SCANNER_URL` and `DOCUMENT_SCANNER_API_KEY` only to that tenant's staging environment. For the manual app pipeline exercise, temporarily add `MAINTENANCE_SCHEDULER_OWNER=vercel` and a separate `CRON_SECRET`; ship preview source without cron definitions, keep all reminders paused, and verify email/WhatsApp remain absent.
4. Create fictional upload intents in the tenant, store bytes in its private bucket, and confirm they begin quarantined with no download actions. Invoke the protected `/api/cron/maintenance` route manually with the separate token to make the deployed app call the hosted Worker. Wait for the next scheduled slot between documents because the safe batch claims one file per tick. Confirm the clean version becomes available with matching bytes/download and provider receipt; confirm the marker version is rejected, retained in storage, and has no download or review actions. Verify the app did not auto-review it.
5. Revoke any temporary preview automation credential in a `finally` block, verify zero project automation bypass entries and Vercel SSO remains enabled, check the container returns to zero idle instances, and retain only redacted receipts. Do not leave a temporary bypass secret in files or output.

The E7 report lives with the operator handoff outside the application branch. Its presence is not a production release approval.
