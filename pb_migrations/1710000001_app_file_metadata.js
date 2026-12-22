migrate(
  (app) => {
    const r = app.findCollectionByNameOrId("sr_resources")
    r.fields.add(
      new JSONField({ name: "file_config", maxSize: 16384 }),
      new NumberField({ name: "public_cache_seconds", onlyInt: true, min: 0, max: 86400 }),
    )
    app.save(r)
    for (const row of app.findRecordsByFilter("sr_resources", "kind = 'buckets'", "", 0, 0)) {
      const c = app.findCollectionByNameOrId(row.getString("backing"))
      c.fields.add(new TextField({ name: "mime_type", max: 100 }), new TextField({ name: "sha256", max: 64 }))
      app.save(c)
    }
  },
  (app) => {
    throw new Error("File metadata migration is forward-only")
  },
)
