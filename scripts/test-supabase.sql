-- Run by scripts/test-supabase.sh on an empty database, from a folder holding schema.sql and errors.sql.

-- What Supabase provides, including its "everything is granted on new objects" default.
create role anon; create role authenticated;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;

\i schema.sql
\i errors.sql
\i schema.sql
\i errors.sql

create function public.check_that(ok boolean, what text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;
create function public.refused(statement text, code text) returns void language plpgsql as $$
begin
  begin execute statement;
  exception when others then
    if sqlstate = code then return; end if;
    raise exception 'FAILED: % gave % %, expected %', statement, sqlstate, sqlerrm, code;
  end;
  raise exception 'FAILED: accepted: %', statement;
end $$;

insert into auth.users values ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002');

-- ---- installed apps: error reports -------------------------------------------------------------
-- The columns every version of the three apps sends, in one batch, signed out and signed in.
set role anon;
insert into public.app_errors (occurred_at, app, app_version, device, session_id, kind, message, stack, context, fingerprint, occurrences)
values (now(), 'anistream', '11.0', 'd', 's1', 'provider', 'm', repeat('s', 20000), '{"title":"x","a":1}', 'f', 100000),
       (now(), 'cinestream', '5.0', 'd', 's2', 'crash', repeat('m', 2000), null, null, 'f', 1);
reset role;
set test.uid = '00000000-0000-0000-0000-000000000001';
set role authenticated;
insert into public.app_errors (occurred_at, app, app_version, device, session_id, kind, message, stack, context, fingerprint, occurrences)
values (now(), 'mangapill', '2.0', 'd', 's3', 'link', 'm', null, null, 'f', 1),
       (now(), 'mangapill', '2.0', 'd', 's3', 'downloads-disk', 'm', null, '"scalar"', 'f', 1),
       (now(), 'mangapill', '2.0', 'd', 's3', 'sync', 'm', null, jsonb_build_object('url', repeat('u', 9000)), 'f', 1);
reset role;
reset test.uid;
select check_that(count(*) = 5 and bool_and(user_id is null), 'reports of installed apps are stored, unnamed') from public.app_errors;
select check_that(length(stack) = 6000 and occurrences = 1000 and context = '{"a":1}', 'long reports are cut') from public.app_errors where app = 'anistream';
select check_that(count(*) = 2 and bool_and(kind = 'error'), 'other kinds are kept as errors') from public.app_errors where context ? 'kind';
select check_that(count(*) = 1, 'a long context is replaced') from public.app_errors where context = '{"truncated": true}';

-- ---- attacks: error reports --------------------------------------------------------------------
set role anon;
select refused($$insert into public.app_errors (created_at, app, kind, message, fingerprint) values ('2000-01-01', 'anistream', 'error', 'm', 'f')$$, '42501');
select refused($$insert into public.app_errors (id, app, kind, message, fingerprint) overriding system value values (1, 'anistream', 'error', 'm', 'f')$$, '42501');
select refused('select * from public.app_errors', '42501');
select refused('delete from public.app_errors', '42501');
select refused('select * from public.app_errors_budget', '42501');
select refused('select public.app_errors_prune()', '42501');
-- One statement each, as PostgREST sends a batch: 5,000 small, then 1,000 large reports.
insert into public.app_errors (app, kind, message, fingerprint) select 'anistream', 'error', 'flood', 'flood' from generate_series(1, 5000);
insert into public.app_errors (app, kind, message, stack, fingerprint) select 'cinestream', 'error', 'big', repeat('s', 6000), 'big' from generate_series(1, 1000);
insert into public.app_errors (app, kind, message, fingerprint) values ('anistream', 'crash', 'after the flood', 'c'), ('mangapill', 'error', 'other app', 'o');
reset role;
-- Two windows' worth at most, in case the run crosses a ten-minute boundary.
select check_that(count(*) <= 400, 'row budget') from public.app_errors where message = 'flood';
select check_that(count(*) <= 332, 'byte budget') from public.app_errors where message = 'big';
select check_that(count(*) = 2, 'a flood leaves room for crashes and other apps') from public.app_errors where message in ('after the flood', 'other app');

-- ---- rows already there when the file is run again ---------------------------------------------
truncate public.app_errors;
alter table public.app_errors disable trigger app_errors_throttle;
insert into public.app_errors (created_at, app, kind, message, context, fingerprint, user_id)
values (now() - interval '31 days', 'anistream', 'error', 'old', null, 'f', null),
       ('2100-01-01', 'anistream', 'error', 'future', null, 'f', null),
       (now(), 'anistream', 'error', 'scalar', '"title"', 'f', '00000000-0000-0000-0000-000000000001'),
       (now(), 'anistream', 'error', 'named', '{"title":"x"}', 'f', null);
\i errors.sql
select check_that(string_agg(message, ',' order by message) = 'named,scalar', 'retention') from public.app_errors;
select check_that(bool_and(user_id is null and coalesce(context, '{}') = '{}'), 'old reports are unnamed') from public.app_errors;
alter table public.app_errors disable trigger app_errors_throttle;
insert into public.app_errors (app, kind, message, fingerprint) select 'anistream', 'error', 'm', 'f' from generate_series(1, 10100);
\i errors.sql
select check_that(count(*) = 10000, 'at most 10,000 reports are kept') from public.app_errors;

-- ---- installed apps: sync ----------------------------------------------------------------------
set test.uid = '00000000-0000-0000-0000-000000000001';
set role authenticated;
do $$
declare v_app text; v_kind text;
begin
  for v_app, v_kind in
    select 'anistream', unnest(array['history', 'bookmarks', 'episodeLog', 'titleModes', 'preferences', 'enhance']) union all
    select 'cinestream', unnest(array['history', 'bookmarks', 'episodeLog', 'historyRemoved', 'preferences', 'enhance']) union all
    select 'mangapill', unnest(array['history', 'bookmarks', 'titles', 'preferences', 'categories'])
  loop
    -- First upload, older apps' upsert, Mangapill's "ignore duplicates", newer apps' PATCH.
    insert into public.user_data (user_id, app, kind, data, updated_at) values (auth.uid(), v_app, v_kind, '[]', now());
    insert into public.user_data (user_id, app, kind, data, updated_at) values (auth.uid(), v_app, v_kind, '[1]', now())
      on conflict (user_id, app, kind) do update set data = excluded.data, updated_at = excluded.updated_at;
    insert into public.user_data (user_id, app, kind, data, updated_at) values (auth.uid(), v_app, v_kind, '[2]', now())
      on conflict do nothing;
    update public.user_data u set data = '[1,2]', updated_at = now() where u.app = v_app and u.kind = v_kind;
  end loop;
end $$;
select check_that(count(*) = 17 and bool_and(data = '[1,2]'), 'every collection of every app syncs') from public.user_data;

-- ---- attacks: sync -----------------------------------------------------------------------------
select refused($$insert into public.user_data (app, kind, data) values ('anistream', 'junk1', '[]')$$, '23514');
select refused($$insert into public.user_data (app, kind, data) values ('mangapill', 'enhance', '[]')$$, '23514');
select refused($$update public.user_data set kind = 'junk' where app = 'anistream' and kind = 'history'$$, '23514');
-- About 1.9 MB each: six fit in 12 MB, a seventh does not.
update public.user_data set data = to_jsonb(repeat('x', 1900000)) where app = 'anistream';
select refused($$update public.user_data set data = to_jsonb(repeat('x', 1900000)) where app = 'cinestream' and kind = 'history'$$, '23514');
select refused($$insert into public.user_data (app, kind, data) values ('cinestream', 'history', to_jsonb(repeat('x', 1900000)))
                 on conflict (user_id, app, kind) do update set data = excluded.data$$, '23514');
-- A full account can still save what does not grow.
update public.user_data set data = '[]' where app = 'cinestream' and kind = 'history';
reset role;

-- A row stored before there was a list of collections can still be saved.
alter table public.user_data disable trigger user_data_row_limit;
insert into public.user_data (user_id, app, kind, data) values ('00000000-0000-0000-0000-000000000002', 'anistream', 'legacy', '[]');
alter table public.user_data enable trigger user_data_row_limit;
set test.uid = '00000000-0000-0000-0000-000000000002';
set role authenticated;
insert into public.user_data (app, kind, data) values ('anistream', 'legacy', '[1]')
  on conflict (user_id, app, kind) do update set data = excluded.data;
select check_that(count(*) = 1 and bool_and(data = '[1]'), 'own rows only, legacy rows usable') from public.user_data;
select public.delete_own_account();
reset role;
select check_that(count(*) = 0, 'account deletion') from public.user_data where user_id = '00000000-0000-0000-0000-000000000002';
