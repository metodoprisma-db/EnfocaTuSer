-- Revisión manual obligatoria con beta-preflight.sql. Aplicar primero en staging.
-- No borra ni reinicia datos existentes. Los clientes anteriores quedan sin
-- escrituras directas: no restaurar esos permisos como mecanismo de rollback.
begin;

create schema if not exists beta_private;
revoke all on schema beta_private from public, anon, authenticated;

create table beta_private.sync_state (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  epoch bigint not null default 0 check (epoch >= 0),
  revision bigint not null default 0 check (revision >= 0),
  write_day date not null default current_date,
  writes_today integer not null default 0
);
create table beta_private.operation_receipts (
  user_id uuid not null references public.profiles(id) on delete cascade,
  operation_id uuid not null,
  payload_hash text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id)
);
create table beta_private.tombstones (
  user_id uuid not null references public.profiles(id) on delete cascade,
  entity_type text not null check (entity_type in ('journal', 'practice', 'progress')),
  entity_key text not null,
  deleted_at timestamptz not null default now(),
  primary key (user_id, entity_type, entity_key)
);
create table beta_private.limits (
  singleton boolean primary key default true check (singleton),
  notes_per_account integer not null default 5000 check (notes_per_account > 0),
  practices_per_account integer not null default 5000 check (practices_per_account > 0),
  operations_per_day integer not null default 1000 check (operations_per_day > 0),
  receipts_per_account integer not null default 100000 check (receipts_per_account > 0)
);
insert into beta_private.limits(singleton) values (true);
alter table beta_private.sync_state enable row level security;
alter table beta_private.sync_state force row level security;
alter table beta_private.operation_receipts enable row level security;
alter table beta_private.operation_receipts force row level security;
alter table beta_private.tombstones enable row level security;
alter table beta_private.tombstones force row level security;
alter table beta_private.limits enable row level security;
alter table beta_private.limits force row level security;
revoke all on all tables in schema beta_private from public, anon, authenticated;

-- El JWT puede seguir vigente tras revocarlo. Las operaciones y lecturas exigen
-- que su session_id todavía exista, pertenezca a la identidad y no haya vencido.
create or replace function public.beta_session_active()
returns boolean language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1 from auth.sessions s join auth.users u on u.id = s.user_id
    where s.user_id = auth.uid()
      and s.id::text = auth.jwt()->>'session_id'
      and (s.not_after is null or s.not_after > now())
      and u.email_confirmed_at is not null
  );
$$;
revoke all on function public.beta_session_active() from public, anon;
grant execute on function public.beta_session_active() to authenticated;

create or replace function beta_private.require_user()
returns uuid language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.beta_session_active() then
    raise exception 'La sesión venció o fue revocada. Vuelve a iniciar sesión.' using errcode = '28000';
  end if;
  return auth.uid();
end;
$$;
revoke all on function beta_private.require_user() from public, anon, authenticated;

-- Column grants sobreviven a REVOKE a nivel de tabla: revocarlos expresamente.
do $$
declare v_table text; v_column text;
begin
  foreach v_table in array array['profiles','user_progress','practice_sessions','journal_entries','user_assessments'] loop
    execute format('revoke all on table public.%I from public, anon, authenticated', v_table);
    for v_column in select a.attname from pg_attribute a
      where a.attrelid = format('public.%I', v_table)::regclass and a.attnum > 0 and not a.attisdropped
    loop
      execute format('revoke select (%I), insert (%I), update (%I), references (%I) on public.%I from public, anon, authenticated',
        v_column, v_column, v_column, v_column, v_table);
    end loop;
    execute format('grant select on table public.%I to authenticated', v_table);
    execute format('alter table public.%I enable row level security', v_table);
    execute format('alter table public.%I force row level security', v_table);
    execute format('create policy beta_read_guard on public.%I as restrictive for select to authenticated using ((select public.beta_session_active()) and (select auth.uid()) = %I)',
      v_table, case when v_table = 'profiles' then 'id' else 'user_id' end);
  end loop;
end;
$$;

-- NOT VALID conserva filas previas que requieran revisión, pero protege nuevas.
alter table public.practice_sessions add constraint beta_practice_owner_id_unique unique(user_id,id);
alter table public.journal_entries add constraint beta_journal_practice_owner_fk
  foreign key(user_id,practice_session_id) references public.practice_sessions(user_id,id) not valid;
