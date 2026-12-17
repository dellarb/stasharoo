# AGENTS.md

CORE FILE (pocketbase-base). It applies in this repository and, unchanged, in
every app built on it. App-specific rules go in the app's own README or docs.

pocketbase-base is the maintained **upstream** of its apps. Apps adopt its
tagged releases by `git merge`; that stays cheap only while ownership holds.
The full manual is `docs/pocketbase-base.md`: §3 lists who owns each file and
the extension points, §10 is the upstream contract (releases, adopting a tag,
resolving conflicts).

## Ownership

- **Core** (the base owns it): `pb_hooks/core_*`, `frontend/src/core/**`,
  `frontend/src/main.tsx`, `frontend/vite.config.ts`, core migrations
  (`pb_migrations/1700000000–1709999999_*`), core tests (`tests/core.*`,
  `tests/frontend.*`, `tests/image.*`, `tests/portable.*`, `tests/harness.mjs`,
  `tests/fixtures/`), `scripts/dev.sh`, `scripts/package.sh`, `scripts/fetch-pocketbase.sh`,
  `scripts/check-core.mjs`, `docker/`, `dev-app.example/`, `pocketbase.version`,
  `frontend/src/vite-env.d.ts`, this file, `LICENSE` and the two base manuals
  (`docs/pocketbase-base.md`, `docs/production.md`).
- **App** (each app owns it): `pb_hooks/app_config.js`, `pb_hooks/app_*`,
  migrations from `1710000000`, `frontend/src/app.config.ts`,
  `frontend/src/app/**`, `frontend/public/brand/**`, extra pages
  `frontend/<dir>/index.html`, `tests/app.*`.
- **Shared** (either may edit; expect merge conflicts): `Dockerfile`,
  `frontend/package.json` + lockfile, `frontend/index.html`,
  `data.env.example`, `README.md`, `.github/**`, `.trivyignore.yaml`.

## Working in an app

- Change behaviour through app-owned files and the extension points
  (manual §3). Core files stay byte-identical to the base release.
- When an extension point is missing, or a fix is generic, make the change in
  the base repository as a small general option with a test, release it, and
  merge the release into the app.
- Adopt base releases by merging a tag (`git fetch base --tags && git merge vX.Y.Z`),
  then run the whole suite. Keep the merge commit; the shared history is what
  makes the next merge clean.
- After adopting a release and before app releases, run `node scripts/check-core.mjs`
  (or pass the trusted upstream commit before tagging). It reports changed, missing
  and extra core files without modifying anything. App-specific scripts/docs are app-owned.
- The app builds, deploys and is versioned on its own. The base release it
  carries is `pb_hooks/core_version.js`.

## Working in the base

- Every core change keeps apps mergeable: prefer a plain config key
  (`app_config.js`, `app.config.ts`, env) over new abstractions; no plugin
  system.
- Server is the security boundary (API rules, hook guards); the frontend only
  hides UI. Add a focused regression test with every security fix.
- Releases: suite green, bump `pb_hooks/core_version.js`, tag `vX.Y.Z` on
  `main` with release notes in the tag message.

## Migrations

Migrations are append-only. A migration that has run anywhere is never edited,
renamed or deleted; change the schema with a new one in the right range. Core
migrations check before they add, so they apply over existing app data.

## Verify

`node --test tests/*.test.mjs` (Docker; `docker build -t pocketbase-base:latest .`
first for the image test), and `cd frontend && npm run typecheck && npm run build`.
Without Docker for PocketBase: `PB_BIN=$(scripts/fetch-pocketbase.sh) node --test tests/*.test.mjs`.
