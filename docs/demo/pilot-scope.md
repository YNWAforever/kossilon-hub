# ComSec OS pilot scope

Customer-safe. Send this with a pilot proposal so both sides start with the same expectations. It describes the pilot as the product stands today, not as it might be configured later.

## What the pilot includes

- One invite-only firm workspace for a small named team, with Admin, Manager and Staff roles.
- Annual-return case work: create the case, confirm the filing deadline, assign the owner and reviewer, collect required evidence and payment proof, record the filing reference, complete the case.
- The client portal for the companies the firm nominates, scoped per company membership, including later pages and direct links to a filing.
- Deployment and scheduler health visible to the operator.
- A defined set of cases agreed with you before the pilot starts.

**Interface language.** The workspace itself is in Traditional Chinese. The public pages (marketing, sign-in, and the access request form) are available in Chinese and English. If your team works in English day to day, raise it before the pilot so the scope reflects what you would actually use rather than discovering it on day one.

## What it does not include, unless separately configured

- Automated email or WhatsApp reminders. In the default configuration the workspace records what is due and the operator sends reminders through their own channels. Any automated channel is enabled only after a successful test send to a named recipient, and the pilot agreement names which channels are on.
- Document scanning verdicts. Upload and storage work, but a file becomes usable only after a scan verdict. If scanning is not configured for the pilot, both sides agree that documents stay pending review and the pilot does not depend on releasing files.
- Data import from an existing system beyond the agreed case set.
- Self-service sign-up. Access is invitation only.
- A public self-service data export button. Export is handled by the operator during the pilot and agreed in the pilot contract.

## How work stays safe

- Every read and write is authorised on the server against the signed-in identity and its company membership, not just hidden in the interface.
- Missing required evidence blocks completion, so a filed case cannot be recorded without its inputs.
- Consequential actions are recorded in the case history with the acting user and time.
- The demo is a separate read-only fixture deployment and never holds client data.

## Support and response

- Named support contact and response target are agreed in the pilot contract. Do not promise a response time here that the operator has not accepted.
- The operator watches a health check that reports whether the scheduled maintenance has run, and an alert channel that reports a failed deployment check.

## Data, retention and exit

- Application on Vercel, PostgreSQL and authentication on Neon, currently in the Asia-Pacific region.
- The pilot contract states retention, residency and any data-processing terms. Ask the owner before making a residency or compliance commitment.
- At the end of the pilot, the operator exports the firm's case data and confirms deletion of the workspace in writing.

## Before day one

These must be true, with a dated record, before the first real case:

- A pilot access request goes through approval, invitation, role assignment and first permitted task.
- One full case is completed end to end on pilot data, including blocked completion when evidence is missing.
- A client account sees only its own companies, including a filing beyond the first page.
- Every channel included in the pilot has a test-recipient result.
- The deployment, scheduler and alert paths have been observed healthy.

## How success is measured

Agreed before start, reported at the end:

- Cases handled without a handoff going missing.
- Filing deadlines met, and no missed deadline that the workspace showed as due.
- Time from evidence chase to filed, compared with your current process.
- Client questions answered through the portal rather than by separate email threads.

Any measure we cannot instrument during the pilot is left out rather than estimated.