alter table public.journal_entries add constraint beta_journal_size
  check (length(title) <= 200 and length(content) <= 20000) not valid;
alter table public.user_assessments add constraint beta_assessment_size
  check (length(reflection_note) <= 20000) not valid;
alter table public.practice_sessions add constraint beta_practice_size check (
  length(feeling) <= 200 and length(coalesce(situation,'')) <= 20000
  and length(coalesce(body_place,'')) <= 200
  and length(coalesce(release_note,'')) <= 20000
  and cardinality(thoughts_released) <= 50 and octet_length(thoughts_released::text) <= 20000
) not valid;

-- Beta explícita solo para cuentas nuevas. No altera planes ni pases existentes.
alter table public.profiles alter column plan_type set default 'free_beta';
alter table public.profiles alter column subscription_status set default 'active';
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare v_email text := lower(trim(new.email));
begin
  if v_email is null or v_email = '' then
    raise exception 'La cuenta necesita un correo válido.' using errcode = '22023';
  end if;
  insert into public.profiles(id,email,display_name)
  values(new.id,v_email,left(coalesce(nullif(new.raw_user_meta_data->>'display_name',''),
    nullif(new.raw_user_meta_data->>'full_name',''),split_part(v_email,'@',1)),200))
  on conflict(id) do nothing;
  return new;
end;
$$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- Reservar un correo declarado no acredita propiedad. Se conserva el dato
-- anterior para revisión; se deshabilita la vía de reclamación en esta beta.
create or replace function public.claim_billing_email(p_billing_email text)
returns text language plpgsql security definer set search_path = ''
as $$ begin
  perform beta_private.require_user();
  raise exception 'La vinculación de compras no está disponible en la beta.' using errcode = '0A000';
end; $$;
revoke all on function public.claim_billing_email(text) from public, anon, authenticated;

