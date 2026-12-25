set local lock_timeout = '5s';

-- Expiry marks an upload intent dead, but deleting its stored object is a
-- separate external side effect. Track that second fact on the row so a failed
-- or interrupted storage deletion remains retryable without repeating forever
-- after it succeeds.
alter table document_upload_intents add column if not exists object_deleted_at timestamptz;

create index if not exists document_upload_intents_object_cleanup_idx
  on document_upload_intents (expires_at, id)
  where status = 'expired' and document_id is null and object_deleted_at is null;
