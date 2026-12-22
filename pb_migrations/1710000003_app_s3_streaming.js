/// <reference path="../pb_data/types.d.ts" />
// Streaming S3: raise stored blob ceilings to the 1 GiB configurable object cap and keep verified
// part checksums for multipart completion checks.
migrate(
  (app) => {
    const MAX = 1073741824
    const parts = app.findCollectionByNameOrId("sr_s3_parts")
    if (!parts.fields.getByName("checksum_algorithm"))
      parts.fields.add(new TextField({ name: "checksum_algorithm", max: 32 }))
    if (!parts.fields.getByName("checksum")) parts.fields.add(new TextField({ name: "checksum", max: 128 }))
    parts.fields.getByName("blob").maxSize = MAX
    app.save(parts)
    for (const row of app.findRecordsByFilter("sr_resources", "kind = 'buckets'", "", 0, 0)) {
      const c = app.findCollectionByNameOrId(row.getString("backing"))
      const blob = c.fields.getByName("blob")
      blob.maxSize = MAX
      app.save(c)
    }
  },
  (app) => {
    throw new Error("S3 streaming migration is forward-only")
  },
)
