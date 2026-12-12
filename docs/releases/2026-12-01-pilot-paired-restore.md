# Pilot document recovery rehearsal

On 1 December 2026 at 16:14:46 UTC, a synthetic document was recovered from a PostgreSQL 17.11 custom-format archive and an independent object backup. The restored version referenced the original filing and document. Reading its object through the application's S3 adapter returned all 44 bytes with the expected SHA-256. The review status was still `pending`.

| Restored evidence | Value |
| --- | --- |
| Case | `40000000-0000-0000-0000-000000000001` |
| Document | `4654f26d-a06f-4293-b285-b8df9ce7b544` |
| Current version | `6e7d887f-5bbe-4eaa-b99c-e6a07f8d27aa` |
| Original and recovered object SHA-256 | `da4be09e2bded54da31237c07771181cfa8b234b73737608dd9d392300595d5d` |
| Database archive SHA-256 | `5aa30324eeaa5717a48243176877a0827e8fdc88c30b50e94041c2478a62bac6` |

The source and target databases ran on a disposable loopback-only server. The target had zero public tables before `pg_restore --single-transaction --exit-on-error`. The source and recovered objects occupied separate MinIO buckets. The source object was copied to an intermediate archive and then to the empty target bucket. The readback used the object key and checksum from the restored current version joined to its restored document. A fresh digest of the downloaded bytes matched both the row and the original object digest.

This exercise covers recovery of a paired row and object on local S3-compatible storage. Hosted recovery from an approved R2 backup, retained object metadata, access through an invited account, and production recovery time and recovery point remain open.
