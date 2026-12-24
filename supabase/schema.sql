-- Sync storage for AniStream, CineStream and Mangapill (one Supabase project serves all three).
-- Run once in the project's SQL editor. Safe to run again.
--
-- One row per user, app and collection ("history", "bookmarks", "preferences", ...), holding that
-- collection as JSON. Row-level security limits every request to the signed-in user's own rows,
-- which is what makes it safe for the apps to ship the project's public ("anon") key.

create table if not exists public.user_data (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  app        text        not null check (app in ('anistream', 'cinestream', 'mangapill')),
  kind       text        not null check (char_length(kind) between 1 and 40),
  data       jsonb       not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, app, kind),
  -- A collection is a few hundred small records; this stops a runaway client filling the database.
  constraint user_data_size check (pg_column_size(data) < 2000000)
);

alter table public.user_data enable row level security;

drop policy if exists "own rows: read" on public.user_data;
drop policy if exists "own rows: insert" on public.user_data;
drop policy if exists "own rows: update" on public.user_data;
drop policy if exists "own rows: delete" on public.user_data;

create policy "own rows: read"   on public.user_data for select to authenticated using (user_id = auth.uid());
create policy "own rows: insert" on public.user_data for insert to authenticated with check (user_id = auth.uid());
create policy "own rows: update" on public.user_data for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows: delete" on public.user_data for delete to authenticated using (user_id = auth.uid());

-- Supabase grants every privilege on new tables by default; keep only what the apps use.
revoke all on public.user_data from anon, authenticated;
grant select, insert, update, delete on public.user_data to authenticated;

-- Signing up is open, so what one account can store is limited: only the collections the apps have
-- (at most 2 MB each, see user_data_size) and 12 MB together.
-- A NEW COLLECTION IN ANY APP MUST BE ADDED HERE, and this file run again, before the app ships.
-- Rows stored before this limit stay, and can still be updated.
create or replace function public.user_data_row_limit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    -- Two requests at once must not both see room for one more.
    perform pg_advisory_xact_lock(hashtextextended('user_data:' || new.user_id::text, 0));
    -- Saving a collection that exists already is an update, however it arrives (the apps upsert);
    -- it is checked when this runs again for the update.
    if exists (select 1 from public.user_data where user_id = new.user_id and app = new.app and kind = new.kind) then
      return new;
    end if;
  elsif new.user_id = old.user_id and new.app = old.app and new.kind = old.kind
        and octet_length(new.data::text) <= octet_length(old.data::text) then
    return new;
  end if;

  if tg_op = 'INSERT' or new.app <> old.app or new.kind <> old.kind then
    if not coalesce(new.kind = any (case new.app
         when 'anistream'  then array['history', 'bookmarks', 'episodeLog', 'titleModes', 'preferences', 'enhance']
         when 'cinestream' then array['history', 'bookmarks', 'episodeLog', 'historyRemoved', 'preferences', 'enhance']
         when 'mangapill'  then array['history', 'bookmarks', 'titles', 'preferences', 'categories']
       end), false) then
      raise exception 'Unknown collection' using errcode = 'check_violation';
    end if;
  end if;

  if octet_length(new.data::text) + coalesce((
       select sum(octet_length(data::text)) from public.user_data
       where user_id = new.user_id and not (app = new.app and kind = new.kind)
     ), 0) > 12000000 then
    raise exception 'Too much data stored for this account' using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists user_data_row_limit on public.user_data;
create trigger user_data_row_limit before insert or update on public.user_data
  for each row execute function public.user_data_row_limit();

-- Settings > Account > Delete account. An app cannot delete a sign-in with the public key, so this
-- does it, for the signed-in person only. Their rows above go with it (on delete cascade). Until this
-- has been run the apps delete the synced data and sign out everywhere, but the sign-in remains.
create or replace function public.delete_own_account() returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Not signed in' using errcode = 'insufficient_privilege';
  end if;
  -- Error reports of earlier app versions named the account (see errors.sql).
  if to_regclass('public.app_errors') is not null then
    execute 'update public.app_errors set user_id = null where user_id = $1' using me;
  end if;
  delete from auth.users where id = me;
end $$;

revoke all on function public.delete_own_account() from public, anon;
grant execute on function public.delete_own_account() to authenticated;
