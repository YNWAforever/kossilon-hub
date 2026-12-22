# Production migrations 0089–0103, 22 December 2026

Approved by the owner in the release conversation. Applied at about 22:25 HKT to Neon project
`red-morning-00331124`, branch `production` (`br-muddy-mountain-aov8bbku`), database `neondb`,
application role `neondb_owner`.

| Step | Package                                       | Ledger after | Ledger SHA-256                                                     |
| ---- | --------------------------------------------- | ------------ | ------------------------------------------------------------------ |
| 1    | `2026-12-18-forward-0089-0097-production.sql` | 81           | `598a1bbcfa348d0ea41e1ede6ca7b2ddde8c523c9a1904f662a92789ce36683b` |
| 2    | `2026-12-22-forward-0098-0103-production.sql` | 87           | `36bd7745ae6303321dc7088f87383be157c2725c81c826300056c91e8ea1733f` |

SHA-256 of the step 2 file as run: `bd57963bd4aae52c190ad1f1a2fed9b28d285a690115e04aa0685f641005f798`.

- Both packages were rehearsed first on a temporary Neon copy of production, since deleted. A wrong
  branch, a wrong order and a repeat run were all refused.
- Row counts were the same before and after: 3 companies, 3 annual returns, 4 outbox rows, 5 staff
  profiles and 2 active work items.
- Restore point: Neon branch `pre-0089-0103-20261222` (`br-wild-dew-aojb4i75`).
- The code that uses these migrations was merged straight afterwards in PRs #263, #265 and #266.
