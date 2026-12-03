-- Usar solo después de corregir el incidente y revisar el esquema efectivo.
-- Nunca restablece escrituras directas en las tablas personales.
begin;
grant execute on function public.beta_apply_operations(jsonb,bigint,uuid) to authenticated;
grant execute on function public.delete_my_account(text,uuid) to authenticated;
grant execute on function public.beta_admin_update_user_access(uuid,text,integer,text,uuid,uuid) to authenticated;
grant insert,update,delete on public.app_announcements to authenticated;
commit;
