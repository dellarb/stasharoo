# pocketbase-base: architecture and approach

The living manual for the base: what it is, how it is built, and the rules that
keep apps built on it mergeable. **Keep this file current**: when a decision
changes, change it here in the same commit.

## 1. What this is (and is not)

A lean, maintained foundation for small PocketBase apps: **sign-in, password
reset, invite-only users, a role ladder, an admin accounts page, and an audit
trail**, in one container. An app is created from it, adds its own branding,
roles, navigation and business features in *app-owned* files, and merges later
tagged base releases from git (§10). The release an app carries is in
`pb_hooks/core_version.js`.

It is **not** a framework. No plugin system, no generic CRUD builder, no extra
runtime dependencies. If a feature needs an abstraction to be "reusable", it
probably belongs in the app, not here.

## 2. Architecture

```
browser ── HTTPS ──> (reverse proxy) ──> one container: PocketBase (pocketbase.version)
                                          ├─ /pb_public      built React app (SPA fallback)
                                          ├─ /pb_hooks       JS hooks: core_* + app_*
                                          ├─ /pb_migrations  core (1700…) + app (1710…+)
                                          └─ /pb_data        ← the ONLY host mount: SQLite, files, app.env
```

- **One image, one mount.** The image holds the unmodified upstream PocketBase
  binary (pinned by version *and* digest in `pocketbase.version`, repeated as
  ARG defaults in the `Dockerfile`; a test keeps them equal), the built
  frontend, hooks and migrations. The host supplies only `./data`. The same
  hooks, migrations and frontend also run on a bare stock binary: §14.
- **Server is the boundary.** API rules and hook guards enforce everything; the
  frontend only hides UI.
- **Frontend**: React 19 + Vite + TypeScript + the PocketBase JS SDK, served by
  PocketBase itself. Same origin in dev (Vite proxies `/api`, `/_`) and prod.
- **Hook routes** (`/api/app/*`) exist only for what API rules cannot express
  safely: account administration, the admin account list, public config.

## 3. Core vs app ownership

The rule that makes upstream merges clean: **apps never edit core files**. An
app changes behaviour only through the app-owned files below. A few files are
*shared*: an app may need to edit them, and must then expect merge conflicts.

| Path | Owner | Notes |
|---|---|---|
| `pb_hooks/core_*.pb.js`, `pb_hooks/core_*.js` | core | boot, auth, accounts, routes, helpers; `core_version.js` = the base release |
| `pb_hooks/app_config.js` | **app** | app name fallback, **role ladder**, default role, `basePath`, session/idle defaults, superuser MFA, CSP |
| `pb_hooks/app_*.pb.js`, `pb_hooks/app_*.js` | **app** | the app's hooks and routes |
| `pb_migrations/1700000000–1709999999_*` | core | idempotent, rerun-safe |
| `pb_migrations/1710000000+_*` | **app** | the app's schema (starter example: `1710000000_app_example_notes.js`). The base ships no other app migrations. |
| `frontend/src/core/**`, `frontend/src/main.tsx`, `frontend/src/vite-env.d.ts`, `frontend/vite.config.ts` | core | shell, auth screens, session handling, accounts, settings, UI kit, build |
| `frontend/src/app.config.ts` | **app** | tagline, logo, sign-in wording, home page, nav, routes |
| `frontend/<dir>/index.html` | **app** | extra pages (e.g. `admin/index.html` with `basePath: "/admin"`); picked up by the build automatically |
| `frontend/src/app/**` | **app** | pages, components, `app.css` (brand tokens) |
| `frontend/public/brand/**` | **app** | logo, favicon |
| `tests/harness.mjs`, `tests/core.*.test.mjs`, `tests/frontend.auth.test.mjs`, `tests/image.e2e.test.mjs`, `tests/portable.e2e.test.mjs`, `tests/fixtures/` | core | core tests mount core files only + a fixture ladder |
| `tests/app.*.test.mjs` | **app** | the app's tests, on its real hooks/migrations (starter: `app.example.test.mjs`) |
| `docker/entrypoint.sh`, `scripts/dev.sh`, `scripts/package.sh`, `scripts/fetch-pocketbase.sh`, `scripts/check-core.mjs`, `pocketbase.version`, `dev-app.example/` | core | |
| `Dockerfile`, `frontend/package.json`, `package-lock.json`, `frontend/index.html`, `data.env.example`, `README.md`, `.github/**`, `.trivyignore.yaml` | **shared** | edit if needed; expect conflicts |
| `AGENTS.md`, `docs/pocketbase-base.md`, `docs/production.md`, `LICENSE` | core | apps document themselves in README/their own docs |

Acceptance test for the base: a new app gets its own branding, roles,
navigation and business features **without modifying any core file**. The
starter example (notes) is built exactly that way, and
`tests/core.downstream.test.mjs` boots a customised app (shell under `/admin`,
its own ladder, week-long sessions, its own auth collection) the same way.

### Extension points

Everything an app may need to change, and where. If a requirement is not on
this list, add a small, general option to the base (§10) rather than editing a
core file downstream.

