# AniStream

Anime app: React 19 + TypeScript + Vite in a Capacitor 8 Android shell, with a native Media3 player. Sister app: CineStream (`cine-stream` repository). Features and architecture are in `README.md` (section 8).

## Checks

`npm run lint` · `npm test` · `npm run check-native` · `npm run check-version` · `npm run build` (includes the type check) · browser checks: `npm i --no-save playwright-core && node scripts/smoke.mjs && node scripts/e2e.mjs` with `CHROME_PATH` set, after a build.

## Watch out

- **Merging to `main` publishes nothing.** It builds a signed APK to test (a run of "Build AniStream APK"; run it by hand with `release_tag` empty to build another branch). The "Release to everyone" workflow then sends that exact file to every user. Pushing a `v*` tag, or running the build with `release_tag`, publishes straight to every user.
- `streamkit/` is shared. Make the same change in CineStream's copy, in its own pull request. After changes under `streamkit/android/`, run `npm run sync-native`.
- Files that `sync-native` copies into `android/` are generated from `streamkit/android/`. Edit them there. The rest of `android/` is committed and edited in place.
- Change the version with `node scripts/set-version.mjs`, never by hand: Android refuses an update whose `versionCode` goes down.

## Where things are

`src/App.tsx` navigation and playback · `src/pages/` screens · `src/components/` · `src/services/` history, sync, themes · `src/providers/` site scraping and stream lookup · `streamkit/src/ui/` shared UI · `src/index.css` and `streamkit/src/styles/` styling · `streamkit/android/java/PlayerScreen.java` native player (shared; `ExoPlayerActivity.java` in `android/app/src/main/java/com/anicli/stream/` adds what only AniStream has)

## Keep token use low

- Grep first, then read only the lines you need. Never read these whole: `PlayerScreen.java` (4,000+ lines), `package-lock.json`, `VideoPlayer.tsx`, `index.css`, `README.md`.
- Send build, test and Gradle output to a file and read the end of it.

The agents and skills for both apps are in CineStream's `.claude/` folder, so they load when that repository is part of the session.
