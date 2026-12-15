set local lock_timeout = '5s';
create table client_response_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('details_confirmation','deadline_acknowledgement')),
  title text not null check (length(btrim(title)) between 1 and 180),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and octet_length(snapshot::text) <= 4096),
  status text not null default 'open' check (status in ('open','submitted','revoked')),
  expires_at timestamptz not null,
  created_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  submitted_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references users(id) on delete restrict,
  response_name text check (response_name is null or length(btrim(response_name)) between 1 and 120),
  response_choice text check (response_choice is null or response_choice in ('confirmed','correction','acknowledged','delayed')),
  response_note text check (response_note is null or length(btrim(response_note)) <= 1000),
  check (
    (status = 'open' and submitted_at is null and revoked_at is null and revoked_by is null
      and response_name is null and response_choice is null and response_note is null)
    or
    (status = 'submitted' and submitted_at is not null and revoked_at is null and revoked_by is null
      and response_name is not null and response_choice is not null)
    or
    (status = 'revoked' and revoked_at is not null and revoked_by is not null
      and submitted_at is null and response_name is null and response_choice is null and response_note is null)
  ),
  check (response_choice is null or kind = 'details_confirmation' and response_choice in ('confirmed','correction')
    or kind = 'deadline_acknowledgement' and response_choice in ('acknowledged','delayed')),
  check (response_choice is null or response_choice in ('confirmed','acknowledged') or length(btrim(coalesce(response_note,''))) >= 2)
);
create index client_response_requests_company_idx on client_response_requests(company_id,created_at desc);
create index client_response_requests_open_idx on client_response_requests(expires_at) where status='open';
revoke all on client_response_requests from public;