| Need | Where | Default |
|---|---|---|
| Name, role ladder, invite default role | `app_config.js` `appName`, `roles`, `defaultRole` (`APP_NAME` env overrides the name) | `user < admin` |
| Shell under a URL prefix (e.g. a public app at `/`) | `app_config.js` `basePath: "/admin"`; add `frontend/admin/index.html` to give the shell its own page. Emailed links, the SPA fallback (`core_routes.pb.js`) and the router follow it | `""` (site root) |
| Content-Security-Policy | `app_config.js` `contentSecurityPolicy` | strict same-origin |
| Branding, home, navigation, routes | `app.config.ts` `tagline`, `logo`, `home`, `nav`, `routes`; `src/app/app.css`; `public/brand/` | starter |
| Sign-in screen wording | `app.config.ts` `signIn: { title, lead, note }` (`note`: text, a component, or `null`) | "Sign in", invitation-only line |
| Session length (sliding) | `app_config.js` `sessionHours` (`AUTH_SESSION_HOURS` env wins) | 8 |
| Inactivity sign-out | `app_config.js` `idleMinutes` (`AUTH_IDLE_MINUTES` env wins) | 0 (off) |
| Sign-in methods, user MFA | `AUTH_METHODS`, `AUTH_MFA` | password, off |
| Superuser second factor | `app_config.js` `superuserMfa` (`SUPERUSER_MFA` env wins; production requires it stated in one of the two) | off |
| Mail | `/_/` Settings > Mail, or `SMTP_*` env (wins) | none |
| Own auth collection (customers, applicants…) | app migration + app boot hook (`app_*.pb.js`) setting its own methods and token lifetime; in the browser, its own `PocketBase` instance with its own `LocalAuthStore` key, reusing `core/lib/authGuard.ts`. Core touches only `users` and `_superusers`, and core rules and routes accept only `users` | — |
| Business logic, schema | `app_*.pb.js`, migrations from `1710000000`, `src/app/**` | — |
| Granular per-action permissions | `app_config.js` `permissions` (catalogue) and `permissions: [...]` on ladder entries (role presets); enforce with `core_permissions.js` `requirePermission`/`hasPermission` or `ruleHasPermission` in a migration (see "Optional granular feature permissions") | none (off) |

## 4. Authentication

All native PocketBase. No custom auth code paths.

| Feature | How |
|---|---|
| Password sign-in | `users` password auth, identity = email |
| Magic link | PocketBase OTP. The email carries a link `#/auth/otp/{OTP_ID}/{OTP}` **and** the 6-digit code (the code helps when mail is read on another device). Unknown emails get a fake `otpId`; nothing leaks. |
| MFA | PocketBase MFA = two different factors (password + email code, either order). `AUTH_MFA=off\|all\|<role>`; `<role>` becomes the MFA rule `role = "admin" \|\| …` (that role and above). |
| Invites | Admin hook creates the account with an unknowable password and mails a password-reset link as the invitation; accepting it verifies the email. The link is also returned to the admin in case mail fails. If password auth is off, the invite links to the sign-in page (magic link). |
| Reset | PocketBase reset flow; templates point at the app (`#/auth/reset/{TOKEN}`), not the `/_/` dashboard. |
| Sign-up | None. `users.createRule = null`. |

**Sessions are cut off, not just sign-ins.** `users.authRule`
(`suspended = false && deleted_at = ""`) only blocks *new* sign-ins: PocketBase
does **not** apply it to auth-refresh, and an issued token stays valid until it
expires. So `core_auth.pb.js` rotates the user's `tokenKey` on any save that
suspends, tombstones **or changes the role of** them (including a superuser
editing in `/_/`), and refuses auth-refresh for suspended/deleted accounts.
The role case matters for MFA: PocketBase decides MFA at sign-in and never on
auth-refresh, so without rotation a member's password-only token would carry a
promotion into a role that requires MFA. PocketBase itself rotates on password
change, so changing your password signs you out everywhere (the UI says so).
Open realtime subscriptions follow the account's current state (PocketBase
refreshes the client's auth record), so a suspended account stops receiving
events at once (tested).

**Stricter MFA ends old sessions.** For the same reason, when the MFA policy
gets stricter at boot (`AUTH_MFA` off → a role → `all`, a ladder change that
widens the MFA rule, `SUPERUSER_MFA` off → on), `core_boot.pb.js` rotates the
`tokenKey` of every account the new policy covers, so nobody keeps renewing a
token that never passed the second factor. The policy applied is recorded in
`core_meta` (`mfa_policy`); an unchanged policy rotates nothing. A database
without a record (first boot of this version) counts as changed: MFA-covered
accounts sign in again once.

**Session lifetime (sliding).** Tokens last `AUTH_SESSION_HOURS` env, else
`sessionHours` in `app_config.js`, else 8.
While the app is open, the browser renews the token once less than half its
lifetime (capped at a day) remains, on a timer and on focus/wake, with one
shared stamp so tabs do not all refresh (`useAuth.ts`, decisions in
`authGuard.ts`). So an open app stays signed in; a browser closed or asleep
for longer than the lifetime signs in again. The resolved idle sign-out
(`AUTH_IDLE_MINUTES` env, else `idleMinutes` in `app_config.js`, else 0 = off;
served in `/api/app/config`) additionally signs an open but untouched
browser out, shared across tabs (`useIdleSignOut.ts`) — for shared
workstations.

**One place ends sessions in the browser** (`core/lib/pb.ts`): only a 401
carried by the *still-current* token ends a session (403/404/429/5xx and
network errors never do), with a notice on the sign-in screen. A refresh or
request that completes after sign-out, or after another account signed in in
the same browser, is discarded instead of resurrecting or clearing the newer
session. A token past its expiry ends the session on a timer, without waiting
for a request. Sign-in, sign-out and refreshes sync across tabs (the SDK's
`localStorage` store). App code uses `getApi`/`callApi`, or
`invalidateSessionOn401(status, sentToken)` for its own `fetch`.

The token is in `localStorage` (SDK default), so the
real defence against theft is the Content-Security-Policy that
`core_routes.pb.js` sets on every response outside `/_/`; apps override it with
`contentSecurityPolicy` in `app_config.js`. Browser sign-out only forgets the
token locally; server-side revocation is the token-key rotation above.

