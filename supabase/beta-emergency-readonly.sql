-- Procedimiento manual de emergencia, no una migración automática.
-- Revisar permisos reales antes de aplicar. Conserva datos, recibos y borrados.
begin;
revoke execute on function public.beta_apply_operations(jsonb,bigint,uuid) from authenticated;
revoke execute on function public.delete_my_account(text,uuid) from authenticated;
revoke execute on function public.beta_admin_update_user_access(uuid,text,integer,text,uuid,uuid) from authenticated;
revoke insert,update,delete on public.app_announcements from authenticated;
commit;
