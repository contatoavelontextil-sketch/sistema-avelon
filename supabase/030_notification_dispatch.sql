begin;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
create table public.notification_dispatch_state(singleton boolean primary key default true check(singleton),lease_until timestamptz not null default '-infinity');
insert into public.notification_dispatch_state(singleton) values(true);
alter table public.notification_dispatch_state enable row level security;
revoke all on public.notification_dispatch_state from public,anon,authenticated;
create function public.notification_dispatch_lease() returns boolean language plpgsql security definer set search_path=public,pg_temp as $$begin
 update public.notification_dispatch_state set lease_until=clock_timestamp()+interval '20 seconds' where singleton and lease_until<clock_timestamp();return found;
end $$;
revoke all on function public.notification_dispatch_lease() from public,anon,authenticated;
grant execute on function public.notification_dispatch_lease() to service_role;
create function public.notification_dispatch_permissions(p_recipient uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('active',active,'is_owner',is_owner,'role',role,'permissions',permissions) from public.profiles where id=p_recipient
$$;
revoke all on function public.notification_dispatch_permissions(uuid) from public,anon,authenticated;
grant execute on function public.notification_dispatch_permissions(uuid) to service_role;
create function public.notification_dispatch() returns void language plpgsql security definer set search_path=public,pg_temp as $$declare secret text;begin
 if not exists(select 1 from public.app_notifications where visible and pushed_at is null) then return;end if;
 select dispatch_secret into secret from public.notification_push_config where singleton;
 if secret is null then return;end if;
 perform net.http_post(url:='https://gghclidwfawpniuwtuyy.supabase.co/functions/v1/avelon-notifications',headers:=jsonb_build_object('Content-Type','application/json','x-avelon-dispatch',secret),body:='{}'::jsonb,timeout_milliseconds:=15000);
end $$;
revoke all on function public.notification_dispatch() from public,anon,authenticated;
create function public.notification_queue_push() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$begin
 if NEW.visible and coalesce(current_setting('avelon.push_queued',true),'')<>'1' then
  perform set_config('avelon.push_queued','1',true);perform public.notification_dispatch();
 end if;return NEW;
end $$;
revoke all on function public.notification_queue_push() from public,anon,authenticated;
create trigger avelon_push_queue after insert on public.app_notifications for each row execute function public.notification_queue_push();
select cron.schedule('avelon-notification-retry','* * * * *','select public.notification_dispatch()');
-- 11:00 UTC = 08:00 in São Paulo. Unique per-day reminder keys prevent repeats.
select cron.schedule('avelon-daily-reminders','0 11 * * *','select public.notification_reminders()');
commit;
