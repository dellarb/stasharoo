// Deliberately bounded OOXML reader/writer. No DTD, external entities, macros,
// remote relationships or formula evaluation. Only ordinary workbook cells.
const a = require(__hooks + "/app_sr_auth.js"),
  z = require(__hooks + "/app_sr_archive.js")
function entity(s) {
  return s.replace(/&([^;]{1,20});|&/g, (m, key) => {
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
    if (Object.prototype.hasOwnProperty.call(named, key)) return named[key]
    if (key && /^#(?:x[0-9a-f]+|[0-9]+)$/i.test(key)) {
      const n = key[1].toLowerCase() === "x" ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10)
      if (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) && (n >= 32 || [9, 10, 13].includes(n)))
        return String.fromCodePoint(n)
    }
    a.fail(422, "Unsupported XML entity")
  })
}
function xml(bytes) {
  if (!bytes) a.fail(422, "Missing workbook XML")
  const source = z.text(bytes).replace(/^\uFEFF/, "")
  if (source.length > 12000000 || /<!DOCTYPE|<!ENTITY/i.test(source)) a.fail(422, "Unsafe workbook XML")
  const root = { name: "#document", attrs: {}, children: [], text: "" },
    stack = [root]
  let i = 0,
    n = 0
  while (i < source.length) {
    const top = stack[stack.length - 1]
    if (source[i] !== "<") {
      let end = source.indexOf("<", i)
      if (end < 0) end = source.length
      top.text += entity(source.slice(i, end))
      i = end
      continue
    }
    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4)
      if (end < 0) a.fail(422, "Invalid XML comment")
      i = end + 3
      continue
    }
    if (source.startsWith("<?", i)) {
      const end = source.indexOf("?>", i + 2)
      if (end < 0 || i !== 0 || !source.startsWith("<?xml", i)) a.fail(422, "Unsupported XML instruction")
      i = end + 2
      continue
    }
    if (source.startsWith("<![CDATA[", i)) {
      const end = source.indexOf("]]>", i + 9)
      if (end < 0) a.fail(422, "Invalid XML CDATA")
      top.text += source.slice(i + 9, end)
      i = end + 3
      continue
    }
    if (source.startsWith("<!", i)) a.fail(422, "Unsupported XML declaration")
    let end = i + 1,
      quote = ""
    for (; end < source.length; end++) {
      const c = source[end]
      if (quote) {
        if (c === quote) quote = ""
      } else if (c === "'" || c === '"') quote = c
      else if (c === ">") break
    }
    if (end === source.length) a.fail(422, "Unclosed XML tag")
    const raw = source.slice(i + 1, end).trim()
    i = end + 1
    if (raw[0] === "/") {
      if (stack.length === 1 || raw.slice(1).trim() !== top.full) a.fail(422, "Mismatched XML tag")
      stack.pop()
      continue
    }
    const self = raw.endsWith("/"),
      body = self ? raw.slice(0, -1).trim() : raw,
      match = /^([A-Za-z_][\w.:-]*)([\s\S]*)$/.exec(body)
    if (!match || ++n > 200000 || stack.length > 40) a.fail(413, "XML complexity limit")
    const attrs = Object.create(null)
    let rest = match[2]
    while (rest.trim()) {
      const attr = /^\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(rest)
      if (!attr || Object.prototype.hasOwnProperty.call(attrs, attr[1]) || Object.keys(attrs).length > 100)
        a.fail(422, "Invalid XML attribute")
      attrs[attr[1]] = entity(attr[2] === undefined ? attr[3] : attr[2])
      rest = rest.slice(attr[0].length)
    }
    const node = { name: match[1].split(":").pop(), full: match[1], attrs, children: [], text: "" }
    top.children.push(node)
    if (!self) stack.push(node)
  }
  if (stack.length !== 1 || root.children.length !== 1 || root.text.trim()) a.fail(422, "Invalid XML document")
  return root.children[0]
}
const children = (n, name) => (n ? n.children.filter((x) => x.name === name) : [])
const child = (n, name) => children(n, name)[0]
function rich(n) {
  return n
    ? children(n, "t")
        .map((x) => x.text)
        .concat(children(n, "r").map((r) => child(r, "t")?.text || ""))
        .join("")
    : ""
}
function relpath(target) {
  if (typeof target !== "string" || target.includes(":") || target.includes("\\") || target.includes("%"))
    a.fail(422, "External workbook relationship")
  const name = target.startsWith("/") ? target.slice(1) : "xl/" + target
  if (!name.startsWith("xl/")) a.fail(422, "Invalid workbook relationship")
  return z.path(name)
}
function styles(entries) {
  if (!entries["xl/styles.xml"]) return []
  const doc = xml(entries["xl/styles.xml"]),
    custom = new Map()
  for (const n of children(child(doc, "numFmts"), "numFmt"))
    custom.set(Number(n.attrs.numFmtId), n.attrs.formatCode || "")
  return children(child(doc, "cellXfs"), "xf").map((n) => {
    const id = Number(n.attrs.numFmtId || 0)
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47)) return true
    const fmt = custom.get(id) || ""
    return /[ymdhis]/i.test(fmt.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ""))
  })
}
function colIndex(ref) {
  const m = /^([A-Z]{1,3})([1-9]\d*)$/.exec(ref)
  if (!m) a.fail(422, "Invalid cell address")
  let n = 0
  for (const c of m[1]) n = n * 26 + c.charCodeAt(0) - 64
  if (n > 100 || Number(m[2]) > 501) a.fail(413, "Workbook exceeds 500 rows or 100 columns")
  return n - 1
}
function excelDate(n, mode1904) {
  if (!Number.isFinite(n) || n < 0 || n > 2958465 || (!mode1904 && Math.floor(n) === 60))
    a.fail(422, "Unsupported Excel date")
  return new Date(
    (mode1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, n < 60 ? 31 : 30)) + Math.round(n * 86400000),
  ).toISOString()
}
function workbook(input, sheet) {
  const entries = z.decode(input)
  if (Object.keys(entries).some((k) => /vbaProject|\.bin$|externalLinks\//i.test(k)))
    a.fail(422, "Macros and external workbook links are not supported")
  const wb = xml(entries["xl/workbook.xml"]),
    rels = xml(entries["xl/_rels/workbook.xml.rels"]),
    sheets = children(child(wb, "sheets"), "sheet")
  if (!sheets.length || sheets.length > 100) a.fail(422, "Workbook has no usable sheets")
  const choices = sheets.map((n) => n.attrs.name),
    selected = sheet === undefined || sheet === "" ? sheets[0] : sheets.find((n) => n.attrs.name === sheet)
  if (!selected) a.fail(422, "Sheet not found")
  const rel = children(rels, "Relationship").find(
    (n) => n.attrs.Id === selected.attrs["r:id"] || n.attrs.Id === selected.attrs.id,
  )
  if (
    !rel ||
    String(rel.attrs.TargetMode || "").toLowerCase() === "external" ||
    !String(rel.attrs.Type || "").endsWith("/worksheet")
  )
    a.fail(422, "Invalid sheet relationship")
  const target = relpath(rel.attrs.Target),
    doc = xml(entries[target])
  if (doc.name !== "worksheet") a.fail(422, "Not a worksheet")
  const shared = entries["xl/sharedStrings.xml"] ? children(xml(entries["xl/sharedStrings.xml"]), "si").map(rich) : [],
    dates = styles(entries),
    mode1904 = ["1", "true"].includes(child(wb, "workbookPr")?.attrs.date1904),
    warnings = new Set(),
    grid = []
  for (const row of children(child(doc, "sheetData"), "row")) {
    const rn = row.attrs.r ? Number(row.attrs.r) : grid.length + 1
    if (!Number.isInteger(rn) || rn < 1 || rn > 501 || grid[rn - 1]) a.fail(422, "Invalid or excessive row index")
    const values = []
    for (const cell of children(row, "c")) {
      const j = cell.attrs.r ? colIndex(cell.attrs.r) : values.length
      if (j >= 100 || Object.prototype.hasOwnProperty.call(values, j)) a.fail(422, "Duplicate or excessive cell")
      const type = cell.attrs.t || "n",
        v = child(cell, "v"),
        formula = child(cell, "f")
      if (formula) {
        warnings.add("Formula cells use cached values only; formulas were not evaluated.")
        if (!v) {
          warnings.add("Some formulas had no cached value.")
          values[j] = ""
          continue
        }
      }
      let value = ""
      if (type === "inlineStr") value = rich(child(cell, "is"))
      else if (type === "s") {
        const index = Number(v?.text)
        if (!v || !Number.isInteger(index) || index < 0 || index >= shared.length) a.fail(422, "Invalid shared string")
        value = shared[index]
      } else if (type === "b") {
        if (!v || !["0", "1"].includes(v.text)) a.fail(422, "Invalid boolean")
        value = v.text === "1"
      } else if (type === "e") {
        warnings.add("Spreadsheet error cells are imported as text.")
        value = v?.text || ""
      } else if (type === "str" || type === "d") value = v?.text || ""
      else if (type === "n" && v && v.text !== "") {
        const n = Number(v.text)
        if (!Number.isFinite(n)) a.fail(422, "Invalid numeric cell")
        value = dates[Number(cell.attrs.s || 0)] ? excelDate(n, mode1904) : n
      } else if (type !== "n") a.fail(422, "Unsupported cell type")
      values[j] = value
    }
    grid[rn - 1] = values
  }
  if (!grid.length || !grid[0]) a.fail(422, "Header row required")
  const headers = Array.from(grid[0], (v) => String(v ?? "").trim())
  if (!headers.length || headers.some((x) => !x) || new Set(headers).size !== headers.length)
    a.fail(422, "Invalid or duplicate headers")
  const records = []
  for (let i = 1; i < grid.length; i++) {
    if (!grid[i] || !grid[i].some((v) => v !== undefined && v !== "")) continue
    if (grid[i].length > headers.length) a.fail(422, "Data outside header columns")
    records.push(Object.fromEntries(headers.map((k, j) => [k, grid[i][j] ?? ""])))
  }
  return { sheets: choices, sheet: selected.attrs.name, headers, rows: records, warnings: [...warnings] }
}
function esc(x) {
  return String(x)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}
function letter(i) {
  let n = i + 1,
    out = ""
  while (n) {
    n--
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26)
  }
  return out
}
function exportWorkbook(columns, records) {
  if (columns.length > 100 || records.length > 10000) a.fail(413, "Workbook export exceeds limit")
  const cells = (values, r) =>
    '<row r="' +
    r +
    '">' +
    values
      .map((v, i) => {
        const ref = letter(i) + r
        if (typeof v === "number" && Number.isFinite(v)) return '<c r="' + ref + '"><v>' + v + "</v></c>"
        if (typeof v === "boolean") return '<c r="' + ref + '" t="b"><v>' + (v ? 1 : 0) + "</v></c>"
        const text = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v)
        return '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + esc(text) + "</t></is></c>"
      })
      .join("") +
    "</row>"
  const sheet =
    '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    cells(
      columns.map((c) => c.key),
      1,
    ) +
    records
      .map((r, i) =>
        cells(
          columns.map((c) => r[c.key]),
          i + 2,
        ),
      )
      .join("") +
    "</sheetData></worksheet>"
  const entries = {
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml":
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": sheet,
  }
  return z.encode(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, z.utf8(v)])))
}
module.exports = { xml, workbook, exportWorkbook, excelDate, colIndex }
