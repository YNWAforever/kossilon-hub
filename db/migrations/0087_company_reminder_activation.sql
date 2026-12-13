-- A NULL activation means paused, including for every existing company. Each
-- approval gets a new ID so a previous queue entry cannot outlive a pause.
set local lock_timeout = '5s';
alter table companies
  add column reminder_activation_id uuid,
  add column reminder_revision bigint not null default 0;

-- Only scheduled customer reminders. Do not touch staff alerts, manual
-- correspondence, exhausted attempts or calls that may already be on the wire.
create function cancel_unstarted_company_reminders(target uuid)
returns void language sql set search_path = public as $$
  update notification_outbox set status='cancelled',updated_at=clock_timestamp(),
    last_error_code='company_reminders_paused',last_error_message='Company automation paused'
  where (target is null or company_id=target)
    and notification_type in (
      'annual_return_reminder_1_month','annual_return_reminder_2_week','annual_return_reminder_1_week',
      'service_subscription_reminder_1_month','service_subscription_reminder_2_week','service_subscription_reminder_1_week'
    )
    and redacted_at is null and dispatch_started_attempt is null
    and (status in ('pending','processing') or (status='failed' and attempt_count<max_attempts));
$$;

select cancel_unstarted_company_reminders(null);

create function guard_company_reminders() returns trigger language plpgsql set search_path = public as $$
begin
  if new.status <> 'active' or new.data_origin <> 'client' then
    new.reminder_activation_id := null;
  end if;
  if new.reminder_activation_id is distinct from old.reminder_activation_id
     or new.reminder_revision is distinct from old.reminder_revision then
    new.reminder_revision := old.reminder_revision + 1;
    perform cancel_unstarted_company_reminders(new.id);
  end if;
  return new;
end;
$$;
create trigger guard_company_reminders before update of reminder_activation_id,reminder_revision,status,data_origin
  on companies for each row execute function guard_company_reminders();

-- All contact write paths, including the existing client editor, share this
-- rule. Editing an unrelated secondary contact never changes the policy.
create function pause_after_primary_change() returns trigger language plpgsql set search_path = public as $$
declare
  before_id uuid;
  after_id uuid;
  target uuid;
begin
  if tg_op='UPDATE' and
    (old.company_id,old.is_primary,old.name,old.role,old.email,old.phone)
    is not distinct from (new.company_id,new.is_primary,new.name,new.role,new.email,new.phone)
  then return null; end if;
  if tg_op <> 'INSERT' and old.is_primary then before_id := old.company_id; end if;
  if tg_op <> 'DELETE' and new.is_primary then after_id := new.company_id; end if;
  for target in select distinct x from unnest(array[before_id,after_id]) x where x is not null order by x
  loop
    update companies set reminder_activation_id=null,reminder_revision=reminder_revision+1
    where id=target;
  end loop;
  return null;
end;
$$;
create trigger pause_after_primary_change after insert or update or delete on company_contacts
  for each row execute function pause_after_primary_change();
