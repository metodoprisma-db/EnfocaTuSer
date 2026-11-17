-- Solo lectura. Ejecutar y revisar en staging y luego en producción antes de
-- aprobar una migración. No devuelve perfiles ni contenido personal.
select version();
select n.nspname as schema_name, c.relname, c.relrowsecurity, c.relforcerowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'beta_private') and c.relkind = 'r'
order by 1, 2;
select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies where schemaname in ('public', 'beta_private')
order by schemaname, tablename, policyname;
select table_schema, table_name, grantee, privilege_type
from information_schema.role_table_grants
where table_schema in ('public', 'beta_private')
  and grantee in ('anon', 'authenticated', 'PUBLIC')
order by 1, 2, 3, 4;
select table_schema, table_name, column_name, grantee, privilege_type
from information_schema.role_column_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated', 'PUBLIC')
order by 1, 2, 3, 4, 5;
select p.oid::regprocedure as function_name, p.prosecdef, p.proconfig, p.proacl,
  pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'beta_private')
order by 1;
select conrelid::regclass as table_name, conname, convalidated,
  pg_get_constraintdef(oid) as definition
from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2;
select count(*) as cross_owner_practice_links
from public.journal_entries j join public.practice_sessions p on p.id = j.practice_session_id
where j.user_id <> p.user_id;
select 'journal_entries' as table_name, count(*) as oversized_rows
from public.journal_entries where length(title) > 200 or length(content) > 20000
union all
select 'user_assessments', count(*) from public.user_assessments
where length(reflection_note) > 20000;
