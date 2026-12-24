-- Error reports from AniStream, CineStream and Mangapill: app crashes, screen errors, provider and
-- source failures, playback errors, failed requests and sync problems. Run once in the project's
-- SQL editor (after schema.sql). Safe to run again.
--
-- Anyone running the apps may ADD a report (signed in or not - a crash at the sign-in screen must
-- still be reported); nobody can read, change or delete reports through the public key. They are
-- read with the database password (see app_error_summary below).

create table if not exists public.app_errors (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  occurred_at timestamptz,
  app         text not null check (app in ('anistream', 'cinestream', 'mangapill')),
  app_version text check (char_length(app_version) <= 40),
  device      text check (char_length(device) <= 200),
  session_id  text check (char_length(session_id) <= 64),
  user_id     uuid default auth.uid(),
  kind        text not null check (kind in ('crash', 'error', 'render', 'provider', 'source', 'playback', 'network', 'sync', 'image', 'download', 'update')),
  message     text not null check (char_length(message) <= 2000),
  stack       text check (char_length(stack) <= 20000),
  context     jsonb check (context is null or pg_column_size(context) < 20000),
  fingerprint text not null check (char_length(fingerprint) <= 120),
  -- Sightings of the same error in one app session folded into this row (the app sends each once).
  occurrences integer not null default 1 check (occurrences between 1 and 100000)
);

create index if not exists app_errors_recent on public.app_errors (created_at desc);
create index if not exists app_errors_fingerprint on public.app_errors (app, fingerprint, created_at desc);
create index if not exists app_errors_session on public.app_errors (session_id, created_at desc);

alter table public.app_errors enable row level security;

drop policy if exists "anyone can report" on public.app_errors;
create policy "anyone can report" on public.app_errors for insert to anon, authenticated
  with check (user_id is null or user_id = auth.uid());

revoke all on public.app_errors from anon, authenticated;
-- The public key ships in every app, so anyone can send anything. Only the columns the apps send may
-- be written (not id or created_at, which the limits below depend on).
grant insert (occurred_at, app, app_version, device, session_id, user_id, kind, message, stack,
              context, fingerprint, occurrences) on public.app_errors to anon, authenticated;

-- What may arrive in ten minutes, counted per app. Not reachable through the public key.
create table if not exists public.app_errors_budget (
  window_start timestamptz not null,
  bucket       text        not null,
  reports      integer     not null,
  bytes        bigint      not null,
  primary key (window_start, bucket)
);
alter table public.app_errors_budget enable row level security;
revoke all on public.app_errors_budget from anon, authenticated;

-- RETENTION: reports are kept for 30 days and at most 10,000 of them (the newest). Older ones, and
-- rows dated in the future (only a forged report can be), are DELETED. Runs when a new ten-minute
-- window starts and each time this file is run; no scheduled job is needed.
create or replace function public.app_errors_prune() returns void
language sql security definer set search_path = public as $$
  delete from public.app_errors
  where created_at < now() - interval '30 days' or created_at > now() + interval '5 minutes';
  delete from public.app_errors
  where id <= (select id from public.app_errors order by id desc offset 10000 limit 1);
  delete from public.app_errors_budget where window_start < now() - interval '1 day';
$$;
revoke all on function public.app_errors_prune() from public, anon, authenticated;

-- Limits. A report that is too long is cut and one over a limit is dropped, both without an error:
-- an error would make an installed app throw away the whole batch it came in.
create or replace function public.app_errors_throttle() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  used record;
  crash boolean;
begin
  new.created_at := now();
  -- Reports say what failed, not who was watching what. The apps leave this out themselves; older
  -- versions still in use do not.
  new.user_id := null;
  if jsonb_typeof(new.context) = 'object' then
    new.context := new.context - array['title', 'id', 'animeId', 'episode', 'episodeId', 'season'];
  else
    new.context := null;
  end if;

  new.app_version := left(new.app_version, 40);
  new.device      := left(new.device, 200);
  new.session_id  := left(new.session_id, 64);
  new.message     := left(new.message, 2000);
  new.stack       := left(new.stack, 6000);
  new.fingerprint := left(new.fingerprint, 120);
  new.occurrences := least(greatest(coalesce(new.occurrences, 1), 1), 1000);
  -- Mangapill also names reports after the part of the app that failed ("link", "library", ...).
  if new.kind not in ('crash', 'error', 'render', 'provider', 'source', 'playback', 'network', 'sync', 'image', 'download', 'update') then
    new.context := coalesce(new.context, '{}'::jsonb) || jsonb_build_object('kind', left(new.kind, 40));
    new.kind := 'error';
  end if;
  if octet_length(new.context::text) > 4000 then
    new.context := jsonb_strip_nulls(jsonb_build_object('truncated', true, 'kind', left(new.context->>'kind', 40)));
  end if;

  -- At most 300 reports per app session per hour.
  if new.session_id is not null and (
    select count(*) from public.app_errors
    where session_id = new.session_id and created_at > now() - interval '1 hour'
  ) >= 300 then
    return null;
  end if;

  -- Session ids are chosen by the sender, so also a budget per app, in rows and in bytes. Crashes
  -- have their own, so a flood of other reports does not push them out.
  crash := new.kind = 'crash';
  insert into public.app_errors_budget as b (window_start, bucket, reports, bytes)
  values (
    to_timestamp(floor(extract(epoch from now()) / 600) * 600),
    coalesce(new.app, '') || case when crash then ':crash' else '' end,
    1,
    octet_length(new.message) + coalesce(octet_length(new.stack), 0) + coalesce(octet_length(new.context::text), 0)
  )
  on conflict (window_start, bucket) do update set reports = b.reports + 1, bytes = b.bytes + excluded.bytes
  returning b.reports, b.bytes into used;
  if used.reports = 1 then
    perform public.app_errors_prune();
  end if;
  if used.reports > (case when crash then 50 else 200 end)
     or used.bytes > (case when crash then 300000 else 1000000 end) then
    return null;
  end if;
  return new;
end $$;

-- The same for the reports already here.
update public.app_errors
set user_id = null,
    context = case when jsonb_typeof(context) = 'object'
                   then context - array['title', 'id', 'animeId', 'episode', 'episodeId', 'season'] end
where user_id is not null
   or (jsonb_typeof(context) = 'object' and context ?| array['title', 'id', 'animeId', 'episode', 'episodeId', 'season']);
select public.app_errors_prune();

drop trigger if exists app_errors_throttle on public.app_errors;
create trigger app_errors_throttle before insert on public.app_errors
  for each row execute function public.app_errors_throttle();

-- What is going wrong, most frequent first. Not reachable through the public key.
create or replace view public.app_error_summary with (security_invoker = true) as
select app, kind, fingerprint,
       min(message)                          as message,
       sum(occurrences)                      as occurrences,
       count(distinct session_id)            as sessions,
       count(distinct coalesce(user_id::text, session_id)) as people,
       array_agg(distinct app_version)       as versions,
       min(created_at)                       as first_seen,
       max(created_at)                       as last_seen
from public.app_errors
group by app, kind, fingerprint;

revoke all on public.app_error_summary from anon, authenticated;
