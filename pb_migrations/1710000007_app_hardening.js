/// <reference path="../pb_data/types.d.ts" />
// Room for sealed secrets, retained failed webhook deliveries, and an index for history batches.
migrate(
  (app) => {
    const envName = app.encryptionEnv(),
      key = envName ? String($os.getenv(envName)) : ""
    const widen = (collection, field, max) => {
      const c = app.findCollectionByNameOrId(collection)
      c.fields.getByName(field).max = max
      app.save(c)
      if (key.length !== 32) return
      for (const r of app.findRecordsByFilter(collection, field + " != ''", "", 0, 0)) {
        const value = r.getString(field)
        if (!value.startsWith("enc1:")) {
          r.set(field, "enc1:" + $security.encrypt(value, key))
          app.save(r)
        }
      }
    }
    widen("sr_keys", "s3_secret", 400)
    widen("sr_outbound", "token", 1200)
    const items = app.findCollectionByNameOrId("sr_outbound_items")
    items.fields.add(new BoolField({ name: "failed" }))
    app.save(items)
    const events = app.findCollectionByNameOrId("sr_events")
    events.addIndex("sr_event_batch", false, "batch", "batch != ''")
    app.save(events)
  },
  (app) => {
    throw new Error("Hardening migration is forward-only")
  },
)
