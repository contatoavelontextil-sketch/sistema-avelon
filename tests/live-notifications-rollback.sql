begin;
select set_config('request.jwt.claim.sub',public.workspace_owner()::text,true);
do $$
declare before_count bigint;after_count bigint;test_id uuid:=gen_random_uuid();inbox jsonb;
begin
 select count(*) into before_count from public.app_notifications;
 insert into public.clients(id,name,kind,document,phone,email,address) values(test_id,'TESTE TRANSACIONAL NOTIFICAÇÕES','PF','','','','');
 if not exists(select 1 from public.app_notifications where entity_id=test_id and module='clients' and recipient_id=public.workspace_owner() and title='Cliente cadastrado') then raise exception 'Evento de cliente ausente';end if;
 update public.clients set name='TESTE TRANSACIONAL ALTERADO' where id=test_id;
 if not exists(select 1 from public.app_notifications where entity_id=test_id and title='Cliente atualizado') then raise exception 'Atualização não notificada';end if;
 inbox:=public.notification_inbox();if (inbox->>'unread')::integer<2 then raise exception 'Contador de não lidas divergente';end if;
 perform public.notification_read((select max(id) from public.app_notifications where entity_id=test_id));
 if not exists(select 1 from public.app_notifications where entity_id=test_id and read_at is not null) then raise exception 'Leitura não registrada';end if;
 if has_table_privilege('anon','public.app_notifications','select') or has_table_privilege('authenticated','public.notification_push_config','select') or has_table_privilege('authenticated','public.notification_devices','select') then raise exception 'Dados privados expostos';end if;
 if has_function_privilege('authenticated','public.notification_emit(text,text,text,text,uuid,boolean,text,text)','execute') then raise exception 'Emissão indevida liberada';end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='app_notifications') then raise exception 'Realtime não publicado';end if;
 begin perform public.notification_device('{"endpoint":"http://127.0.0.1/private","keys":{"p256dh":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","auth":"aaaaaaaaaaaaaaaaaaaa"}}','teste');raise exception 'Endpoint perigoso aceito';exception when others then if SQLERRM='Endpoint perigoso aceito' then raise;end if;end;
 perform public.notification_reminders();select count(*) into before_count from public.app_notifications where kind='reminder';perform public.notification_reminders();select count(*) into after_count from public.app_notifications where kind='reminder';if before_count<>after_count then raise exception 'Lembretes duplicados';end if;
end $$;
select 'PASSOU — eventos, leitura, permissões, lembretes e publicação. Nenhum dado de teste será gravado.' as resultado;
rollback;
