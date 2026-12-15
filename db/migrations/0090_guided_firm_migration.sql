set local lock_timeout = '5s';
create table portfolio_import_batches (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references users(id) on delete restrict,
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  token_sha256 text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  row_count integer not null check (row_count between 1 and 500),
  companies_created integer not null check (companies_created >= 0),
  filings_created integer not null check (filings_created >= 0),
  created_at timestamptz not null default clock_timestamp()
);
revoke all on portfolio_import_batches from public;
