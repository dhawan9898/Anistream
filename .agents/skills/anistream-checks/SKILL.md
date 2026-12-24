---
name: anistream-checks
description: Run AniStream quality checks, test suite, native sync checks, version verification, build, and browser e2e/smoke tests.
---

# AniStream Checks Skill

This skill documents how to execute verification checks for the AniStream codebase and follow token-saving discipline.

## Running Checks

Use the zero-dependency runner `scripts/check-all.mjs`:

- **Fast checks (Lint + Test)**:
  ```bash
  node scripts/check-all.mjs --fast
  ```
- **Standard checks (Lint, Test, Native Sync, Version Check, Build)**:
  ```bash
  node scripts/check-all.mjs
  ```
- **Full checks including Browser Smoke & E2E tests**:
  ```bash
  node scripts/check-all.mjs --browser
  ```

Each check's full output is saved to `/tmp/anistream-<check>.log`.

## Token-Saving & File Discipline (`CLAUDE.md`)
- **Never read entire large files whole into context**: Avoid reading `PlayerScreen.java`, `package-lock.json`, `VideoPlayer.tsx`, `index.css`, or `README.md` completely. Use grep, specific line ranges (`view_file`), or targeted analysis.
- **Log output**: Direct verbose logs to `/tmp/`.
