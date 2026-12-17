begin;
create table public.app_notifications (
 id bigint generated always as identity primary key,
 user_id uuid not null default public.workspace_owner(),
 recipient_id uuid not null references public.profiles(id),
 actor_id uuid references auth.users(id), module text not null,
 title text not null, body text not null, route text not null,
 entity_id uuid, visible boolean not null default true,
 kind text not null default 'movement' check(kind in('movement','reminder','access')),
 dedup_key text, read_at timestamptz, pushed_at timestamptz,
 created_at timestamptz not null default clock_timestamp(),
 unique(recipient_id,dedup_key)
);
create index app_notifications_inbox on public.app_notifications(recipient_id,id desc);
create index app_notifications_outbox on public.app_notifications(id) where pushed_at is null and visible;
alter table public.app_notifications enable row level security;
revoke all on public.app_notifications from public,anon,authenticated;
grant select on public.app_notifications to authenticated;
create function public.notification_allowed(p_recipient uuid,p_module text) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select active and (p_module='sync' or is_owner or coalesce((permissions->p_module->>'view')::boolean,role='admin')) from public.profiles where id=p_recipient),false)
$$;
revoke all on function public.notification_allowed(uuid,text) from public,anon;
grant execute on function public.notification_allowed(uuid,text) to authenticated;
create policy own_notifications on public.app_notifications for select to authenticated
 using(recipient_id=auth.uid() and (public.notification_allowed(auth.uid(),module) or (kind='access' and exists(select 1 from public.profiles where id=auth.uid() and active))));
create function public.notification_read(p_id bigint default null) returns void
language plpgsql security definer set search_path=public,pg_temp as $$begin
 if not public.is_active() then raise exception 'Entre novamente';end if;
 update public.app_notifications set read_at=clock_timestamp() where recipient_id=auth.uid() and read_at is null and (p_id is null or id=p_id);
end $$;
revoke all on function public.notification_read(bigint) from public,anon;
grant execute on function public.notification_read(bigint) to authenticated;
create function public.notification_inbox() returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$begin
 if not public.is_active() then raise exception 'Entre novamente';end if;
 return jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(n) order by n.id desc) from (select * from public.app_notifications where recipient_id=auth.uid() and visible and (public.notification_allowed(auth.uid(),module) or kind='access') order by id desc limit 100) n),'[]'::jsonb),
 'unread',(select count(*) from public.app_notifications where recipient_id=auth.uid() and visible and read_at is null and (public.notification_allowed(auth.uid(),module) or kind='access')),
 'cursor',coalesce((select max(id)::text from public.app_notifications where recipient_id=auth.uid() and (public.notification_allowed(auth.uid(),module) or kind='access')),'0'));
end $$;
revoke all on function public.notification_inbox() from public,anon;
grant execute on function public.notification_inbox() to authenticated;

create table public.notification_push_config (
 singleton boolean primary key default true check(singleton),
 public_key text not null, private_key text not null, dispatch_secret text not null
);
create table public.notification_devices (
 id uuid primary key default gen_random_uuid(), recipient_id uuid not null references public.profiles(id),
 endpoint text unique not null, subscription jsonb not null,
 device_name text not null default '', active boolean not null default true,
 updated_at timestamptz not null default now()
);
alter table public.notification_push_config enable row level security;
alter table public.notification_devices enable row level security;
revoke all on public.notification_push_config,public.notification_devices from public,anon,authenticated;
grant all on public.notification_push_config,public.notification_devices,public.app_notifications to service_role;
create function public.notification_public_key() returns text language plpgsql stable security definer set search_path=public,pg_temp as $$begin
 if not public.is_active() then raise exception 'Entre novamente';end if;
 return (select public_key from public.notification_push_config where singleton);
end $$;
create function public.notification_device(p_subscription jsonb,p_name text default '') returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$declare endpoint text:=p_subscription->>'endpoint';result uuid;begin
 if not public.is_active() then raise exception 'Entre novamente';end if;
 if octet_length(p_subscription::text)>10000 or endpoint is null or endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-zA-Z0-9-]+\.)*notify\.windows\.com|([a-zA-Z0-9-]+\.)*push\.apple\.com)/' or length(coalesce(p_subscription#>>'{keys,p256dh}',''))<40 or length(coalesce(p_subscription#>>'{keys,auth}',''))<10 then raise exception 'Inscrição de notificações inválida';end if;
 insert into public.notification_devices(recipient_id,endpoint,subscription,device_name) values(auth.uid(),endpoint,p_subscription,left(p_name,150))
 on conflict(endpoint) do update set recipient_id=auth.uid(),subscription=excluded.subscription,device_name=excluded.device_name,active=true,updated_at=clock_timestamp() returning id into result;
 return result;
