/// <reference path="../pb_data/types.d.ts" />
// S3 API: a recoverable per-key secret (SigV4 needs it), object ETag/metadata on bucket rows,
// and superuser-only staging collections for multipart uploads.
migrate(
  (app) => {
    const keys = app.findCollectionByNameOrId("sr_keys")
    keys.fields.add(new TextField({ name: "s3_secret", max: 64 }))
    app.save(keys)
    const dates = [
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ]
    const create = (name, fields, indexes) =>
      app.save(
        new Collection({
          type: "base",
          name,
          fields: fields.concat(dates),
          indexes,
          listRule: null,
          viewRule: null,
          createRule: null,
          updateRule: null,
          deleteRule: null,
        }),
      )
    create(
      "sr_s3_uploads",
      [
        { name: "resource", type: "text", required: true, max: 32 },
        { name: "path", type: "text", required: true, max: 1024 },
        { name: "actor", type: "text", max: 64 },
        { name: "meta", type: "json", maxSize: 16384 },
      ],
      ["CREATE INDEX sr_s3_upload_age ON sr_s3_uploads (created)"],
    )
    create(
      "sr_s3_parts",
      [
        { name: "upload", type: "text", required: true, max: 32 },
        { name: "number", type: "number", onlyInt: true },
        { name: "size", type: "number", onlyInt: true },
        { name: "etag", type: "text", max: 80 },
        { name: "blob", type: "file", protected: true, maxSelect: 1, maxSize: 134217728 },
      ],
      ["CREATE UNIQUE INDEX sr_s3_part ON sr_s3_parts (upload,number)"],
    )
    for (const row of app.findRecordsByFilter("sr_resources", "kind = 'buckets'", "", 0, 0)) {
      const c = app.findCollectionByNameOrId(row.getString("backing"))
      c.fields.add(new TextField({ name: "etag", max: 80 }), new JSONField({ name: "s3_meta", maxSize: 16384 }))
      c.fields.getByName("blob").maxSize = 134217728
      app.save(c)
    }
  },
  (app) => {
    throw new Error("S3 migration is forward-only")
  },
)
