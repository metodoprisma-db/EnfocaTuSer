-- Aplicar después de beta_operations. Las mutaciones administrativas exigen MFA.
begin;
create table beta_private.admin_actions (
  request_id uuid primary key,
  actor_id uuid,
  target_id uuid,
  request_hash text not null,
  result jsonb not null,
  previous_access jsonb not null,
  created_at timestamptz not null default now()
);
alter table beta_private.admin_actions enable row level security;
alter table beta_private.admin_actions force row level security;
revoke all on beta_private.admin_actions from public, anon, authenticated;
create index beta_admin_actions_actor_created_idx on beta_private.admin_actions(actor_id,created_at desc);

create or replace function public.beta_admin_update_user_access(
  p_target_user_id uuid,
  p_plan_type text,
  p_add_days integer,
  p_new_role text,
  p_request_id uuid,
  p_actor_id uuid
)
returns table(id uuid,role text,plan_type text,subscription_status text,access_until timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := beta_private.require_user();
  v_existing beta_private.admin_actions;
  v_before jsonb; v_after jsonb; v_hash text;
begin
  if p_actor_id is distinct from v_actor then
    raise exception 'La cuenta cambió antes de administrar accesos.' using errcode = '28000'; end if;
  if not exists(select 1 from public.profiles where profiles.id = v_actor and profiles.role = 'admin')
    or auth.jwt()->>'aal' is distinct from 'aal2' then
    raise exception 'Confirma el segundo factor de tu cuenta administradora.' using errcode = '42501'; end if;
  if p_request_id is null or p_target_user_id is null then
    raise exception 'Falta identificar la operación o la usuaria.' using errcode = '22023'; end if;
  if p_plan_type is not null and p_plan_type not in ('free_beta','trial','promo_pass','member','lifetime')
    or p_add_days is not null and p_add_days not in (7,30,60,90)
    or p_new_role is not null and p_new_role not in ('user','admin')
    or p_plan_type is null and p_add_days is null and p_new_role is null then
    raise exception 'La modificación de acceso no es válida.' using errcode = '22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('beta:admins',0));
  if not exists(select 1 from public.profiles where profiles.id = v_actor and profiles.role = 'admin') then
    raise exception 'Tu cuenta ya no tiene permiso para administrar accesos.' using errcode = '42501'; end if;
  v_hash := encode(sha256(convert_to(jsonb_build_object('target',p_target_user_id,'plan',p_plan_type,'days',p_add_days,'role',p_new_role)::text,'UTF8')),'hex');
  select * into v_existing from beta_private.admin_actions where request_id = p_request_id;
  if found then
    if v_existing.actor_id is distinct from v_actor or v_existing.request_hash <> v_hash then
      raise exception 'El identificador ya pertenece a otra operación.' using errcode = '22023'; end if;
    return query select r.id,r.role,r.plan_type,r.subscription_status,r.access_until
      from jsonb_to_record(v_existing.result) as r(id uuid,role text,plan_type text,subscription_status text,access_until timestamptz);
    return;
  end if;
  select jsonb_build_object('role',p.role,'plan_type',p.plan_type,'subscription_status',p.subscription_status,'access_until',p.access_until)
  into v_before from public.profiles p where p.id = p_target_user_id for update;
  if not found then raise exception 'No encontramos la usuaria seleccionada.' using errcode = 'P0002'; end if;
  if p_new_role = 'user' and v_before->>'role' = 'admin'
    and (select count(*) from public.profiles where profiles.role = 'admin') <= 1 then
    raise exception 'Debe quedar al menos una cuenta administradora.' using errcode = '42501'; end if;
  update public.profiles p set plan_type = coalesce(p_plan_type,p.plan_type),
    access_until = case when p_plan_type = 'lifetime' then p.access_until
      when p_add_days is not null then greatest(p.access_until,now())+pg_catalog.make_interval(days=>p_add_days) else p.access_until end,
    subscription_status = case when p_plan_type = 'trial' then 'trial'
      when p_plan_type is not null or p_add_days is not null then 'active' else p.subscription_status end,
    role = coalesce(p_new_role,p.role)
  where p.id = p_target_user_id;
  select jsonb_build_object('id',p.id,'role',p.role,'plan_type',p.plan_type,'subscription_status',p.subscription_status,'access_until',p.access_until)
  into v_after from public.profiles p where p.id = p_target_user_id;
  insert into beta_private.admin_actions(request_id,actor_id,target_id,request_hash,result,previous_access)
  values(p_request_id,v_actor,p_target_user_id,v_hash,v_after,v_before);
  return query select r.id,r.role,r.plan_type,r.subscription_status,r.access_until
    from jsonb_to_record(v_after) as r(id uuid,role text,plan_type text,subscription_status text,access_until timestamptz);
end;
$$;
revoke all on function public.beta_admin_update_user_access(uuid,text,integer,text,uuid,uuid) from public, anon;
grant execute on function public.beta_admin_update_user_access(uuid,text,integer,text,uuid,uuid) to authenticated;

-- Cierra la vía anterior sin idempotencia ni segundo factor, incluso desde un
-- cliente antiguo. Conserva firma para que el error sea comprensible.
create or replace function public.admin_update_user_access(
  p_target_user_id uuid,p_plan_type text default null,p_add_days integer default null,p_new_role text default null
)
returns table(id uuid,role text,plan_type text,subscription_status text,access_until timestamptz)
language plpgsql security definer set search_path = ''
as $$ begin
  perform beta_private.require_user();
  raise exception 'Actualiza la aplicación y confirma el segundo factor para administrar accesos.' using errcode = '0A000';
end; $$;
revoke all on function public.admin_update_user_access(uuid,text,integer,text) from public, anon, authenticated;

-- Guard restrictivo: políticas permisivas previas no pueden eludir MFA.
create policy beta_announcements_insert_guard on public.app_announcements as restrictive for insert to authenticated
with check ((select public.beta_session_active()) and (select auth.jwt()->>'aal') = 'aal2'
  and exists(select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
create policy beta_announcements_update_guard on public.app_announcements as restrictive for update to authenticated
using ((select public.beta_session_active()) and (select auth.jwt()->>'aal') = 'aal2'
  and exists(select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'admin'))
with check ((select public.beta_session_active()) and (select auth.jwt()->>'aal') = 'aal2'
  and exists(select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
create policy beta_announcements_delete_guard on public.app_announcements as restrictive for delete to authenticated
using ((select public.beta_session_active()) and (select auth.jwt()->>'aal') = 'aal2'
  and exists(select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'admin'));

-- Tamaños de anuncios limitados también en la vía directa, no solo frontend.
alter table public.app_announcements add constraint beta_announcement_size check (
  length(title) <= 200 and length(message) <= 5000 and length(coalesce(cta_label,'')) <= 200
  and length(coalesce(cta_url,'')) <= 2048
  and (cta_url is null or cta_url ~ '^https://[^[:space:]]+$')
) not valid;
create or replace function public.admin_get_dashboard_stats()
returns table (
  total_users bigint,
  active_last_7_days bigint,
  gift_unlocked_count bigint,
  completed_path_count bigint,
  total_pauses bigint
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform beta_private.require_user();
  if auth.uid() is null or not exists (
    select 1
    from public.profiles as caller
    where caller.id = auth.uid()
      and caller.role = 'admin'
  ) then
    raise exception 'Acceso reservado al equipo administrador.' using errcode = '42501';
  end if;

  return query
  select
    (select count(*) from public.profiles),
    (
      select count(*)
      from public.profiles as profile
      where profile.last_active_date >= current_date - 6
    ),
    (
      select count(*)
      from public.profiles as profile
      where profile.gift_unlocked_at is not null
    ),
    (
      select count(distinct progress.user_id)
      from public.user_progress as progress
      where progress.item_type = 'discovery'
        and progress.item_index = 14
    ),
    (select count(*) from public.practice_sessions);
end;
$$;
create or replace function public.admin_list_users(p_search text default '')
returns table (
  id uuid,
  display_name text,
  email text,
  billing_email text,
  role text,
  completed_steps bigint,
  current_step integer,
  presence_days_count integer,
  current_rhythm_count integer,
  plan_type text,
  subscription_status text,
  access_until timestamptz,
  last_active_date date,
  gift_unlocked_at timestamptz,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_search text := lower(trim(coalesce(p_search, '')));
begin
  perform beta_private.require_user();
  if auth.uid() is null or not exists (
    select 1
    from public.profiles as caller
    where caller.id = auth.uid()
      and caller.role = 'admin'
  ) then
    raise exception 'Acceso reservado al equipo administrador.' using errcode = '42501';
  end if;

  return query
  select
    profile.id,
    profile.display_name,
    profile.email,
    profile.billing_email,
    profile.role,
    coalesce(progress.completed_steps, 0)::bigint,
    case
      when coalesce(progress.completed_steps, 0) >= 15 then 15
      else coalesce(progress.completed_steps, 0)::integer + 1
    end as current_step,
    profile.presence_days_count,
    profile.current_rhythm_count,
    profile.plan_type,
    profile.subscription_status,
    profile.access_until,
    profile.last_active_date,
    profile.gift_unlocked_at,
    profile.created_at
  from public.profiles as profile
  left join lateral (
    select count(*) as completed_steps
    from public.user_progress as item
    where item.user_id = profile.id
      and item.item_type = 'discovery'
  ) as progress on true
  where v_search = ''
    or position(v_search in lower(coalesce(profile.display_name, ''))) > 0
    or position(v_search in lower(profile.email)) > 0
    or position(v_search in lower(coalesce(profile.billing_email, ''))) > 0
  order by profile.created_at desc, profile.id;
end;
$$;
create or replace function public.beta_admin_list_users(
  p_search text default '',p_limit integer default 50,
  p_before_created_at timestamptz default null,p_before_id uuid default null
)
returns table (
  id uuid,
  display_name text,
  email text,
  billing_email text,
  role text,
  completed_steps bigint,
  current_step integer,
  presence_days_count integer,
  current_rhythm_count integer,
  plan_type text,
  subscription_status text,
  access_until timestamptz,
  last_active_date date,
  gift_unlocked_at timestamptz,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_search text := lower(trim(coalesce(p_search, '')));
begin
  perform beta_private.require_user();
  if p_limit is null or p_limit < 1 or p_limit > 100 or length(coalesce(p_search,'')) > 200
    or (p_before_created_at is null) <> (p_before_id is null) then
    raise exception 'La página solicitada no es válida.' using errcode = '22023'; end if;
  if auth.uid() is null or not exists (
    select 1
    from public.profiles as caller
    where caller.id = auth.uid()
      and caller.role = 'admin'
  ) then
    raise exception 'Acceso reservado al equipo administrador.' using errcode = '42501';
  end if;

  return query
  select
    profile.id,
    profile.display_name,
    profile.email,
    profile.billing_email,
    profile.role,
    coalesce(progress.completed_steps, 0)::bigint,
    case
      when coalesce(progress.completed_steps, 0) >= 15 then 15
      else coalesce(progress.completed_steps, 0)::integer + 1
    end as current_step,
    profile.presence_days_count,
    profile.current_rhythm_count,
    profile.plan_type,
    profile.subscription_status,
    profile.access_until,
    profile.last_active_date,
    profile.gift_unlocked_at,
    profile.created_at
  from public.profiles as profile
  left join lateral (
    select count(*) as completed_steps
    from public.user_progress as item
    where item.user_id = profile.id
      and item.item_type = 'discovery'
  ) as progress on true
  where (v_search = ''
    or position(v_search in lower(coalesce(profile.display_name, ''))) > 0
    or position(v_search in lower(profile.email)) > 0
    or position(v_search in lower(coalesce(profile.billing_email, ''))) > 0)
    and (p_before_created_at is null or (profile.created_at,profile.id) < (p_before_created_at,p_before_id))
  order by profile.created_at desc, profile.id desc
  limit p_limit;
end;
$$;
revoke all on function public.beta_admin_list_users(text,integer,timestamptz,uuid) from public,anon;
grant execute on function public.beta_admin_list_users(text,integer,timestamptz,uuid) to authenticated;
revoke all on function public.admin_list_users(text) from public,anon,authenticated;
revoke all on function public.admin_get_dashboard_stats() from public,anon;
grant execute on function public.admin_get_dashboard_stats() to authenticated;
create index beta_profiles_created_cursor_idx on public.profiles(created_at desc,id desc);

commit;
