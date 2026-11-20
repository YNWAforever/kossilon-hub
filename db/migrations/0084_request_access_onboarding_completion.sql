-- Approval and confirmation of identity provisioning are separate decisions.
alter table request_access_requests
  add column onboarding_completed_at timestamptz,
  add column onboarding_completed_by text,
  add constraint request_access_onboarding_completion_agrees check (
    (onboarding_completed_at is null and onboarding_completed_by is null)
    or (
      status = 'approved'
      and onboarding_completed_at is not null
      and onboarding_completed_by is not null
      and btrim(onboarding_completed_by) <> ''
      and onboarding_completed_at >= reviewed_at
    )
  );

create index request_access_review_queue_idx
  on request_access_requests (created_at, id)
  where status = 'pending';

create index request_access_onboarding_queue_idx
  on request_access_requests (created_at, id)
  where status = 'approved' and onboarding_completed_at is null;
