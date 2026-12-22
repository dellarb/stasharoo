import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { createRequire } from "node:module"
const root = fileURLToPath(new URL("..", import.meta.url)),
  hooks = join(root, "pb_hooks")
const fail = (status, message) => {
  throw Object.assign(Error(message), { status })
}
function load(name, requireFn = () => ({ fail })) {
  const module = { exports: {} }
  new Function("require", "__hooks", "module", readFileSync(join(hooks, name), "utf8"))(requireFn, hooks, module)
  return module.exports
}
test("all application hooks and migrations parse", () => {
  for (const directory of ["pb_hooks", "pb_migrations"])
    for (const name of readdirSync(join(root, directory)).filter((n) => /^(app_|171).*\.js$/.test(n))) {
      assert.doesNotThrow(() => new Function(readFileSync(join(root, directory, name), "utf8")), name)
    }
})
test("checksum standard vectors and binary equivalence", () => {
  const hash = load("app_sr_hash.js"),
    z = load("app_sr_archive.js", (p) => (p.includes("hash") ? hash : { fail }))
  for (const bytes of [Buffer.alloc(0), Buffer.from("abc"), Buffer.from([0, 255, 128, 10, 0]), Buffer.alloc(1000, 129)])
    assert.equal(z.sha256(bytes), createHash("sha256").update(bytes).digest("hex"))
  assert.equal(z.crc(Buffer.from("123456789")), 0xcbf43926)
})
test("archive paths fail closed", () => {
  const z = load("app_sr_archive.js")
  for (const path of ["../x", "/x", "x/../../y", "x\\y", "x/%2e%2e/y", "C:x", "x//y", "x/./y"])
    assert.throws(() => z.path(path))
  assert.equal(z.path("folder/document.txt"), "folder/document.txt")
  assert.throws(() => z.decode(new Uint8Array(22)))
})
test("CSV handles quoted commas, newlines and formula-safe export", () => {
  const m = load("app_sr_import.js")
  const rows = m.parseCSV('code,label\r\n001,"Hello, world"\r\n002,"a\nb"')
  assert.deepEqual(rows.rows, [
    { code: "001", label: "Hello, world" },
    { code: "002", label: "a\nb" },
  ])
  assert.throws(() => m.parseCSV("x,x\n1,2"))
  assert.throws(() => m.parseCSV('a\n"broken'))
  assert.equal(m.escapeCSV("=1+1"), '"\'=1+1"')
})
test("schema conversions reject loss of significant text", () => {
  const m = load("app_sr_schema_edit.js")
  assert.equal(m.convert({ type: "text" }, { type: "integer" }, "42"), 42)
  assert.throws(() => m.convert({ type: "text" }, { type: "integer" }, "0042"))
  assert.throws(() => m.convert({ type: "decimal" }, { type: "integer" }, 2.5))
})
test("XML parser rejects DTD and malformed input", () => {
  const m = load("app_sr_xlsx.js", (p) =>
    p.includes("archive") ? { text: (b) => Buffer.from(b).toString("utf8") } : { fail },
  )
  assert.equal(m.xml(Buffer.from("<a><b>x&amp;y</b></a>")).children[0].text, "x&y")
  assert.throws(() => m.xml(Buffer.from("<!DOCTYPE a><a/>")))
  assert.throws(() => m.xml(Buffer.from("<a><b></a>")))
  assert.equal(m.excelDate(61, false), "1900-03-01T00:00:00.000Z")
  assert.throws(() => m.excelDate(60, false))
})
test("API contract has unique operation IDs and no credential examples", () => {
  const c = load("app_sr_contract.js"),
    spec = c.contract()
  const ids = Object.values(spec.paths).flatMap((p) => Object.values(p).map((o) => o.operationId))
  assert.equal(new Set(ids).size, ids.length)
  assert.match(c.skill(), /X-Stasharoo-Key/)
  assert.deepEqual(c.contract().components.securitySchemes.apiKey, {
    type: "apiKey",
    in: "header",
    name: "X-Stasharoo-Key",
  })
  assert.ok(spec.paths["/api/v1/tables/{ref}/rows/upsert"].post)
})
test("ZIP and XLSX roundtrip using compiled pinned vendor", () => {
  const require = createRequire(import.meta.url),
    vendor = require(join(root, "pb_hooks/vendor/fflate/index.js"))
  const z = load("app_sr_archive.js", (p) => (p.includes("vendor") ? vendor : { fail }))
  const encoded = z.encode({ "folder/a.txt": Buffer.from("hello") })
  assert.equal(Buffer.from(z.decode(encoded)["folder/a.txt"]).toString(), "hello")
  const x = load("app_sr_xlsx.js", (p) => (p.includes("archive") ? z : { fail }))
  const workbook = x.exportWorkbook(
    [{ key: "code" }, { key: "value" }, { key: "flag" }],
    [{ code: "0042", value: 3.5, flag: true }],
  )
  const parsed = x.workbook(workbook)
  assert.deepEqual(parsed.rows, [{ code: "0042", value: 3.5, flag: true }])
})
test("slug and column key derivation", async () => {
  const sl = load("app_sr_slug.js")
  const cases = [
    ["Cost centres", "cost-centres"],
    ["  Café Münü!! ", "cafe-munu"],
    ["2024 Sales", "t-2024-sales"],
    ["New", "table"],
    ["schema", "table"],
    ["!!!", "table"],
    ["abcdefghijklmno", "abcdefghijklmno-1"],
    ["A".repeat(100), "a".repeat(64)],
  ]
  for (const [input, expected] of cases) assert.equal(sl.slug(input, "table"), expected, input)
  assert.equal(
    sl.slug("Sales", "table", (x) => ["sales", "sales-2"].includes(x)),
    "sales-3",
  )
  assert.match(
    sl.slug("x".repeat(70), "table", (x) => x === "x".repeat(64)),
    /^x+-2$/,
  )
  const keys = [
    ["Unit price", "unit_price"],
    ["2nd Qty", "f_2nd_qty"],
    ["ID", "field_id"],
    ["Created", "field_created"],
    ["", "field"],
    ["日本語", "field"],
    ["Name", "name"],
  ]
  for (const [input, expected] of keys) assert.equal(sl.key(input), expected, input)
  assert.equal(
    sl.key("Name", (k) => ["name", "name_2"].includes(k)),
    "name_3",
  )
  assert.match(sl.key("Name ".repeat(20)), /^[a-z][a-z0-9_]{0,47}$/)
  // every output must satisfy the validators used by create() and parse()
  for (const t of ["A b", "9 lives", "__x__", "Ünï", "new", "by-id", "id", "x".repeat(200)]) {
    assert.match(sl.slug(t, "table"), /^[a-z][a-z0-9-]{1,63}$/)
    assert.match(sl.key(t), /^[a-z][a-z0-9_]{0,47}$/)
  }
})
test("frontend slug helpers match the server derivation", async () => {
  const sl = load("app_sr_slug.js"),
    fe = await import(join(root, "frontend/src/app/pages/slug.ts"))
  for (const t of [
    "Cost centres",
    "  Café Münü!! ",
    "2024 Sales",
    "New",
    "schema",
    "id",
    "Created",
    "Unit price",
    "x".repeat(100),
    "abcdefghijklmno",
  ]) {
    assert.equal(fe.slugify(t, "table"), sl.slug(t, "table"), t)
    assert.equal(fe.keyify(t) || "field", sl.key(t), t)
  }
})
test("public landing page and agent docs need no script and link every doc URL", () => {
  const c = load("app_sr_contract.js"),
    pages = load("app_sr_pages.js", (p) => (p.endsWith("app_sr_contract.js") ? c : { fail })),
    html = pages.docsHtml()
  const d = pages.discovery()
  // The sign-in screen is the single home page: the documentation hub is /docs.
  assert.equal(d.docs.docs, "/docs")
  assert.equal(d.docs.landing, undefined, "/ is the app, not a static landing page")
  // Readable without JavaScript: no script tags or event handlers at all.
  assert.doesNotMatch(html, /<script/i)
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i)
  // The agent-facing links are the same URLs the docs routes serve; the hub
  // itself is /docs, so it is not linked from inside itself.
  for (const href of [
    "/SKILL.md",
    "/openapi.json",
    "/api/v1/openapi.json",
    "/api/index.json",
    "/llms.txt",
    "/robots.txt",
  ])
    assert.ok(html.includes(`href="${href}"`), href)
  // Humans get a way into the app, and the route catalogue is embedded.
  assert.ok(html.includes('href="/tables"'), "a way into the app")
  assert.ok(html.includes('href="/"'), "links back to the sign-in page")
  for (const [method, path] of c.routes) assert.ok(html.includes(`/api/v1${path}`), `${method} /api/v1${path}`)
})
test("sign-in screen carries the agent links, so agents are not blocked by a login", () => {
  const signin = readFileSync(join(root, "frontend/src/app/pages/SignInNote.tsx"), "utf8")
  const config = readFileSync(join(root, "frontend/src/app.config.ts"), "utf8")
  // The page at "/" is the sign-in screen; its note is the app-owned SignInNote.
  assert.match(config, /signIn:\s*signInText/)
  for (const href of ["/SKILL.md", "/openapi.json", "/docs", "/api/index.json", "/llms.txt"])
    assert.ok(signin.includes(`href="${href}"`), href)
  assert.ok(signin.includes("X-Stasharoo-Key"))
  // A plain anchor, not a router Link: the docs are served outside the app shell.
  assert.ok(signin.includes('<a href="/SKILL.md">'))
})
test("machine index and llms.txt point at the same docs, no credentials", () => {
  const c = load("app_sr_contract.js"),
    pages = load("app_sr_pages.js", (p) => (p.endsWith("app_sr_contract.js") ? c : { fail })),
    d = pages.discovery()
  assert.equal(d.docs.skill, "/SKILL.md")
  assert.equal(d.docs.openapi, "/openapi.json")
  assert.equal(d.auth.apiKey.header, "X-Stasharoo-Key")
  const all = JSON.stringify(d) + pages.llmsTxt()
  for (const url of ["/SKILL.md", "/openapi.json", "/api/index.json", "/llms.txt", "/api/v1/me"])
    assert.ok(all.includes(url), url)
  // No example credentials: the index carries header names, never token values.
  assert.doesNotMatch(all, /srk_[a-z0-9]{15}\.[a-f0-9]{64}/)
  assert.match(pages.robotsTxt(), /Allow: \/SKILL\.md/)
  assert.match(pages.robotsTxt(), /Disallow: \/_/)
})