end $$;
create function public.notification_device_remove(p_endpoint text) returns void language plpgsql security definer set search_path=public,pg_temp as $$begin
 update public.notification_devices set active=false,updated_at=clock_timestamp() where recipient_id=auth.uid() and endpoint=p_endpoint;
end $$;
revoke all on function public.notification_public_key(),public.notification_device(jsonb,text),public.notification_device_remove(text) from public,anon;
grant execute on function public.notification_public_key(),public.notification_device(jsonb,text),public.notification_device_remove(text) to authenticated;

create function public.notification_emit(p_module text,p_title text,p_body text,p_route text,p_entity uuid,p_visible boolean default true,p_kind text default 'movement',p_dedup text default null) returns void
language plpgsql security definer set search_path=public,pg_temp as $$begin
 insert into public.app_notifications(user_id,recipient_id,actor_id,module,title,body,route,entity_id,visible,kind,dedup_key)
 select public.workspace_owner(),p.id,auth.uid(),p_module,left(p_title,200),left(p_body,1500),p_route,p_entity,p_visible,p_kind,p_dedup
 from public.profiles p where public.notification_allowed(p.id,p_module)
 on conflict(recipient_id,dedup_key) do nothing;
end $$;
revoke all on function public.notification_emit(text,text,text,text,uuid,boolean,text,text) from public,anon,authenticated;
create function public.notification_stage_name(p_stage text) returns text language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select x->>'label' from public.settings s cross join lateral jsonb_array_elements(coalesce(s.data#>'{production,stages}',public.default_stages())) x where s.user_id=public.workspace_owner() and x->>'key'=p_stage limit 1),p_stage)
$$;
revoke all on function public.notification_stage_name(text) from public,anon,authenticated;
create function public.notification_record_change() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare row_data jsonb;module text;route text;label text;name text;detail text;visible boolean:=true;entity uuid;verb text;
begin
 if TG_OP='UPDATE' and to_jsonb(NEW)=to_jsonb(OLD) then return NEW;end if;
 row_data:=case when TG_OP='DELETE' then to_jsonb(OLD) else to_jsonb(NEW) end;
 entity:=nullif(row_data->>'id','')::uuid;
 verb:=case TG_OP when 'INSERT' then 'cadastrado' when 'DELETE' then 'removido' else 'atualizado' end;
 case TG_TABLE_NAME
 when 'quotes' then module:='quotes';route:='quotes';label:='Orçamento';name:='#'||coalesce(row_data->>'base_number',row_data->>'number')||' · '||coalesce(row_data#>>'{client_snapshot,name}','Cliente');
  if TG_OP='INSERT' and (row_data->>'total')::numeric=0 then visible:=false;end if;
  if TG_OP='UPDATE' and NEW.stage is distinct from OLD.stage then detail:='Etapa alterada de '||public.notification_stage_name(OLD.stage)||' para '||public.notification_stage_name(NEW.stage)||'.';end if;
 when 'quote_items' then module:='quotes';route:='quotes';label:='Itens do orçamento';visible:=false;
 when 'clients' then module:='clients';route:='clients';label:='Cliente';name:=row_data->>'name';
 when 'suppliers' then module:='suppliers';route:='suppliers';label:='Fornecedor';name:=row_data->>'name';
 when 'products' then module:='products';route:='products';label:='Produto';name:=row_data->>'name';
 when 'fin_entries' then module:='finance';route:='finance';label:='Lançamento financeiro';name:=row_data->>'description';
 when 'fin_settlements' then module:='finance';route:='finance';entity:=(row_data->>'entry_id')::uuid;label:=case when coalesce((row_data->>'reversed')::boolean,false) then 'Estorno registrado' else 'Pagamento ou recebimento registrado' end;verb:='';
  select description into name from public.fin_entries where id=(row_data->>'entry_id')::uuid;detail:='Valor R$ '||replace(row_data->>'amount','.',',')||'; data '||(row_data->>'paid_on')||'.';
 when 'bank_accounts' then module:='bank';route:='bank';label:='Conta bancária';name:=row_data->>'name';
 when 'bank_lines' then module:='bank';route:='bank';label:='Conciliação bancária';name:=row_data->>'description';
 when 'recurring_expenses' then module:='finance';route:='finance';label:='Despesa recorrente';name:=row_data->>'description';
 when 'company_assets' then module:='assets';route:='assets';label:='Patrimônio';name:=row_data->>'name';
 when 'payment_receipts' then module:='receipts';route:='quotes';label:='Recibo';name:='#'||(row_data->>'number');
 when 'document_attachments' then module:='attachments';route:='finance';label:='Anexo';name:='Documento do sistema';
 when 'settings' then module:='sync';route:='settings';label:='Configurações';visible:=false;entity:=null;
 when 'profiles' then
  module:='users';route:='users';label:='Usuário ou acesso';name:=row_data->>'username';
  if TG_OP='UPDATE' then
   insert into public.app_notifications(user_id,recipient_id,actor_id,module,title,body,route,entity_id,visible,kind)
    values(public.workspace_owner(),(row_data->>'id')::uuid,auth.uid(),'users','Seu acesso foi atualizado','As permissões ou a política de sessão do seu acesso foram alteradas. O sistema verificará seu acesso novamente.','home',entity,true,'access');
  end if;
 else return coalesce(NEW,OLD);
 end case;
 perform public.notification_emit(module,trim(label||' '||verb),concat_ws(' ',nullif(name,''),nullif(detail,''),'Abra a área indicada para consultar os dados atualizados.'),route,entity,visible);
 -- Operations users must receive quote changes even without commercial access.
 if module='quotes' then
  insert into public.app_notifications(user_id,recipient_id,actor_id,module,title,body,route,entity_id,visible)
  select public.workspace_owner(),p.id,auth.uid(),'workflow','Pedido atualizado','Uma etapa ou informação do pedido mudou. Abra Pedidos e produção para consultar.','workflow',entity,visible from public.profiles p
   where public.notification_allowed(p.id,'workflow') and not public.notification_allowed(p.id,'quotes');
 end if;
 return coalesce(NEW,OLD);
end $$;
revoke all on function public.notification_record_change() from public,anon,authenticated;
do $$declare t text;begin
 foreach t in array array['quotes','quote_items','clients','suppliers','products','fin_entries','fin_settlements','bank_accounts','bank_lines','recurring_expenses','company_assets','payment_receipts','document_attachments','settings','profiles'] loop
  execute format('create trigger avelon_notification_change after insert or update or delete on public.%I for each row execute function public.notification_record_change()',t);
 end loop;
end $$;
-- Only this per-recipient, permission-filtered stream is replicated to browsers.
do $$begin
 if not exists(select 1 from pg_publication where pubname='supabase_realtime') then create publication supabase_realtime;end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='app_notifications') then alter publication supabase_realtime add table public.app_notifications;end if;
end $$;

create function public.notification_reminders() returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare e record;q record;day date:=(clock_timestamp() at time zone 'America/Sao_Paulo')::date;balance numeric;begin
 for e in select * from public.fin_entries where not voided and due_date<=day+1 loop
  select e.amount-coalesce(sum(amount),0) into balance from public.fin_settlements where entry_id=e.id and not reversed;
  if balance>0 then perform public.notification_emit('finance',case when e.kind='income' then 'Conta a receber' else 'Conta a pagar' end||case when e.due_date<day then ' vencida' when e.due_date=day then ' vence hoje' else ' vence amanhã' end,e.description||' · saldo R$ '||replace(balance::text,'.',',')||' · vencimento '||e.due_date||'. Confira o lançamento antes de realizar qualquer pagamento ou cobrança.','finance',e.id,true,'reminder','finance:'||e.id||':'||day);end if;
 end loop;
 for q in select * from public.quotes where superseded_by is null and stage in('production','cutting','personalization','sewing','ready','awaiting_balance') and delivery_date<=day+1 loop
  perform public.notification_emit('workflow',case when q.delivery_date<day then 'Pedido com prazo vencido' when q.delivery_date=day then 'Entrega prevista para hoje' else 'Entrega prevista para amanhã' end,'Pedido #'||coalesce(q.base_number,q.number)||' · '||(q.client_snapshot->>'name')||'. A data é uma previsão; confira as aprovações e o andamento antes de avisar o cliente.','workflow',q.id,true,'reminder','delivery:'||q.id||':'||day);
 end loop;
end $$;
revoke all on function public.notification_reminders() from public,anon,authenticated;
grant execute on function public.notification_reminders() to service_role;
commit;
