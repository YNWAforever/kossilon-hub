# Platform administration for fictional firms

This local operator console has its own registry and access checks. A firm's `/admin` role grants no access. Only the plan catalogue and brand are shared with the customer application. The console has no Vercel deployment target, cloud provider client, billing integration or message transport.

## Run locally

Use a private terminal at the repository root, installed project dependencies, Node.js 24 or newer, a local Linux Docker engine and an existing `postgres:18-alpine` image. The worker accepts a local socket or Docker Desktop named pipe. It rejects endpoint overrides and never pulls an image.

```powershell
npm.cmd run admin:local
```

Open the one-time loopback link from that terminal within ten minutes. The link is private. The browser removes the fragment and holds an eight-hour session in the current tab. Restart the process for a fresh link. The console accepts commands only from its own origin with an operator session. It does not load project `.env` files.

Choose **新增事務所**, select a built-in fictional firm and a sample plan, then confirm. Search by the firm's Chinese name or code, filter by provisioning status, and open **操作紀錄** to see the step history in Hong Kong time. **重新核實** clears the previous result while all readiness checks run again.

## Subscription lifecycle and capacity

Each ready workspace has a separate subscription record in the same local registry. A new firm starts with a 14-day fictional trial in Hong Kong time. No payment details are collected and no invoice or charge is produced.

- **啟用示例訂閱** changes a trial to active. An expired trial is shown as **試用已到期** until an operator activates it. There is no automatic renewal.
- **暫停訂閱** is available to an active firm after confirmation. It pauses the capacity policy, retains the workspace and records the operator action. **恢復訂閱** restores the same active status. Suspension never enables reminders or sends a message.
- **取消訂閱** requires confirmation and is final for that subscription. It retains the local workspace, receipt and audit history so the operator can still verify records. It does not delete data.
- **變更方案** records upgrades and downgrades, including the previous plan. A downgrade is denied when the most recently verified company count exceeds the target plan limit. Upgrading or downgrading does not activate a cancelled or suspended subscription. All changes carry a revision and are rejected if the displayed state is stale.

The panel displays the effective subscription status and a company-usage bar. Starter allows 100 companies, Professional 500 and Business 1,500. Usage counts distinct active companies; the local fixture has one fictional company. The capacity result is `policy allows adding` only for a valid trial or active subscription with verified usage below its limit. Expired trials, suspension and cancellation deny adding regardless of the remaining count. The displayed usage is a readiness-check snapshot and updates on verification, not a live feed.

The pure capacity rule is ready for later onboarding actions. The customer-facing application does not yet enforce these local plan assignments on company creation or imports. These controls are local subscription administration, not a paid entitlement system. No billing provider, automatic trial processing, refunds, tax handling or self-service checkout has been implemented.

## What the worker creates

1. A unique, network-disabled, automatically removed PostgreSQL 18 container with temporary storage and no host data mounts or exposed ports. The worker checks the generated name, ownership label, image and isolation before use.
2. A private database with the application's ordered migration list. Migrations run in a single transaction against an empty schema through the container's local socket. The worker checks the migration ledger on replay.
3. A fictional team and administrator with a simulated issuer under `example.invalid`, a fixture company, and one annual return. Registration numbers intentionally overlap between firms.
4. A private directory with an owner marker in the container's temporary filesystem.
5. A readiness record only after database, identity, storage and safety checks pass. Active reminders, contacts, outbox entries and maintenance activity must all remain at zero.

The authentication identity and document directory are local stand-ins. The exercise does not create a hosted identity provider, R2 bucket or customer-facing app. The real PostgreSQL workspace is disposable. Stopping a container discards its data.

## Recovery and cleanup

The SQLite registry in `logs/e5-registry` persists across restarts. Only one process can own it at a time. A repeated request for the same template and plan returns the existing job. A different plan for the same template is rejected. A failed step blocks only its own firm. Check the failed step, correct the local dependency and choose **重試此步驟**. The worker resumes interrupted jobs and rechecks previous successes on startup. A missing workspace requires explicit re-provisioning. An identity mismatch blocks progress without replacing the conflicting resource.

Stop the console with Ctrl+C. To discard all disposable containers belonging to that registry, run the following command while the console is stopped. The command checks ownership and retains the registry and history. It does not remove unrelated containers.

```powershell
npm.cmd run admin:dispose
```

## Automated checks

- `npm run test:admin` checks TypeScript, capacity policy, trial boundaries, subscription transitions and revisions, access control, registry persistence, isolation and provisioning retry behavior.
- `npm run test:admin:browser` uses the installed Playwright Chromium browser and a deterministic provider. It exercises activation, suspension, resume, upgrade, eligible downgrade, cancellation, refreshed state, provisioning failure and retry, filtering and accessible layouts at 390 and 1,280 pixels. These first two commands are included in the CI workflow.
- `npm run test:admin:postgres` tests isolated databases and repeats the browser journey against Docker. Each run owns a fresh temporary registry. Tests remove their own containers and write fictional dashboard screenshots to `logs/e5-check`.
