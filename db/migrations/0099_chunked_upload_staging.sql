-- H5: chunked uploads staged in Postgres.
-- Vercel Functions refuse request bodies over 4.5 MB, so a file sent whole as
-- base64 in one server-fn POST failed above ~3.3 MB. The browser now sends
-- 2 MiB chunks; the server stages them here and the existing finalize step
-- assembles them and runs the unchanged size/checksum/storage path.

-- Document chunks belong to an upload intent. Rows are deleted by a successful
-- finalize and by the expired-upload sweep; the cascade covers any intent row
-- that is ever removed outright.
create table if not exists document_upload_chunks (
  intent_id uuid not null references document_upload_intents(id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0 and chunk_index < 64),
  bytes bytea not null,
  byte_length integer not null check (byte_length > 0 and byte_length <= 2097152),
  created_at timestamptz not null default now(),
  primary key (intent_id, chunk_index),
  check (octet_length(bytes) = byte_length)
);

-- The NAR workbook import has no upload intent, so it gets an equivalent
-- short-lived session owned by the Admin who opened it.
create table if not exists nar_import_upload_sessions (
  id uuid primary key default gen_random_uuid(),
  auth_user_id text not null,
  created_by uuid not null references users(id),
  file_name text not null check (length(file_name) between 1 and 255),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 26214400),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists nar_import_upload_sessions_expiry_idx
  on nar_import_upload_sessions (expires_at);

create table if not exists nar_import_upload_chunks (
  session_id uuid not null references nar_import_upload_sessions(id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0 and chunk_index < 64),
  bytes bytea not null,
  byte_length integer not null check (byte_length > 0 and byte_length <= 2097152),
  created_at timestamptz not null default now(),
  primary key (session_id, chunk_index),
  check (octet_length(bytes) = byte_length)
);

revoke all on document_upload_chunks, nar_import_upload_sessions, nar_import_upload_chunks
  from public;
