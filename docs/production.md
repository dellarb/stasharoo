# Production: deploy, proxy, backup and restore

CORE DOC (pocketbase-base). Applies to every app built on the base.

## Host layout

```
<app>/                       on the host, no git checkout needed
├── docker-compose.yml       from dev-app.example/ (edit image tag and ports)
└── data/                    the ONLY state: back this up
    ├── data.db (+ -wal/-shm), auxiliary.db
    ├── storage/             uploaded files
    └── app.env              env (secrets) — see the repo's data.env.example
```

## Deploy

1. Build and publish from the repo: `docker build` + `docker push` to your registry.
2. On the host: `docker compose pull && docker compose up -d`.
3. Check: `docker compose logs pocketbase | grep pocketbase-base` shows the
   one-line summary (env, auth methods, MFA, superuser MFA, where SMTP came
   from — `env`, `settings` or `off` — rate limits, session, superuser IPs). A
   config problem stops the container with every error listed.

Migrations apply on start. **Rollback** = redeploy the previous image tag
**and** restore the backup taken before the upgrade (migrations are not run
down automatically).

## Production `app.env`

Set **`APP_ENV=production`**. Boot then refuses to start unless:

| Setting | Production rule |
|---|---|
| `PB_PUBLIC_URL` | `https://` origin |
| Settings encryption | a 32-character key in the variable PocketBase's `--encryptionEnv` names (the image: `PB_ENCRYPTION_KEY`) |
| `RATE_LIMITS` | not `off` |
| `SUPERUSER_IPS` | set: the admin network/VPN that may use the superuser API, or `any` when the proxy/platform in front blocks it |
| `SUPERUSER_MFA` | stated (env, or `superuserMfa` in `app_config.js`; env wins): `off` (default everywhere; password + allowlist) or `on` (emailed code too) |
| `DEV_SUPERUSER_SYNC` | not `1` (the entrypoint refuses it before PocketBase starts) |

It does **not** add a second factor to superusers by itself: say which you want.
Mail is not a boot condition (a fresh instance must start so `/_/` can be used
to configure it; boot warns until then, and `SMTP_REQUIRED=1` makes it an
error). Configure it before inviting anyone: invites, codes and resets need it.

Also choose:

- `AUTH_METHODS` and `AUTH_MFA`: MFA is the operator's call per app; `all` for
  anything sensitive, at least `admin`. Boot logs a warning when it is `off`.
