-- 0098: close the annual-return work items that per-event keys left open.
--
-- Every annual-return event (status change, checklist, payment, filing proof)
-- inserted a new work item under a random source_event_key, and nothing on the
-- annual-return side ever closed one, so the queue kept one open item per event
-- and evaluateEscalations warned and breached on all of them indefinitely. The
-- code now keeps at most one active item per case and closes them all when the
-- case completes; this brings existing rows into that shape.
--
-- Data only, no schema change. Idempotent: both statements touch only rows that
-- are still open/in_progress/blocked, so a second run (or an empty database)
-- updates nothing. completed_at is set alongside status='completed', as
-- work_items_completion_state_check requires. The SLA snapshot columns are not
-- touched, so work_items_sla_snapshot_immutable is satisfied.

-- 1. A Completed case needs no further attention: close all of its active items.
update work_items wi
set status = 'completed',
    completed_at = coalesce(arc.completed_at, now()),
    version = wi.version + 1,
    updated_at = now()
from annual_return_cases arc
where wi.case_type = 'annual_return'
  and wi.annual_return_case_id = arc.id
  and wi.status in ('open', 'in_progress', 'blocked')
  and (arc.current_status = 'Completed' or arc.completed_at is not null);

-- 2. Any other case keeps only its newest active item; earlier ones were
--    superseded by the events that followed them.
with ranked as (
  select
    id,
    row_number() over (
      partition by annual_return_case_id
      order by created_at desc, sla_started_at desc, id desc
    ) as position
  from work_items
  where case_type = 'annual_return'
    and status in ('open', 'in_progress', 'blocked')
)
update work_items wi
set status = 'completed',
    completed_at = now(),
    version = wi.version + 1,
    updated_at = now()
from ranked
where wi.id = ranked.id
  and ranked.position > 1;
