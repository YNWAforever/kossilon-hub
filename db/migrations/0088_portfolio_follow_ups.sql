-- Internal only. No subscriptions to dispatch, client-facing timelines or reminder queues.
set local lock_timeout = '5s';
create table portfolio_follow_up_events (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams(id),
  company_id uuid not null references companies(id),
  subject_kind text not null check (subject_kind in ('filing','renewal','company')),
  subject_id uuid not null,
  renewal_date date,
  revision integer not null check (revision > 0),
  actor_id uuid not null references users(id),
  assignee_id uuid not null references users(id),
  action text not null check (action in ('start','assign','acknowledge','note','block','resume','reschedule','requestReview','return','complete')),
  status text not null check (status in ('open','blocked','review','done')),
  due_date date not null,
  pending boolean not null,
  requested_by uuid references users(id),
  note text check (length(btrim(note)) between 1 and 1000),
  created_at timestamptz not null default clock_timestamp(),
  check ((subject_kind='renewal') = (renewal_date is not null)),
  check (subject_kind<>'company' or subject_id=company_id),
  check ((status='review') = (requested_by is not null)),
  check (not pending or status in ('open','blocked')),
  check (action='acknowledge' or note is not null),
  unique nulls not distinct (company_id,team_id,subject_kind,subject_id,renewal_date,revision)
);
revoke all on portfolio_follow_up_events from public;