**Superusers.** `SUPERUSER_IPS` → PocketBase's native superuser IP allowlist
(`any` = deliberately none, when a proxy or hosting platform in front restricts
`/_/` and the superuser API); `TRUSTED_PROXY_HEADERS` → its trusted-proxy
setting (rightmost IP), without which the allowlist and rate limits only see the
proxy. Left unset, the stored trusted-proxy setting is not touched, so a host
that manages it keeps working; `none` clears it. **Superuser MFA is opt-in**
(`SUPERUSER_MFA` env, else `superuserMfa` in `app_config.js`, else off; in
production it must be stated in one of the two): `off` =
password plus the allowlist, chosen to avoid a mail-dependent lock-out of `/_/`;
`on` = password plus an emailed code (needs mail, independent of the app's
`AUTH_METHODS`). With `off`, blocking `/_/` at the proxy and a strong password
are the only other layers.

**Single sign-on (OIDC, optional).** One generic OpenID Connect provider on
top of PocketBase's native OAuth2 (`core_oidc*.js`, provider name `oidc` on
`users`). Off unless `OIDC_ENABLED`. PocketBase exchanges the code and verifies
the ID token (signature via JWKS, issuer, audience, expiry); the base adds:

- **Trust is environment-only.** Issuer, client ID/secret, `OIDC_AUTO_LINK`
  and `OIDC_TRUST_PROVIDER_MFA` come only from env; admins edit on/off,
  display name, auto-redirect and SSO session length in Settings (env wins),
  and a save applies at once. Discovery runs at boot and on save; every
  endpoint it returns must be on the issuer's origin or in
  `OIDC_TRUSTED_ORIGINS`. https only in production.
- **Invite-only.** SSO never creates accounts. An identity reaches an account
  through an existing link, or is linked by (a) `OIDC_AUTO_LINK=true` and a
  provider-verified email equal to the account's, or (b) the user in Settings
  after a **fresh local sign-in**: the sign-in request carries `oidcLink: true`
  and gets a one-time 5-minute grant that `/api/app/oidc/start` consumes. A
  session alone (stolen, left open) cannot link. One identity per account.
- **One-time transaction.** `/api/app/oidc/start` stores state → {PKCE
  challenge, nonce, link proof} for 10 minutes (`core_meta`, at most 5000
  pending; rate-limited). A router middleware refuses an `oidc` code exchange
  without a live transaction *before* PocketBase calls the token endpoint; the
  auth hook consumes it once and checks nonce, audience/azp and timing again.
- **Bounded session.** SSO sign-in returns a non-renewable token
  (`newStaticAuthToken`, `OIDC_SESSION_MAX_MINUTES`, default 60); refresh
  cannot extend it. When it ends the browser goes back through the provider
  (automatically only if it was an SSO session); an explicit sign-out stops
  automatic SSO in every tab until the next SSO sign-in. Sign-out is local
  only (the provider session is not ended).
- **MFA.** App MFA (`AUTH_MFA`) applies to SSO like any first factor, unless
  `OIDC_TRUST_PROVIDER_MFA=true` (no `amr` check: the operator vouches for the
  provider).
- **Lifecycle.** Linking is audited (`oidc_link`) and mailed to the user, even
  when MFA is still pending (the native finalizer commits the link before the
  second factor). Unlink: the user in Settings, or an admin on the accounts
  page (`oidc_unlink`); either ends all the user's sessions. A tombstone drops
  the link so the person can be invited and link again. Changing issuer or
  client ID removes every link at the next apply (`oidc_links_reset`) and ends
  affected users' sessions. Disabling or changing providers invalidates pending
  OIDC MFA challenges. Native external-auth DELETE is blocked for PBB-managed
  OIDC links; use the PBB unlink routes so session revocation cannot be bypassed.
- **Failure modes.** Invalid OIDC env refuses to start. An unreachable provider
  never does: SSO stays off (or keeps the endpoints discovered earlier for the
  same provider), local sign-in works, a 5-minute cron retries, and admins see
  the reason in Settings. Other OAuth2 providers configured in `/_/` block
  OIDC from applying (reported, not overwritten).
- **Secret at rest.** PocketBase stores the client secret in the `users`
  collection options in the database, unencrypted: protect `data/` and
  backups (see production.md).

**Security fields are server-only.** `role`, `suspended`, `suspended_reason`,
`deleted_at` cannot be set over REST by anyone (`@request.body.X:isset = false`
in `updateRule`; PocketBase normalises the modifier forms `role+`, `+role`,
`role-` and multipart/`@jsonPayload` bodies before the rule runs, and the tests
pin that); `createRule`, `deleteRule` and `manageRule` are `null`. Only
the admin hooks, which bypass rules, change them, each **in one transaction with
its audit row**.

## 5. Roles

One `role` select on `users`, an **ordered ladder owned by the app** in
`pb_hooks/app_config.js` (lowest first, `admin` last and fixed). Base default:
`user < admin`.

- **Authoritative on the server.** The boot hook syncs the select values to the
  ladder and **refuses to boot** if a user holds a role no longer listed. The
  frontend gets the ladder from `GET /api/app/config` and never defines roles.
- **Server helpers** (`core_roles.js`): `atLeast(user, role)`, `requireRole(e, role)`
  for routes, `ruleAtLeast(role)` for API rules in migrations,
  `recordFilterAtLeast(role)`. Suspended/deleted users hold no role.
- **Client helpers**: `useSession().atLeast(role)`, `roleLabel(role)`;
  `minRole` on nav items and routes in `app.config.ts` (UI only).
- **Rules follow the ladder.** `ruleAtLeast("user")` expands to the roles at
  or above user when the migration runs, and every boot re-applies each such
  snapshot in every collection rule to the current ladder
  (`core_roles.syncRules`), keyed on its lowest role. Inserting a level above
  it no longer excludes the new role, and reordering never leaves a rule
  granting a role that is now below its minimum. If a snapshot's minimum role
  was removed, boot refuses and names the rule. Only the exact
  `ruleAtLeast()` form is recognised; hand-written role checks are yours to
  maintain.

