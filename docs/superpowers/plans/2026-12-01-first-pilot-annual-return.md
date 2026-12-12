# First pilot annual return, from reminder to verified evidence

A secretary should be able to ask for one outstanding document, see whether the email reached the provider, and find the client's submission on the same filing. The client should be able to sign in from that email, submit the requested evidence and see who needs to act next. Release evidence must connect those steps to the exact document version approved by the reviewer.

## Starting point

The December 1 production run at 14:10 UTC on `8a19da5` completed seven jobs. The email channel resolved. Dispatch claimed and sent zero rows. All three pilot companies lacked a primary contact in the last audit. The existing portal supports uploading to a checklist item and the existing scanner accepts version-bound provider verdicts. The Vercel scheduler still needs to drain that queue. An invited sign-in, a confirmed email receipt and a file release are open pilot exercises.

## Delivery order

| Release | Deliverable | Evidence required |
| --- | --- | --- |
| Reminder eligibility | Choose a configured channel that can reach the primary contact. Give staff a read-only preview of due reminders, skipped reasons and a route to fix the contact. Scope subscription milestones to the renewal period and preserve legacy history. | A dual-channel contact is routed to email on an email-only firm. A skipped contact can be corrected and retried. Two overlapping ticks enqueue one row. The same milestone becomes eligible the following renewal year. |
| Email to filing | Include an authenticated filing link. Preserve its destination across sign-in. Show dispatch outcomes on the staff case. Recheck the case, outstanding requirements and contact before a queued reminder leaves. | The recipient reaches their own checklist. Another company's client is denied. An obsolete reminder is superseded. Provider acceptance is tied to an outbox ID. Inbox arrival requires confirmation from the recipient. |
| Evidence and review | Run a bounded scan pass on Vercel and show its progress. Connect the current document version and review outcome to the requirement. A rejection tells the client what to replace. | A real scanner attests to the matching bytes and version. The reviewer approves that version. Timeouts stay quarantined. A late verdict cannot release a replacement. Other outstanding requirements remain visible. |
| First company | Use one nominated contact and an invited client and staff reviewer. Preview all eligible messages before activating the contact. Exercise one harmless file. Rehearse restoration of the database record and object together in isolation. | Record the release SHA, tick, outbox ID, provider reference, recipient confirmation, scoped sign-in, document version, scan reference, review decision and restore result. The following tick leaves the satisfied requirement alone. |

## Rollout

Start release one independently. Email and document work can proceed in parallel once eligibility is agreed. Model old and new code against both migration histories. Rehearse forward migration and compatible rollback before deployment. Start scanning with one claim per tick, monitor age and outcomes, and retain quarantined files across a pause. Keep automatic WhatsApp outreach excluded from this pilot.

The planning estimate is 10–15 engineering days for one engineer. The receipt exercise depends on a nominated mailbox and invited accounts. File validation depends on an approved scanner endpoint and a harmless sample. Commercial terms remain a separate owner decision.