create or replace function public.beta_sync_status(p_owner_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := beta_private.require_user(); v_state beta_private.sync_state;
begin
  if p_owner_id is distinct from v_user then
    raise exception 'La cuenta cambió antes de consultar la sincronización.' using errcode = '28000'; end if;
  insert into beta_private.sync_state(user_id) values(v_user) on conflict do nothing;
  select * into v_state from beta_private.sync_state where user_id = v_user;
  return jsonb_build_object('epoch',v_state.epoch,'revision',v_state.revision);
end;
$$;
revoke all on function public.beta_sync_status(uuid) from public, anon;
grant execute on function public.beta_sync_status(uuid) to authenticated;

create or replace function public.beta_apply_operations(p_operations jsonb,p_epoch bigint,p_owner_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := beta_private.require_user();
  v_state beta_private.sync_state;
  v_limits beta_private.limits;
  v_op jsonb; v_record jsonb; v_id uuid; v_type text; v_key text;
  v_hash text; v_previous_hash text; v_practice uuid; v_link record;
  v_applied jsonb := '[]'; v_conflicts jsonb := '[]'; v_changed boolean := false;
  v_base_revision bigint; v_count integer; v_exists boolean; v_same boolean;
begin
  if p_owner_id is distinct from v_user then
    raise exception 'La cuenta cambió antes de sincronizar. Los cambios siguen en su cuenta original.' using errcode = '28000';
  end if;
  if jsonb_typeof(p_operations) is distinct from 'array'
    or jsonb_array_length(p_operations) > 100 or octet_length(p_operations::text) > 1048576 then
    raise exception 'La solicitud supera el tamaño permitido.' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('beta:'||v_user::text,0));
  insert into beta_private.sync_state(user_id) values(v_user) on conflict do nothing;
  select * into v_state from beta_private.sync_state where user_id = v_user for update;
  select * into v_limits from beta_private.limits where singleton;
  v_base_revision := v_state.revision;
  if v_state.write_day <> current_date then v_state.write_day := current_date; v_state.writes_today := 0; end if;

  for v_op in select value from jsonb_array_elements(p_operations) loop
    v_id := (v_op->>'id')::uuid; v_type := v_op->>'type'; v_record := v_op->'record';
    if v_id is null or jsonb_typeof(v_record) is distinct from 'object' then
      raise exception 'La operación no es válida.' using errcode = '22023';
    end if;
    v_hash := encode(sha256(convert_to(v_op::text,'UTF8')),'hex');
    select payload_hash into v_previous_hash from beta_private.operation_receipts where user_id = v_user and operation_id = v_id;
    if found then
      if v_previous_hash = v_hash then v_applied := v_applied || jsonb_build_array(v_id);
      else v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('operationId',v_id,'reason','operation_id_reused')); end if;
      continue;
    end if;
    if p_epoch is distinct from v_state.epoch then
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('operationId',v_id,'reason','epoch_mismatch')); continue;
    end if;
    if v_type in ('clearContent','resetProgress') and jsonb_array_length(p_operations) <> 1 then
      raise exception 'El borrado debe enviarse por separado.' using errcode = '22023';
    end if;
    if v_type in ('putAssessment','profile') and (v_op->>'expectedRevision')::bigint is distinct from v_base_revision then
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('operationId',v_id,'reason','revision_conflict')); continue;
    end if;
    if v_state.writes_today >= v_limits.operations_per_day then
      raise exception 'Llegaste al límite diario de cambios. Tus cambios pendientes siguen en este dispositivo.' using errcode = '54000';
    end if;
    if (select count(*) from beta_private.operation_receipts where user_id = v_user) >= v_limits.receipts_per_account then
      raise exception 'Necesitamos ampliar el límite de tu cuenta. Conserva una copia y escribe al equipo.' using errcode = '54000';
    end if;

    case v_type
      when 'putJournal' then
        v_practice := nullif(v_record->>'practiceSessionId','')::uuid;
        v_key := (v_record->>'id')::uuid::text;
        if not exists(select 1 from beta_private.tombstones where user_id = v_user and entity_type = 'journal' and entity_key = v_key) then
          if v_practice is not null and not exists(select 1 from public.practice_sessions where user_id = v_user and id = v_practice) then
            raise exception 'La pausa asociada no pertenece a tu cuenta.' using errcode = '23503';
          end if;
          select exists(select 1 from public.journal_entries where id = v_key::uuid), exists(
            select 1 from public.journal_entries where id = v_key::uuid and user_id = v_user
              and title = v_record->>'title' and content = v_record->>'content'
              and entry_type = v_record->>'entryType' and item_index is not distinct from (v_record->>'itemIndex')::smallint
              and practice_session_id is not distinct from v_practice and created_at = (v_record->>'createdAt')::timestamptz
          ) into v_exists,v_same;
          if v_exists and not v_same then
            v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('operationId',v_id,'reason','record_conflict')); continue;
          end if;
          if not v_exists then
            if (select count(*) from public.journal_entries where user_id = v_user) >= v_limits.notes_per_account then
              raise exception 'Llegaste al límite de notas de la beta. Conserva una copia y escribe al equipo.' using errcode = '54000'; end if;
            insert into public.journal_entries(id,user_id,entry_type,item_index,title,content,practice_session_id,created_at)
            values(v_key::uuid,v_user,v_record->>'entryType',(v_record->>'itemIndex')::smallint,
              v_record->>'title',v_record->>'content',v_practice,(v_record->>'createdAt')::timestamptz);
          end if;
        end if;
      when 'putPractice' then
        v_key := (v_record->>'id')::uuid::text;
        if not exists(select 1 from beta_private.tombstones where user_id = v_user and entity_type = 'practice' and entity_key = v_key) then
          select exists(select 1 from public.practice_sessions where id = v_key::uuid), exists(
            select 1 from public.practice_sessions where id = v_key::uuid and user_id = v_user
              and feeling = v_record->>'feeling' and coalesce(situation,'') = coalesce(v_record->>'situation','')
              and coalesce(body_place,'') = coalesce(v_record->>'bodyPlace','')
              and to_jsonb(thoughts_released) = coalesce(v_record->'thoughtsReleased','[]'::jsonb)
              and intensity_before = (v_record->>'intensityBefore')::smallint and intensity_after = (v_record->>'intensityAfter')::smallint
              and coalesce(release_note,'') = coalesce(v_record->>'releaseNote','') and created_at = (v_record->>'createdAt')::timestamptz
          ) into v_exists,v_same;
          if v_exists and not v_same then
            v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('operationId',v_id,'reason','record_conflict')); continue;
          end if;
          if not v_exists then
            if (select count(*) from public.practice_sessions where user_id = v_user) >= v_limits.practices_per_account then
              raise exception 'Llegaste al límite de pausas de la beta. Conserva una copia y escribe al equipo.' using errcode = '54000'; end if;
            insert into public.practice_sessions(id,user_id,feeling,situation,body_place,thoughts_released,intensity_before,intensity_after,release_note,created_at)
            values(v_key::uuid,v_user,v_record->>'feeling',v_record->>'situation',v_record->>'bodyPlace',
              array(select jsonb_array_elements_text(coalesce(v_record->'thoughtsReleased','[]'::jsonb))),
              (v_record->>'intensityBefore')::smallint,(v_record->>'intensityAfter')::smallint,
              v_record->>'releaseNote',(v_record->>'createdAt')::timestamptz);
          end if;
        end if;
      when 'putProgress' then
        v_key := (v_record->>'kind')||':'||((v_record->>'itemIndex')::smallint)::text;
        if coalesce((v_record->>'restore')::boolean,false) and exists(
          select 1 from beta_private.tombstones where user_id = v_user and entity_type = 'progress' and entity_key = v_key
        ) then
          if (v_op->>'expectedRevision')::bigint is distinct from v_base_revision then
            v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object('operationId',v_id,'reason','revision_conflict')); continue;
          end if;
          delete from beta_private.tombstones where user_id = v_user and entity_type = 'progress' and entity_key = v_key;
        end if;
        if not exists(select 1 from beta_private.tombstones where user_id = v_user and entity_type = 'progress' and entity_key = v_key) then
          insert into public.user_progress(id,user_id,item_type,item_index,completed_at)
          values((v_record->>'id')::uuid,v_user,v_record->>'kind',(v_record->>'itemIndex')::smallint,(v_record->>'completedAt')::timestamptz)
          on conflict(user_id,item_type,item_index) do nothing;
        end if;
      when 'putAssessment' then
        insert into public.user_assessments(id,user_id,stage,calm_score,self_kindness_score,clarity_score,peace_score,reflection_note,created_at)
        values((v_record->>'id')::uuid,v_user,v_record->>'stage',(v_record->>'calmScore')::smallint,
          (v_record->>'selfKindnessScore')::smallint,(v_record->>'clarityScore')::smallint,(v_record->>'peaceScore')::smallint,
          v_record->>'reflectionNote',(v_record->>'createdAt')::timestamptz)
        on conflict(user_id,stage) do update set calm_score = excluded.calm_score,self_kindness_score = excluded.self_kindness_score,
          clarity_score = excluded.clarity_score,peace_score = excluded.peace_score,reflection_note = excluded.reflection_note,created_at = excluded.created_at;
      when 'deleteJournal' then
        v_key := (v_record->>'id')::uuid::text;
        select practice_session_id into v_practice from public.journal_entries where user_id = v_user and id = v_key::uuid;
        insert into beta_private.tombstones(user_id,entity_type,entity_key) values(v_user,'journal',v_key) on conflict do nothing;
        if v_practice is not null then
          insert into beta_private.tombstones(user_id,entity_type,entity_key) values(v_user,'practice',v_practice::text) on conflict do nothing;
          for v_link in select id from public.journal_entries where user_id = v_user and practice_session_id = v_practice loop
            insert into beta_private.tombstones(user_id,entity_type,entity_key) values(v_user,'journal',v_link.id::text) on conflict do nothing;
          end loop;
          delete from public.journal_entries where user_id = v_user and practice_session_id = v_practice;
          delete from public.practice_sessions where user_id = v_user and id = v_practice;
        end if;
        delete from public.journal_entries where user_id = v_user and id = v_key::uuid;
      when 'deleteProgress' then
        if v_record->>'kind' not in ('discovery','extra') or (v_record->>'itemIndex')::integer not between 0 and 14 then
          raise exception 'El paso no es válido.' using errcode = '22023'; end if;
        v_key := (v_record->>'kind')||':'||((v_record->>'itemIndex')::smallint)::text;
        insert into beta_private.tombstones(user_id,entity_type,entity_key) values(v_user,'progress',v_key) on conflict do nothing;
        delete from public.user_progress where user_id = v_user and item_type = v_record->>'kind' and item_index = (v_record->>'itemIndex')::integer;
      when 'clearContent', 'resetProgress' then
        delete from public.user_progress where user_id = v_user;
        if v_type = 'clearContent' then
          delete from public.journal_entries where user_id = v_user;
          delete from public.practice_sessions where user_id = v_user;
          delete from public.user_assessments where user_id = v_user;
          update public.profiles set display_name = null,timezone = null,timezone_manual = false,
            last_compass_emotion = 'Temor',presence_days_count = 1,current_rhythm_count = 1,last_active_date = null,
            gift_unlocked_at = null,reminder_enabled = false,reminder_times = '{}',push_subscription = null where id = v_user;
        else update public.profiles set gift_unlocked_at = null where id = v_user; end if;
        v_state.epoch := v_state.epoch + 1;
        delete from beta_private.tombstones where user_id = v_user;
      when 'profile' then
        if (select count(*) from jsonb_object_keys(v_record)) > 12
          or exists(select 1 from jsonb_object_keys(v_record) k where k not in
            ('displayName','lastCompassEmotion','timezone','timezoneManual','presenceDaysCount','currentRhythmCount','lastActiveDate','giftUnlockedAt','reminderEnabled'))
          or length(coalesce(v_record->>'displayName','')) > 200 or length(coalesce(v_record->>'lastCompassEmotion','')) > 200
          or length(coalesce(v_record->>'timezone','')) > 100 then
          raise exception 'El perfil contiene campos no permitidos.' using errcode = '22023'; end if;
        if v_record ? 'timezone' and not exists(select 1 from pg_catalog.pg_timezone_names where name = v_record->>'timezone') then
          raise exception 'La zona horaria no es válida.' using errcode = '22023'; end if;
        update public.profiles set
          display_name = case when v_record ? 'displayName' then v_record->>'displayName' else display_name end,
          last_compass_emotion = coalesce(v_record->>'lastCompassEmotion',last_compass_emotion),
          timezone = coalesce(v_record->>'timezone',timezone),timezone_manual = coalesce((v_record->>'timezoneManual')::boolean,timezone_manual),
          presence_days_count = greatest(presence_days_count,coalesce((v_record->>'presenceDaysCount')::integer,presence_days_count)),
          current_rhythm_count = case when (v_record->>'lastActiveDate')::date > last_active_date or last_active_date is null
            then coalesce((v_record->>'currentRhythmCount')::integer,current_rhythm_count) else current_rhythm_count end,
          last_active_date = greatest(last_active_date,(v_record->>'lastActiveDate')::date),
          gift_unlocked_at = coalesce(gift_unlocked_at,(v_record->>'giftUnlockedAt')::timestamptz),
          reminder_enabled = coalesce((v_record->>'reminderEnabled')::boolean,reminder_enabled)
        where id = v_user;
      else raise exception 'La operación no está admitida.' using errcode = '22023';
    end case;
    insert into beta_private.operation_receipts(user_id,operation_id,payload_hash) values(v_user,v_id,v_hash);
    v_applied := v_applied || jsonb_build_array(v_id); v_changed := true; v_state.writes_today := v_state.writes_today + 1;
  end loop;
  if v_changed then v_state.revision := v_state.revision + 1; end if;
  update beta_private.sync_state set epoch = v_state.epoch,revision = v_state.revision,
    write_day = v_state.write_day,writes_today = v_state.writes_today where user_id = v_user;
  return jsonb_build_object('epoch',v_state.epoch,'revision',v_state.revision,'applied',v_applied,'conflicts',v_conflicts);