## 6. Account lifecycle and audit

Hooks in `core_accounts.pb.js` (admin only): `invite`, `resend-invite`,
`set-role`, `suspend`, `restore`, `delete` (tombstone: keeps the record, scrambles
email and password so the address can be re-invited), `purge` (hard-delete a
tombstone), and `GET /api/app/admin/accounts[?deleted=1]` (needed because
PocketBase hides other users' emails without `manageRule`).

Guards: no self-demotion/suspension/deletion; the last usable admin (live and
**verified**: a pending admin invitation does not count, since nobody can sign
in to it) cannot be demoted, suspended or deleted, checked inside the same
transaction so two admins demoting each other at once cannot both succeed. `audit_log` is append-only (no API writes; admin read), uses text ids so
purges do not cascade, and `action` is free text so apps can log their own.

## 7. Configuration (env, validated at boot)

Two sources, on purpose: **mail settings are configured in `/_/`** (stored in the
DB, encrypted with the settings key, and therefore inside the data backup);
the `SMTP_*` env vars are a fallback that **wins when set** — for a fresh
instance, or to recover from a broken dashboard. Everything else is env, with
`app_config.js` defaults for the app name, session length, idle sign-out and
superuser MFA (the env var wins over the config value; neither set means the
built-in default). A
missing relay is a boot **warning**, not an error, so a fresh instance starts
and `/_/` can be used to configure it (`SMTP_REQUIRED=1` makes it an error).

**Settings encryption** is whatever PocketBase was started with:
`--encryptionEnv=<VAR>` and a 32-character key in `<VAR>`. The boot asks
PocketBase which variable that is (`$app.encryptionEnv()`), so a host that
supplies its own key under another name counts, and a `PB_ENCRYPTION_KEY`
without the flag (which encrypts nothing) does not. The Docker image passes
`--encryptionEnv=PB_ENCRYPTION_KEY`.

See `data.env.example` for the full annotated list. Boot **refuses to start** on:
missing/unknown `APP_ENV`; bad `PB_PUBLIC_URL`; unknown `AUTH_METHODS`/`AUTH_MFA`;
MFA without both factors; unknown superuser MFA (env or `app_config.superuserMfa`)
or resolved `on` with no
mail (env or `/_/`); no mail with `SMTP_REQUIRED=1`; out-of-range
session/idle values (env or `app_config.sessionHours`/`idleMinutes`); malformed
`SUPERUSER_IPS`/`TRUSTED_PROXY_HEADERS`; half-set `BOOTSTRAP_ADMIN_*`
or a short bootstrap password; a bootstrap email that already has an account
(without `BOOTSTRAP_RECOVERY=1`); a settings key that is set but not 32
chars; an invalid ladder or `basePath`; users holding unlisted roles; a
`ruleAtLeast()` rule whose minimum role is gone; an invalid `OIDC_*` value or
`OIDC_ENABLED=true` without issuer, client ID and secret.

**`APP_ENV=production`** additionally requires an https `PB_PUBLIC_URL`,
settings encryption, rate limits on, `SUPERUSER_IPS` (a list, or `any`) **and
a stated superuser MFA** (no implicit default: `off` is a decision, not a
fallthrough; state it as `SUPERUSER_MFA` env or `superuserMfa` in
`app_config.js`);
refuses `DEV_SUPERUSER_SYNC=1` (also in the entrypoint). MFA for app users stays
the operator's choice (`AUTH_MFA`; a warning when off), and `SUPERUSER_MFA=off`
logs a warning naming the compensating controls.

`RATE_LIMITS=on` (default) enables PocketBase's limiter with its defaults plus
3/min on `requestOTP`, `requestPasswordReset`, `requestVerification`.

**First admin**: `BOOTSTRAP_ADMIN_EMAIL`/`PASSWORD` create an admin on first
boot and write a `bootstrap_admin` marker in `core_meta` in the same
transaction. Later boots ignore the variables, even if every admin is later
removed; see §11. If the email already has an account (an existing database
without the marker, e.g. an app adopting the base), boot refuses unless
`BOOTSTRAP_RECOVERY=1`, which promotes that account and replaces its password.

## 8. Boot sequence (`core_boot.pb.js`, on `serve` only)

1. Apply migrations (`serve` would do it after `onBootstrap`; boot needs the schema).
2. Validate env; collect every error; throw → container exits non-zero.
3. Check/sync the role ladder; re-apply `ruleAtLeast()` rules to it.
4. Settings: app name/URL (= `PB_PUBLIC_URL`), sender and SMTP (env **wins**;
   when the env says nothing, the values saved in `/_/` are left untouched),
   rate limits, superuser IPs, trusted proxy headers (only when set).
5. `users`: password/OTP on/off, OTP length 6 / 10 min, MFA rule, token
   lifetime, new-location alert (on with password sign-in only), mail templates
   (links under `basePath`). `_superusers`: token lifetime; OTP + MFA only when
   the resolved superuser MFA is on (set to `false` otherwise, so an old database converges).
   A stricter MFA policy than last boot rotates the covered accounts' tokens.
   OIDC: discovery and the native provider applied (never fatal unless the
   env is invalid).
6. Bootstrap admin, once (refuses an existing account without `BOOTSTRAP_RECOVERY=1`).
7. Log one summary line, starting `pocketbase-base <release>:`.

Other CLI commands (`superuser upsert`, `migrate`) skip all of it.

## 9. Creating a new app

1. Start from a release tag, keeping the shared history (never copy files or
   squash; merges depend on it):
   `git clone --origin base <base-url> my-app && cd my-app && git checkout -B main v0.1.0`,
   then `git remote add origin <your-repo>` and push. Work on `main`.
2. `pb_hooks/app_config.js`: `appName`, the role ladder, `defaultRole`,
   `sessionHours`/`idleMinutes`/`superuserMfa` (the env vars win when set),
   and `basePath` if the shell does not own the site root.
3. Frontend: `src/app.config.ts` (tagline, logo, sign-in wording, home, nav,
   routes), `src/app/app.css` (brand tokens), `public/brand/` (logo, favicon).
4. Replace the starter example: delete `pb_migrations/1710000000_app_example_notes.js`,
   `src/app/pages/NotesPage.tsx`, its `app.config.ts` entries, the `.note` rules in
   `app.css`, and `tests/app.example.test.mjs`. Core tests are unaffected: they run
   against core files only, with their own fixture ladder (`tests/fixtures/`).
5. Schema: new migrations from `1710000000` up; build rules with
   `roles.ruleAtLeast()`.
6. `docker build -t my-app:latest .`, then run `../dev-app` from
   `dev-app.example/` with `image: my-app:latest`.
7. Tests: `node --test tests/*.test.mjs` runs core, image and app tests; write
   yours as `tests/app.*.test.mjs` with the helpers in `tests/harness.mjs`
   (`startPocketBase`, `startMailpit`, `signIn`, `inviteAndAccept`, `testEnv`).
8. Version the app on its own (its own tags, images, deploys). The base release
   it carries is `pb_hooks/core_version.js`.

## 10. The upstream contract

The base is the maintained upstream of every app built on it. Apps receive
base fixes by ordinary `git merge` of tagged releases, which works only while
these hold:

- **Ownership (§3).** The base owns core authentication, security, account
  administration, the shared UI and core migrations. Each app owns its business
  logic, branding, role ladder, configuration and app migrations.
- **Apps never edit core files.** A need the extension points cannot meet is a
  base change: make it in the base (small, general, tested), release it, merge
  it. A generic fix found in an app goes back to the base the same way.
- **One history.** Apps are created from the base repository (§9) and merge it;
  never copy files across, squash a base merge, or rewrite history that
  contains one. No submodules, package registries, or runtime dependency on the
  base: the app repository is complete and builds, deploys and versions on its
  own.
- **Migrations are append-only.** Never edit, rename or delete a migration that
  has been applied anywhere; change schema with a new migration (core:
  `1700000000–1709999999`, app: `1710000000+`). Core migrations are idempotent,
  so they apply over existing app data.
- **No automatic upgrades.** An app adopts a release when its maintainers merge,
  test and deploy it.

**Releases.** The base is versioned `vMAJOR.MINOR.PATCH` with git tags on
`main`; `pb_hooks/core_version.js` carries the same number. Before 1.0, a minor
bump may need app changes (named in the tag message); a patch never does.
Release steps: full test suite green (including the upgrade test against the
previous tag), bump `core_version.js`, commit, tag `vX.Y.Z` with release notes
in the tag message.

**Which release is an app on?** `pb_hooks/core_version.js` in the app (also the
first word of the boot log line), or exactly:
`git describe --tags --match 'v*' --abbrev=0` (with the base's tags fetched).

**Adopting a release** (in the app repository):

```
git remote add base <base-url>          # once
git fetch base --tags
git merge v0.2.0                         # a tag, not base/main
```

Git merges core files silently when the app's earlier edits do not overlap
the base's, so after the merge (conflicts or not) put every core path back to
the release, and check nothing drifted:

```
CORE="pb_hooks/core_* pb_migrations/170* frontend/src/core frontend/src/main.tsx
  frontend/vite.config.ts frontend/src/vite-env.d.ts tests/core.* tests/harness.mjs tests/frontend.auth.test.mjs
  tests/image.e2e.test.mjs tests/portable.e2e.test.mjs tests/fixtures docker
  scripts/dev.sh scripts/package.sh scripts/fetch-pocketbase.sh pocketbase.version
  scripts/check-core.mjs dev-app.example LICENSE AGENTS.md docs/pocketbase-base.md docs/production.md"
set -f                                      # let git, not the shell, match the globs
git checkout v0.2.0 -- $CORE
git diff --stat v0.2.0 -- $CORE             # must print nothing
set +f
```

Then: `cd frontend && npm install` if `package.json` changed, `npm run
typecheck`, `node --test tests/*.test.mjs`, rebuild the image, deploy. The
upgrade is in the app's history as one merge commit; to back out, revert that
merge before deploying.

**Resolving conflicts.**

- *Core files* (`core_*`, `frontend/src/core/**`, core migrations, core tests):
  take the base's version (`git checkout --theirs <file>`), then move any app
  change that was in the file to an extension point, or propose it to the base.
  A conflict here means the contract was broken earlier.
- *App-owned files* (`app_config.js`, `app.config.ts`, `src/app/**`, app
  migrations, app tests): keep yours (`git checkout --ours <file>`); read the
  release notes for options to add (e.g. a new `app_config.js` key).
- *Shared files* (`Dockerfile`, `package.json`, `package-lock.json`,
  `index.html`, `data.env.example`, `README.md`, `.github/**`): merge by hand,
  keeping both sides' intent; regenerate `package-lock.json` with `npm install`
  rather than hand-merging it.
- Then run the whole suite before committing the merge.

## 11. Recovering admin access

If every app admin is suspended, deleted or forgotten: sign in to `/_/` as a
PocketBase superuser (`docker compose exec pocketbase /usr/local/bin/pocketbase
superuser upsert EMAIL PASS --dir=/pb_data --encryptionEnv=PB_ENCRYPTION_KEY`),
open `users`, set `role = admin`, `suspended = false` on a person's record, and
have them reset their password. Superuser edits bypass API rules **and the
audit log**; note what you did.

## 12. PocketBase JSVM gotchas

Written on 0.42, re-verified on 0.43.1 by the full suite (the version in `pocketbase.version` is the one tested; re-verify after every bump).

- Every `routerAdd`/`on*` callback runs as its own program: `require` helpers
  **inside** the callback; top-level functions of a `*.pb.js` are not visible.
- Plain modules (`core_lib.js`, `app_config.js`) are not `*.pb.js`, so PocketBase
  does not execute them on load; only `require` does. Migrations can `require`
  them via `__hooks`.
- `onServe` is not exposed to JS; `onBootstrap` runs *before* serve's migrations.
- Go multi-returns and slices: prefer reassigning arrays to mutating them.
- The SDK's `options.body` **replaces** the request body (shallow merge); send the
  whole body when adding `mfaId`.
- Collection auth options (otp, mfa, templates) need
  `collection.unmarshalJSON(collection.marshalJSON())` before editing.
- In `onRecordAuthRequest`, `e.next()` **throws** ("mfa required", after
  writing the 401 `{mfaId}`) when a second factor is pending; code after it
  runs only on success. OAuth2's native finalizer saves a new link *before*
  that, so audit a link without relying on `e.next()` returning.
- Native record-auth events have no `e.request`; read headers with
  `e.requestInfo().headers` (snake_case names). A `routerUse` middleware may
  read `e.requestInfo().body`; the handler still gets the body.

## 13. Decisions (short log)

| Decision | Why |
|---|---|
| Native auth only (password, OTP, MFA); TOTP deferred | TOTP needs custom crypto in the JSVM and a security boundary of our own; native covers v1 |
| Admin actions as hooks, REST locked | Guards (last admin, self) and audit must not be bypassable |
| Token rotation on suspend/delete | authRule does not cover refresh or live tokens (verified) |
| Bootstrap marker, not "no admins" | A stale env must never recreate an admin later |
| Ladder in a server module, synced at boot | One source of truth; migrations and frontend both read it |
| Git upstream + core/app ownership | Apps receive base fixes by merge, without a package system |
| Tagged releases, version in `core_version.js` | An app can say which base it runs and adopt a known, tested state; a file travels with every merge and every build, a tag needs git |
| Extension points as plain config, not plugins | `app_config.js`/`app.config.ts` keys and env cover every difference seen in real apps; a plugin system would be more base to maintain than the apps it serves |
| Sliding sessions, idle sign-out opt-in | Re-signing in all day is friction with little security gain on per-user machines; an unused browser still expires with the token. Shared machines opt in to `AUTH_IDLE_MINUTES` |
| `sessionHours`/`idleMinutes`/`superuserMfa` in `app_config.js`, env wins | An app declares its session policy and superuser MFA with its other config, including on hosts where env is not the app's to set. An `app_config.js` without the keys (every existing app) resolves to the same built-in defaults as before, and production still refuses a superuser MFA stated nowhere |
| Only a 401 for the current token ends a browser session | 403/404 mean "not allowed this", 429/5xx are transient; and a late response must never clear (or resurrect) a newer session |
| Rotate tokens when MFA gets stricter | Same reason as role changes: MFA is checked at sign-in only, and sliding renewal would otherwise keep a pre-MFA token alive indefinitely |
| Re-sync `ruleAtLeast()` rules at boot | Snapshot rules silently diverged from the ladder; re-applying by their lowest role keeps "at least X" meaning that, and a vanished minimum fails loudly |
| Pending invitations are not admins | The last-admin guard must leave someone who can actually sign in |
| Missing mail is a warning | Refusing to boot left a fresh instance with no running `/_/` to configure mail in; `SMTP_REQUIRED=1` restores the hard check |
| Encryption and trusted proxy read from what PocketBase actually uses | A host may supply the settings key under its own name and manage the client-IP header itself; the base must detect, not assume, and must not overwrite |
| Only the manual ships in the repo | `docs/pocketbase-base.md` describes the artifact every clone needs; the progress tracker and agent rules are project scratch and live outside git |
| Mail catcher in the test harness only | Magic links, MFA and invites stay testable offline; the dev instance emails through a real relay, so a template can never ship `SMTP_HOST=mailpit` to production |
| Rotate tokens on role change | MFA is decided at sign-in only; a promotion must not ride an old password-only token |
| `APP_ENV=production` flag, fail closed | One switch turns every dev shortcut into a boot error; no separate hardening step to forget |
| Native superuser IP allowlist, not a proxy rule alone | The superuser API is on the same origin as the app; hiding `/_/` does not protect it |
| Superuser MFA off by default, stated explicitly in production | The operator's call (2026-12): an emailed second factor makes `/_/` depend on mail delivery and risks locking the operator out; `SUPERUSER_IPS` + proxy headers + blocking `/_/` upstream are the model. The flag (and `on`) stays so an app can choose otherwise without forking core |
| Mail configured in `/_/`, env wins as fallback | The operator edits mail in the dashboard, not an env file, so it belongs with the data (encrypted, backed up together); env still overrides for bootstrap and recovery, and never seeds a template |
| CSP, not a session framework | Token stays in the SDK's store; the CSP stops script that could read it |
| Bootstrap refuses existing accounts | Adopting the base on a live database must not silently promote someone and reset their password |
| No pre-release upgrade migrations | Apps that predate the first release merge it as-is (the core migration is idempotent); legacy app data fixes do not belong in the base. From v0.1.0 on, the upgrade test boots each release over the previous one's database |
| MIT licence; release notes in tag messages, no changelog file | Public repo; apps merge tags (§10) |
| Host wiring literal in `docker-compose.yml` | Compose cannot interpolate `${...}` from an `env_file`; values there (ports, image tag) were silently ignored, so plain `docker compose up` used the defaults |
| One version pin: `pocketbase.version` | The Dockerfile cannot read a file in `FROM`, so it repeats the values and a test keeps them equal. Tests, CI and the fetch script read the file |
| Portable path passes directories by flag, never defaults | A binary's default data/public directories differ between builds (the pinned image's defaults are `/pb_data` and `./pb_public`); explicit flags behave the same everywhere |
| Feature permissions opt-in, exact-role, default deny; stored in a locked core collection synced at boot | A separate mechanism keeps account administration (`atLeast("admin")`) unchanged and lets an app grant one action to one user without inventing groups. Apps declaring no catalogue behave exactly as before; unknown keys fail closed everywhere |
| OIDC trust settings env-only; linking needs a fresh local sign-in | An app admin must not be able to choose the identity provider or relax what its assertions may do (that would be account takeover and an MFA bypass for a role that cannot set passwords); a stolen session must not plant a lasting SSO identity. Presentation stays editable |
| An unreachable OIDC provider never stops boot | Local sign-in must survive a provider outage; invalid env still refuses to start like every other setting |
| No platform manifest in the repo | The app is a plain PocketBase app; whoever hosts it writes their own descriptor from the release tree |

## 14. Run it anywhere on a stock PocketBase

The app is plain PocketBase: `pb_hooks/`, `pb_migrations/`, a built `pb_public/`
and an empty data directory. Nothing in it needs the Docker image.

**Upstream.** PocketBase is developed at https://ganigeorgiev.com/pocketbase/pocketbase
(the GitHub repository is archived and stops at v0.40.6). Tags there are the
source of truth for versions. The pinned version and the image it is unpacked
from are in `pocketbase.version`; bump there (and the Dockerfile ARGs), rerun
all tests.

**1. Build the release.** `scripts/package.sh [dir]` builds the frontend (set
`VITE_TIMEZONE` for displayed dates) and writes `release/{pb_hooks,pb_migrations,pb_public}`
plus a deterministic `release.tar.gz` and `.sha256`. There is no `pb_data` in it.

**2. Get a binary.** Any stock PocketBase of the pinned version.
`scripts/fetch-pocketbase.sh` unpacks the pinned one into `.cache/` (Docker is
needed once, only for that); running it needs no Docker.

**3. Run it.** Always pass the directories; do not rely on defaults:

```
APP_ENV=development PB_PUBLIC_URL=http://127.0.0.1:8090 AUTH_METHODS=password \
BOOTSTRAP_ADMIN_EMAIL=you@example.com BOOTSTRAP_ADMIN_PASSWORD=<10+ chars> \
PB_ENCRYPTION_KEY=<32 chars> \
./pocketbase serve --http=127.0.0.1:8090 --dir=./pb_data --hooksDir=./pb_hooks \
  --migrationsDir=./pb_migrations --publicDir=./pb_public --encryptionEnv=PB_ENCRYPTION_KEY
```

The data directory may be empty or absent; migrations create the schema and the
first boot creates the bootstrap admin (once). That example needs no mail server
(boot warns until one is configured).

**Operator steps that the image does for you:**

| In the image | On a bare binary |
|---|---|
| `DEV_SUPERUSER_SYNC` seeds the dashboard superuser | Run once before serve: `./pocketbase superuser upsert EMAIL PASS --dir=./pb_data --encryptionEnv=PB_ENCRYPTION_KEY` (same flags as serve). Not needed for the app itself, only for `/_/` |
| `PUID`/`PGID`, ownership of the data dir | Run the process as the user that owns the data directory |
| Absolute `/pb_hooks`, `/pb_public`, `/pb_migrations` | Whatever paths you pass in the flags above |
| `TZ` | Optional; the server does not read it. Displayed dates use `VITE_TIMEZONE`, fixed at build time |
| `PB_PORT`, healthcheck | `--http=...`; probe `/api/health` |

**First boot in production.** Required: https `PB_PUBLIC_URL`, settings
encryption (`--encryptionEnv`), `SUPERUSER_IPS` (or `any`), a stated
`SUPERUSER_MFA` (env or `app_config.superuserMfa`, §7). Mail can be configured in `/_/` after the first boot (or
given as `SMTP_*`); until then the boot warns and nothing is emailed.

**On a hosting platform** that runs stock PocketBase from a release tree:

- *Directories*: the platform passes its own `--dir`/`--hooksDir`/
  `--publicDir`; nothing in the base hard-codes `/pb_public` (the `basePath`
  page is found beside `pb_hooks`).
- *Settings encryption*: if the platform passes its own `--encryptionEnv`, that
  key is used and detected; do not also set `PB_ENCRYPTION_KEY`.
- *Client IP*: if the platform manages PocketBase's trusted-proxy setting, leave
  `TRUSTED_PROXY_HEADERS` unset so the base does not overwrite it.
- *Superuser access*: if the platform blocks `/_/` and the superuser API itself
  (and administers the app through its own superuser), use `SUPERUSER_IPS=any`
  and superuser MFA off (env or `app_config.js`); an address list or an emailed code would get in its
  way.
- *Mail*: outbound SMTP must be allowed by the platform's network policy;
  configure the relay in `/_/` (or the platform's settings UI) or as `SMTP_*`
  variables.
- *Public URL*: set `PB_PUBLIC_URL` to the address users open; every emailed
  link is built from it.
- *Descriptor file*: platforms that need one generate it from the release tree
  themselves (the version is in `pocketbase.version`). The base commits none and
  names no host.
- Migrations run on start as usual; every restart re-applies the env config.

**Tests.** `node --test tests/*.test.mjs` runs core, upgrade, downstream,
frontend-guard, image and app tests (Docker: Mailpit and the image). `PB_BIN=$(scripts/fetch-pocketbase.sh) node --test tests/portable.e2e.test.mjs`
packages the release, then boots the bare binary on an empty directory with no
Docker and no mail server, signs in and exercises the core routes. Setting
`PB_BIN` for the other test files also runs them against that binary instead of
the image.


### Foundation maintenance utilities

- **Core drift:** in a downstream checkout, run `node scripts/check-core.mjs` after fetching the trusted PBB release tag (or `node scripts/check-core.mjs <trusted-commit>` before tagging). The checker compares the adopted version and core paths against that commit, including staged/unstaged changes and extra tracked or nonignored files. Exit 1 means drift; exit 2 means the reference could not be verified. It does not fetch or change files. Run it before downstream release; do not run it against a moving upstream while developing PBB itself. App-owned and shared files are excluded. Ensure the base tag is unambiguous; pass a trusted explicit ref if app tags collide.
- **Structured logging:** in server hooks, use `` require(`${__hooks}/core_log.js`).log(e.app, "info", "orders", "order.completed", { count: 1 }) ``. Levels are debug/info/warn/error. Use constant identifiers and selected scalar fields only; never log tokens, secrets, raw requests/errors or personal data. Native PocketBase handles storage, retention and log filtering; logs do not replace the transactional audit trail.
- **Settings > About:** shows the application version (from frontend/package.json), adopted PBB version, pinned PocketBase target, and frontend build ID. The target is a build-time pin, not a live binary version probe; hosting platforms should run the matching version. Keep the app package version in sync with app releases.

### Optional granular feature permissions

The account role ladder still governs account administration and existing `atLeast`/`ruleAtLeast` checks. Feature permissions are independent, additive, exact-role only, and default deny. An app admin is not a feature superuser. PocketBase `_superusers` retain their native ability to bypass collection rules; do not use superuser credentials as application users.

Opt in from the app-owned `pb_hooks/app_config.js`:

```js
permissions: [
  { key: "orders.manage", label: "Manage orders" },
  { key: "menus.print", label: "Print menus" },
],
roles: [
  { value: "user", label: "User" },
  { value: "staff", label: "Staff", permissions: ["menus.print"] },
  { value: "admin", label: "Admin" },
],
defaultRole: "user",
```

A key may also be declared as a string. Keys are lowercase identifiers with optional dot-separated segments (letters, digits, underscores; start each segment with a letter; maximum 80 characters). Invalid/duplicate declarations or unknown preset keys stop boot. No declarations means no feature editor or change to existing app account/profile responses. Granting a permission directly and via the exact role gives one effective grant; removing either leaves the other.

The append-only core migration creates locked `core_feature_grants` storage. Every API rule on it is `null`, so no ordinary user or app admin (or guest) may read or write it through native REST; PocketBase `_superusers` bypass collection rules natively (the superuser API can read and edit rows, or use `/_/`), and the existing account-admin authority guards the dedicated checkbox endpoint. Role presets synchronize at boot. Removing a permission from the catalogue purges its grants at boot (re-adding it does not resurrect old direct grants). Admin audit rows record each direct grant/revocation; preset changes are system actions. Direct grants do not invalidate sessions; revocation is checked on the next request. Existing role changes still rotate the token key. Back up before migration.

**Native collection rule** (app migration after core migrations):

```js
migrate((app) => {
  const p = require(__hooks + "/core_permissions.js")
  const orders = app.findCollectionByNameOrId("orders")
  orders.updateRule = p.ruleHasPermission("orders.manage") +
    ' && owner = @request.auth.id && @request.body.owner:isset = false'
  app.save(orders)
})
```

This generates a native rule, not a runtime JS call. Add it with `&&` to existing ownership/tenant/status filters (group existing OR expressions). Configure the key before running the migration. Unknown keys generate an always-deny expression; after correcting a typo, use a new migration to regenerate the rule. Removing a known permission disables its old rule because matching persisted grants are removed. Keep migrations append-only.

**Several keys in one rule.** Each `ruleHasPermission(key)` call wraps the grants join under a per-key alias (`@collection.core_feature_grants:pbbp_<hex of key>`), so two different keys AND-ed together are evaluated as two independent joins and both must match (fail closed: a missing grant denies the record). A key named twice shares its alias and therefore its join, which is harmless. Do not write `@collection.core_feature_grants.<field>` by hand in a rule: without an alias PocketBase resolves every reference through one shared join, so two different keys written that way could never both match. Compose owner/tenant/status filters with `&&` as usual (group existing OR expressions); the test covers a single key, two keys AND-ed (one direct, one role preset), an owner/tenant filter that still denies, and the same rule after a role change.

**Custom action** (app hook):

```js
routerAdd("POST", "/api/app/print-menu", (e) => {
  const p = require(__hooks + "/core_permissions.js")
  const user = p.requirePermission(e, "menus.print")
  if (!user) return
  // Apply existing target ownership/tenant constraints before performing the action.
  return e.json(200, { ok: true })
})
```

`hasPermission(e, key)` is a boolean check; `requirePermission(e, key)` returns the current live users record or writes 401/403 and returns null. Neither grants access based on rank. Custom route database access bypasses native rules: apply record/tenant checks yourself. UI visibility is not an authorization boundary.

The account admin page shows direct checkboxes and separately lists exact-role grants. Suspended accounts display assignments but cannot exercise them. Each checkbox update is transactional with its audit row, and unknown keys are rejected.

Run `PB_BIN=$(scripts/fetch-pocketbase.sh) node --test tests/core.permissions.test.mjs` (or use the pinned Docker image) to exercise real PocketBase enforcement. Verify browser UI and native-rule integration before release.