- `AUTH_SESSION_HOURS` and `AUTH_IDLE_MINUTES`: env wins over the `sessionHours`/
  `idleMinutes` defaults in `app_config.js` (built-in defaults when neither says:
  8 hours, idle off). See [Sessions](#sessions).
- `TRUSTED_PROXY_HEADERS`: see [Reverse proxy](#reverse-proxy).
- First boot only: `BOOTSTRAP_ADMIN_*`, then remove them.

- Single sign-on (optional): `OIDC_ENABLED=true`, `OIDC_ISSUER_URL` (https),
  `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`; register
  `PB_PUBLIC_URL/api/app/oidc/callback` at the provider. Decide
  `OIDC_AUTO_LINK` (only for a provider whose `email_verified` you trust) and
  `OIDC_TRUST_PROVIDER_MFA` (only if the provider enforces MFA for everyone who
  can reach this app). If the provider's token or JWKS endpoints are on another
  origin than the issuer, list it in `OIDC_TRUSTED_ORIGINS`. Keep at least one
  local sign-in method: it is how users link, and how everyone gets in while
  the provider is down. Changing issuer or client ID later unlinks everyone
  and ends affected users' sessions. Cached discovery endpoints must still
  satisfy the current trusted-origin and HTTPS policy.
  The client secret ends up in the database (PocketBase's `users` options), so
  it is in every backup. See the manual §4.

Host wiring is literal in `docker-compose.yml` (published port, image tag):
Compose cannot interpolate `${...}` from `env_file`, so a value placed in
`app.env` would be silently ignored. Only `PUID`/`PGID` still interpolate, from
the shell or a `.env` (`${PUID:-1000}` defaults are fine).

**What the encryption key does not cover.** The settings key encrypts
PocketBase's stored settings (SMTP password, S3 keys) only. The database,
uploaded files and backups are plain files: protect them with disk encryption,
host access control and encrypted, access-controlled backup storage.

## Superusers

The `/_/` dashboard is only the UI; the superuser **API** is at
`/api/collections/_superusers/*`, `/api/settings`, etc. on the same origin, so
hiding `/_/` at the proxy alone does not protect it. The base uses PocketBase's
own controls:

- `SUPERUSER_IPS`: PocketBase refuses every superuser request from any other IP.
  It only sees real client IPs if `TRUSTED_PROXY_HEADERS` is set (below).
- **Superuser MFA is off by default** (env `SUPERUSER_MFA`, else `superuserMfa`
  in `app_config.js`, else off; production requires it stated in one of the two).
  The trade: no lock-out when mail is down,
  but the password is the only secret. Set it `on` to require an
  emailed code as well (needs working SMTP and real, monitored addresses).
  With `off`, block `/_/` at the proxy too (below) and use a long unique
  password.
- Create superusers from the host:
  `docker compose exec pocketbase /usr/local/bin/pocketbase superuser upsert EMAIL PASS --dir=/pb_data --encryptionEnv=PB_ENCRYPTION_KEY`.

Restricting `/_/` at the proxy as well (below) is still worthwhile, and with
`SUPERUSER_MFA=off` it is the main extra layer.

## Mail settings

Configure SMTP in the dashboard: `/_/` > Settings > Mail settings, plus the
sender address in Application settings. It is stored in the database, encrypted
with the settings key, and backed up with it. The host must allow outbound
connections to the relay.

The `SMTP_*` env vars are a **fallback that wins when set**: fill them only to
bootstrap a fresh instance or when the dashboard is broken, and remove them
once mail works again. Leaving `SMTP_HOST` empty (the norm) means the stored
settings are used and never overwritten on restart.

## Sessions

The frontend keeps the PocketBase token in `localStorage` (the SDK default).

- **Lifetime (sliding)**: the resolved session length (`AUTH_SESSION_HOURS` env,
  else `sessionHours` in `app_config.js`, else 8h). While the app is open it renews
  the token before it runs out, so people in regular use stay signed in; a
  browser closed or asleep for longer than that signs in again. A copied token
  dies within that time unless it is itself refreshed or the account is changed
  (below).
- **Idle sign-out** (off by default): with a non-zero resolved idle limit
  (`AUTH_IDLE_MINUTES` env, else `idleMinutes` in `app_config.js`), an open
  browser signs out after that many minutes without activity, across all tabs,
  including when a closed browser is reopened. Use it on shared machines.
- **Server-side cut-off**: suspending, deleting or changing the role of an
  account rotates its token key, so every token it holds, anywhere, stops
  working at once (and open realtime subscriptions stop receiving). Changing
  a password does the same, and so does making MFA stricter (`AUTH_MFA`,
  `SUPERUSER_MFA`) for the accounts it now covers. Signing out in the browser
  only forgets the token on that device.
- **Content-Security-Policy**: every non-dashboard response carries a strict
  CSP (`script-src 'self'`, `frame-ancestors 'none'`) plus `nosniff`,
  `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`, so injected or
  third-party script cannot run and read the token. An app that loads
  resources from another origin sets `contentSecurityPolicy` in `app_config.js`.

## Reverse proxy

Terminate TLS in front (Caddy, nginx, Traefik) and proxy everything to the
container's port. `PB_PUBLIC_URL` must be the public origin, since every emailed
link is built from it.

- Publish the container port on `127.0.0.1` only (as `dev-app.example` does), so
  the proxy is the only way in.
- Set `TRUSTED_PROXY_HEADERS=X-Forwarded-For` (or the header your proxy sets).
  Without it, rate limits and `SUPERUSER_IPS` see the proxy's IP for everyone.
  The base trusts the **rightmost** address, the one your proxy appended, so a
  client cannot forge it — as long as nothing reaches PocketBase except the proxy.
  Unset leaves PocketBase's stored setting untouched (for hosts that manage it);
  `none` clears it.
- Restrict `/_/` to an admin network or VPN too, or do not expose it at all and
  use an SSH tunnel.

Caddy example:

```
app.example.com {
  @dashboard path /_/*
  handle @dashboard {
    @outside not remote_ip 10.0.0.0/8 192.168.0.0/16
    respond @outside 404
    reverse_proxy 127.0.0.1:8095
  }
  reverse_proxy 127.0.0.1:8095
}
```

## Backup

Everything is in `data/`. **Back up `app.env` too**: without the settings key
(`PB_ENCRYPTION_KEY`) the stored settings (the dashboard's SMTP password) cannot
be decrypted.
Backups hold every record in plain form: store them encrypted and access-controlled.

**Option A: consistent file copy (simplest).**

```bash
cd <app>
docker compose stop pocketbase
tar czf "backup-$(date +%Y%m%d-%H%M%S).tgz" data
docker compose start pocketbase
```

A few seconds of downtime; the copy is always consistent.

**Option B: online, via PocketBase.** In `/_/` → Settings → Backups, create a
backup (or schedule one, optionally to S3). It produces a zip of `pb_data`
consistently while running. It does **not** include `app.env`; copy that
separately (once, and on every change).

Keep backups off the host. Take one before every upgrade.

## Restore

```bash
cd <app>
docker compose down
mv data data.broken-$(date +%s)            # keep, don't delete
tar xzf backup-YYYYMMDD-HHMMSS.tgz         # recreates ./data (Option A)
# Option B zip: mkdir data && unzip <backup>.zip -d data && cp <saved app.env> data/
docker compose up -d
```

Then check the boot summary in the logs (it starts with the base release,
`pocketbase-base 0.1.0:`), sign in as an admin, and open
Accounts. Restore into the **same image version** that took the backup (or
newer; migrations bring it forward, never back).

## Upgrading

Back up first. Merge the base release into the app (docs/pocketbase-base.md
§10), run the tests, build, deploy. Migrations run on start; nothing is
applied twice. If the release makes MFA apply to more accounts, those accounts
sign in again once.

## Restore drill (do it once per app)

1. Take a backup of production.
2. On another machine/dir, restore it with the same image and a copy of `app.env`
   with `PB_PUBLIC_URL` changed to the drill URL (and `APP_ENV=development` if
   the drill URL is not https or `SUPERUSER_IPS` does not fit the drill host).
   Keep SMTP pointed at a relay: magic links and MFA codes need it. If mail is
   configured in `/_/` only, check whether the restored instance can actually
   send (Settings > Mail settings has a test), or set `SMTP_*` for the drill.
3. Sign in, open Accounts and a business page. Record the date in the app's README.
