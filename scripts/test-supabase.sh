#!/usr/bin/env bash
# Runs supabase/*.sql on a throwaway local Postgres and checks that installed apps still work and
# that the limits hold (scripts/test-supabase.sql). Needs the Postgres server programs.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
bin=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)
[ -n "$bin" ] || { command -v pg_ctl >/dev/null && bin=$(dirname "$(command -v pg_ctl)"); }
[ -n "$bin" ] || { echo "Postgres is not installed (need initdb, pg_ctl, psql)." >&2; exit 1; }

# The collections this app syncs must all be allowed by the database.
allowed=$(grep "when 'anistream'" "$root/supabase/schema.sql")
kinds=$(sed -n '/^const collections/,/^};/p' "$root/src/services/cloudAccount.ts" | sed -nE 's/^  ([A-Za-z]+): \{ type:.*/\1/p')
[ -n "$kinds" ] || { echo "Found no collections in cloudAccount.ts." >&2; exit 1; }
for kind in $kinds; do
  [[ "$allowed" == *"'$kind'"* ]] || { echo "supabase/schema.sql does not allow the collection '$kind'." >&2; exit 1; }
done

work=$(mktemp -d)
# The server refuses to run as root.
as=()
if [ "$(id -u)" = 0 ]; then as=(runuser -u postgres --); chown postgres "$work"; fi
trap '"${as[@]}" "$bin/pg_ctl" -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
cp "$root"/supabase/*.sql "$root"/scripts/test-supabase.sql "$work"
chmod 755 "$work"; chmod 644 "$work"/*.sql
cd "$work"
"${as[@]}" "$bin/initdb" -D "$work/data" -U postgres --auth=trust >/dev/null
"${as[@]}" "$bin/pg_ctl" -D "$work/data" -l "$work/log" -o "-k $work -c listen_addresses=''" -w start >/dev/null
"${as[@]}" env PGOPTIONS="-c client_min_messages=warning" "$bin/psql" -X -q -h "$work" -U postgres -v ON_ERROR_STOP=1 -f test-supabase.sql >/dev/null
echo "supabase SQL: all checks passed"
