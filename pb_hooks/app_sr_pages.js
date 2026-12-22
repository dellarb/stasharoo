// Public, signed-out pages and agent-facing discovery documents.
//
// Everything here is plain HTML / Markdown / JSON served without JavaScript and
// without authentication, so `curl` and agent tools can read it. The browser
// app is a separate React shell that needs JS and owns `/`: opening `/` without
// a session lands on the sign-in screen, which carries the same small agent
// links for people who are not signing in. This hub stays on `/docs` (and the
// other doc routes below) as the JavaScript-free entry point an agent can curl.
//
// Sources of truth:
//   - routes/contract/skill: app_sr_contract.js (never duplicated here)
//   - app name/version: app_config.js, manifest.json
const contract = require(__hooks + "/app_sr_contract.js")

// The repository has manifest.json beside pb_hooks; a packaged release does
// not (scripts/package.sh copies only pb_hooks, pb_migrations and pb_public),
// so fall back to the contract's info.version, which is always present.
function version() {
  try {
    const fromManifest = require(`${__hooks}/../manifest.json`).version
    if (fromManifest) return String(fromManifest)
  } catch {
    // release layout: no manifest.json
  }
  try {
    return String(contract.contract().info.version || "")
  } catch {
    return ""
  }
}

function appName() {
  try {
    return String(require(__hooks + "/app_config.js").appName || "Stasharoo")
  } catch {
    return "Stasharoo"
  }
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

const AUTH_HEADER = "X-Stasharoo-Key"
const TOKEN_HEADER = "Authorization"

/** Machine-readable index of everything an agent needs, in one place. */
function discovery() {
  return {
    name: appName(),
    version: version(),
    description: "API-first tables and file buckets. Discover resources, read schemas, upsert rows, share files.",
    auth: {
      apiKey: { header: AUTH_HEADER, format: "srk_<id>.<secret>", note: "Send scoped API keys in this header." },
      userToken: { header: TOKEN_HEADER, note: "Bearer token from the browser session or sign-in endpoint." },
    },
    docs: {
      skill: "/SKILL.md",
      openapi: "/openapi.json",
      openapiVersioned: "/api/v1/openapi.json",
      llms: "/llms.txt",
      robots: "/robots.txt",
      docs: "/docs",
    },
    endpoints: {
      principal: "/api/v1/me",
      tables: "/api/v1/tables",
      buckets: "/api/v1/buckets",
      health: "/api/health",
      config: "/api/app/config",
    },
    public: {
      note: "Public reads require no key: /public/v1/... and /share/{token}.",
      tablesSchema: "/public/v1/tables/{ref}/schema",
      tablesRows: "/public/v1/tables/{ref}/rows",
      bucketFiles: "/public/v1/buckets/{ref}/files",
      share: "/share/{token}",
    },
    quickstart: [
      "GET /openapi.json — the full contract (paths, bodies, errors).",
      "GET /docs — the public documentation hub (no sign-in, no JavaScript).",
      "GET /SKILL.md — operating instructions and the route catalogue.",
      "GET /api/v1/me — confirm which key/principal you are.",
      "POST /api/v1/tables — create a table; slug/keys derive from name/label.",
      "POST /api/v1/tables/{ref}/rows/upsert — idempotent ingestion with {match_by,rows}.",
    ],
  }
}

function docsPage(pageTitle) {
  const name = esc(appName())
  const title = esc(pageTitle || `${appName()} — tables and files for people and agents`)
  const v = esc(version())
  const routes = contract.routes || []
  const routeRows = routes
    .map(
      ([method, path, summary]) =>
        `<tr><td><code>${esc(method)}</code></td><td><code>/api/v1${esc(path)}</code></td><td>${esc(summary)}</td></tr>`,
    )
    .join("")

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${name}: API-first tables and file buckets. Public API docs, OpenAPI contract and agent instructions available without signing in.">
<meta name="robots" content="index, follow">
<link rel="icon" href="/brand/favicon.ico" sizes="48x48">
<link rel="icon" type="image/png" sizes="32x32" href="/brand/icon-32.png">
<link rel="apple-touch-icon" sizes="180x180" href="/brand/icon-180.png">
<meta name="theme-color" content="#3B2417">
<link rel="alternate" type="text/markdown" href="/SKILL.md" title="Agent instructions (SKILL.md)">
<link rel="alternate" type="application/json" href="/openapi.json" title="OpenAPI contract">
<style>
@font-face{font-family:Inter;font-style:normal;font-weight:100 900;font-display:swap;src:url('/brand/fonts/inter-variable-latin.woff2') format('woff2')}
:root{--bg:#FDF3E7;--surface:#FFFDFA;--line:#EAD9C6;--line-strong:#C9AD92;--ink:#3B2417;--ink2:#5B4030;--ink3:#7D6452;--brand:#A04526;--brand2:#8A3A20;--tint:#FBEADA;--radius:12px;--font:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;font:400 1rem/1.55 var(--font);color:var(--ink);background:var(--bg);color-scheme:light}
*{box-sizing:border-box}
body{margin:0;min-height:100vh}
a{color:var(--brand)}
a:hover{color:var(--brand2)}
code{font:0.875rem ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--tint);padding:0.05rem 0.3rem;border-radius:4px}
.stripe{height:5px;background:var(--ink)}
.wrap{max-width:56rem;margin:0 auto;padding:0 1.25rem}
header.hero{padding:2.5rem 0 2rem}
.brand{display:flex;align-items:center;gap:0.75rem;line-height:1.25}
.brand img{display:block;width:3rem;height:3rem;border-radius:14px;mix-blend-mode:multiply}
.brand-text{display:grid}
.brand-text strong{font-size:1.15rem;font-weight:800;letter-spacing:-0.01em}
.brand-text span{font-size:0.8125rem;color:var(--ink3)}
h1{font-size:2rem;margin:1.75rem 0 0.5rem;letter-spacing:-0.015em;font-weight:800}
.lead{font-size:1.0625rem;color:var(--ink2);margin:0;max-width:40rem}
.cta{display:flex;flex-wrap:wrap;gap:0.75rem;margin-top:1.5rem}
.btn{display:inline-flex;align-items:center;gap:0.5rem;padding:0.6rem 1rem;border-radius:8px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink);text-decoration:none;font-weight:600;font-size:0.9375rem}
.btn:hover{border-color:var(--brand);color:var(--brand);background:var(--tint)}
.btn.primary{background:var(--brand);border-color:var(--brand);color:#fff}
.btn.primary:hover{background:var(--brand2);border-color:var(--brand2);color:#fff}
.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(min(19rem,100%),1fr));margin:2rem 0}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:1.25rem;box-shadow:0 1px 2px rgb(59 36 23/.07)}
.card h2{font-size:1rem;margin:0 0 0.35rem}
.card p{color:var(--ink2);font-size:0.9375rem;margin:0 0 0.75rem}
.card ul{margin:0;padding-left:1.1rem;font-size:0.9375rem}
.card li{margin:0.2rem 0}
.card li code{overflow-wrap:anywhere}
.agent{background:var(--tint);border:1px solid var(--line);border-radius:var(--radius);padding:1.25rem 1.5rem;margin:1.5rem 0}
.agent h2{margin:0 0 0.5rem;font-size:1.05rem}
.agent p{margin:0 0 0.75rem;color:var(--ink2);font-size:0.9375rem}
.agent ul{margin:0;padding-left:1.1rem;font-size:0.9375rem}
.agent li{margin:0.25rem 0}
pre{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:0.9rem 1rem;overflow:auto;font:0.8125rem/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;margin:0.75rem 0 0}
section.docs{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:1.25rem;margin-bottom:2rem}
section.docs h2{font-size:1.05rem;margin:0 0 0.75rem}
.tablewrap{overflow-x:auto;max-height:20rem;overflow-y:auto;border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:0.8125rem}
th,td{text-align:left;padding:0.45rem 0.6rem;border-bottom:1px solid var(--line);white-space:nowrap}
td:last-child{white-space:normal}
th{background:var(--surface);position:sticky;top:0;color:var(--ink3);font-weight:700}
footer{color:var(--ink3);font-size:0.8125rem;padding:0 0 2.5rem}
footer a{color:var(--ink2)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
@media (max-width:560px){h1{font-size:1.6rem}header.hero{padding-top:1.75rem}}
</style>
</head>
<body>
<div class="stripe"></div>
<div class="wrap">
  <header class="hero">
    <div class="brand">
      <img src="/brand/mark-256.png" alt="" width="48" height="48">
      <span class="brand-text"><strong>${name}</strong><span>Stash it. Sorted.</span></span>
    </div>
    <h1>Structured data and files, with an API first.</h1>
    <p class="lead">${name} provisions tables and buckets on demand, scopes every permission per resource, and keeps changes auditable. You drive it from the browser or from a scoped API key — the API below is the same one the app uses.</p>
    <div class="cta">
      <a class="btn primary" href="/tables">Sign in to the app</a>
      <a class="btn" href="/SKILL.md">Agent instructions (SKILL.md)</a>
      <a class="btn" href="/openapi.json">OpenAPI contract</a>
    </div>
  </header>

  <div class="agent">
    <h2>For agents and automated clients</h2>
    <p>This page and every document linked below are readable without signing in and without JavaScript. Start here:</p>
    <ul>
      <li><a href="/SKILL.md"><code>GET /SKILL.md</code></a> — operating instructions: auth header, table workflow, filters, permissions, limits, destructive-operation rules, full route catalogue.</li>
      <li><a href="/openapi.json"><code>GET /openapi.json</code></a> — OpenAPI 3.1 contract: every path, request body, error status (also at <a href="/api/v1/openapi.json"><code>/api/v1/openapi.json</code></a>).</li>
      <li><a href="/api/index.json"><code>GET /api/index.json</code></a> — machine-readable index of these URLs, auth headers and entry points.</li>
      <li><a href="/llms.txt"><code>GET /llms.txt</code></a> — the same pointer list in llms.txt form.</li>
      <li><a href="/robots.txt"><code>GET /robots.txt</code></a> — crawlers may read the documentation paths.</li>
    </ul>
    <pre>ORIGIN=https://your.stasharoo.example
curl -s "$ORIGIN/SKILL.md"
curl -s "$ORIGIN/openapi.json" | jq .paths
curl -s -H "X-Stasharoo-Key: $SRK" "$ORIGIN/api/v1/me"</pre>
  </div>

  <div class="grid">
    <div class="card">
      <h2>Tables</h2>
      <p>Typed columns, unique keys, atomic upserts and bulk batches. Row schemas are discovered per table, so an integration reads the schema before writing.</p>
      <ul>
        <li><code>GET /api/v1/tables/{ref}/schema</code></li>
        <li><code>POST /api/v1/tables/{ref}/rows/upsert</code></li>
        <li><code>GET /api/v1/tables/{ref}/rows?filter=…</code></li>
      </ul>
    </div>
    <div class="card">
      <h2>Buckets</h2>
      <p>Canonical paths, immutable file IDs, multipart uploads, folders and checksums — addressable by ID or by logical path.</p>
      <ul>
        <li><code>POST /api/v1/buckets/{ref}/files</code></li>
        <li><code>GET /api/v1/buckets/{ref}/files/{id}/content</code></li>
        <li><code>GET /api/v1/buckets/{ref}/content/{path}</code></li>
      </ul>
    </div>
    <div class="card">
      <h2>Keys and access</h2>
      <p>Issue scoped keys, grant read/create/update/delete per resource, publish a table or file for anonymous read, or mint a share link.</p>
      <ul>
        <li><code>POST /api/v1/keys</code></li>
        <li><code>PUT /api/v1/{kind}/{ref}/access/{principal_kind}/{principal}</code></li>
        <li><code>POST /api/v1/{kind}/{ref}/share-links</code></li>
      </ul>
    </div>
    <div class="card">
      <h2>History and recovery</h2>
      <p>Every write is an event. Roll back a field, version, deleted row or batch; deleted resources sit in the recycle bin until purged.</p>
      <ul>
        <li><code>GET /api/v1/{kind}/{ref}/history</code></li>
        <li><code>POST /api/v1/tables/{ref}/rollback</code></li>
        <li><code>GET /api/v1/recycle-bin</code></li>
      </ul>
    </div>
  </div>

  <section class="docs">
    <h2>API reference — <code>/api/v1</code></h2>
    <p class="lead" style="font-size:0.9375rem;margin-bottom:0.75rem">Send API keys in the <code>${AUTH_HEADER}</code> header (or a session token in <code>${TOKEN_HEADER}</code>). Full schemas and request bodies are in <a href="/openapi.json">/openapi.json</a>.</p>
    <div class="tablewrap">
      <table>
        <thead><tr><th>Method</th><th>Path</th><th>Purpose</th></tr></thead>
        <tbody>${routeRows}</tbody>
      </table>
    </div>
  </section>

  <footer>
    <p>${name}${v ? " " + v : ""} — development build; validate in a synthetic environment before use. <a href="/">Sign in</a> · <a href="/docs">Documentation</a>.</p>
  </footer>
</div>
</body>
</html>`
}

function llmsTxt() {
  const name = appName()
  return `# ${name}

> API-first tables and file buckets. Scoped API keys, per-resource permissions, auditable history. Development build; validate in a synthetic environment before use.

## Docs

- [Agent instructions (SKILL.md)](/SKILL.md): auth header, table workflow, filters, permissions, limits, route catalogue.
- [OpenAPI contract](/openapi.json): paths, request bodies, error statuses.
- [Machine index](/api/index.json): URLs, auth headers and entry points as JSON.
- [Documentation](/docs): human overview with the same links, no sign-in and no JavaScript.

## Entry points

- [Principal discovery](/api/v1/me)
- [Tables](/api/v1/tables)
- [Buckets](/api/v1/buckets)
- [Health](/api/health)

## Auth

- API keys: \`${AUTH_HEADER}: srk_<id>.<secret>\`
- Session tokens: \`${TOKEN_HEADER}: <token>\`
- Public reads: \`/public/v1/...\` and \`/share/{token}\` need no key.
`
}

function robotsTxt() {
  return [
    "User-agent: *",
    "Allow: /",
    "Allow: /SKILL.md",
    "Allow: /openapi.json",
    "Allow: /llms.txt",
    "Allow: /api/index.json",
    "Disallow: /_/",
    "Disallow: /api/v1/",
    "Disallow: /public/v1/",
    "Disallow: /share/",
    "",
  ].join("\n")
}

// /docs: the public documentation hub. The interactive console that needs a
// session lives in the app at /api-docs; this static page is the
// JavaScript-free entry point an agent or a signed-out human can read.
function docsHtml() {
  return docsPage(`Documentation — ${appName()}`)
}

module.exports = { docsHtml, discovery, llmsTxt, robotsTxt }