end;
$$;
revoke all on function public.beta_apply_operations(jsonb,bigint,uuid) from public, anon;
grant execute on function public.beta_apply_operations(jsonb,bigint,uuid) to authenticated;

-- Exige confirmación explícita de la cuenta en UI. No elimina backups existentes
-- ni datos invitados de otros dispositivos. Último admin protegido.
create or replace function public.delete_my_account(p_confirmation text,p_owner_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := beta_private.require_user();
begin
  if p_owner_id is distinct from v_user then
    raise exception 'La cuenta cambió antes de eliminarla. Vuelve a iniciar la confirmación.' using errcode = '28000'; end if;
  if p_confirmation is distinct from 'ELIMINAR MI CUENTA' then
    raise exception 'Escribe ELIMINAR MI CUENTA para confirmar.' using errcode = '22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('beta:admins',0));
  if exists(select 1 from public.profiles where id = v_user and role = 'admin')
    and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'Antes de eliminar esta cuenta, asigna otra administradora.' using errcode = '42501'; end if;
  delete from auth.sessions where user_id = v_user;
  delete from auth.users where id = v_user;
end;
$$;
revoke all on function public.delete_my_account(text,uuid) from public, anon;
grant execute on function public.delete_my_account(text,uuid) to authenticated;
commit;
