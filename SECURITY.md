# Security

## Release signing
Every release APK is signed in CI (`.github/scripts/sign-apk.sh`). The signing keys exist only as
repository secrets (`KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `OLD_KEYSTORE_BASE64`,
`OLD_KEYSTORE_PASSWORD`, `OLD_KEY_ALIAS`, `LINEAGE_BASE64`); no key, keystore or password is kept in the
repository, and none may ever be committed. `.gitignore` blocks `*.jks`, `*.p12` and `*.keystore`.

The app's original signing key was committed to this repository early on and is therefore public. It
has been rotated: releases are now signed with a new key, and the old key stays in the signing chain only
so existing installs keep updating (Android 12 and older cannot see the new key). On Android 13 and later
the chain forbids going back to the old key. Retire the old key entirely by dropping the `OLD_*` secrets
and the lineage once old phones no longer matter.

Keep an offline copy of the new keystore: a repository secret cannot be read back, and a lost key means
nobody can update the app in place again.

## The account database
The Supabase "anon" key ships in every APK and sign-up is open, so anyone can call the database as the
apps do. What limits them is `supabase/schema.sql` and `supabase/errors.sql` (checked by
`scripts/test-supabase.sh`): each account reaches only its own rows, only the apps' collections and at most
12 MB; error reports can only be added, are cut and rate-limited per app, and are deleted after 30 days
(or sooner, beyond the newest 10,000). The limits are per app, not per sender, so a determined flood can
still push out or drop genuine error reports. Report text is written by the sender: treat it as untrusted.
The files must be run again in the Supabase SQL editor after every change to them.

## A viewer's own server
The Jellyfin password is sent once to that server and not kept. The access token it returns stays in the app's
storage on the device (and in the addresses of downloads); it is not part of backups or cloud sync, and error
reports drop it. Because home servers rarely have certificates, the Android app allows plain HTTP; the sign-in
form refuses `http://` for any address that is not on a local network or VPN.

## Reporting a problem
Open a private security advisory on GitHub (Security tab) rather than a public issue.
