/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const text = (name, required = false, max = 200) => ({ name, type: "text", required, max })
    const json = (name) => ({ name, type: "json", maxSize: 2097152 })
    const bool = (name) => ({ name, type: "bool" })
    const num = (name) => ({ name, type: "number", onlyInt: true })
    const dates = [
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ]
    function create(name, fields, indexes = []) {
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
    }
    create(
      "sr_resources",
      [
        text("kind", true, 12),
        text("slug", true, 80),
        text("label", true),
        text("description", false, 4000),
        text("owner", true, 32),
        text("backing", true, 32),
        json("columns"),
        num("schema_revision"),
        text("trashed_at", false, 64),
        bool("public_read"),
        bool("public_list"),
      ],
      [
        "CREATE UNIQUE INDEX sr_kind_slug ON sr_resources (kind,slug)",
        "CREATE UNIQUE INDEX sr_backing ON sr_resources (backing)",
      ],
    )
    create(
      "sr_grants",
      [
        text("resource", true, 32),
        text("principal_kind", true, 12),
        text("principal_id", true, 32),
        json("permissions"),
      ],
      [
        "CREATE UNIQUE INDEX sr_grant ON sr_grants (resource,principal_kind,principal_id)",
        "CREATE INDEX sr_grant_principal ON sr_grants (principal_kind,principal_id)",
      ],
    )
    create("sr_keys", [
      text("label", true),
      text("manager", true, 32),
      text("digest", true, 128),
      bool("enabled"),
      bool("administrator"),
      text("expires", false, 64),
      text("last_used", false, 64),
      json("global_grants"),
      json("provision"),
    ])
    create(
      "sr_events",
      [
        text("resource", true, 32),
        text("actor", true, 64),
        text("operation", true, 40),
        text("record_id", false, 32),
        text("batch", false, 64),
        num("cursor"),
        json("delta"),
      ],
      [
        "CREATE UNIQUE INDEX sr_event_cursor ON sr_events (cursor)",
        "CREATE INDEX sr_event_resource ON sr_events (resource,cursor)",
        "CREATE INDEX sr_event_record ON sr_events (resource,record_id,cursor)",
      ],
    )
    create(
      "sr_counters",
      [text("counter_key", true, 160), num("value")],
      ["CREATE UNIQUE INDEX sr_counter_key ON sr_counters (counter_key)"],
    )
    create(
      "sr_shares",
      [text("resource", true, 32), text("target", true, 40), text("digest", true, 128), text("expires", false, 64)],
      [
        "CREATE UNIQUE INDEX sr_share_target ON sr_shares (resource,target)",
        "CREATE UNIQUE INDEX sr_share_digest ON sr_shares (digest)",
      ],
    )
  },
  (app) => {
    // Never silently drop a populated installation.
    if (app.findRecordsByFilter("sr_resources", "id != ''", "", 1, 0).length)
      throw new Error("Purge or export Stasharoo resources before reverting the initial migration")
    for (const n of ["sr_shares", "sr_counters", "sr_events", "sr_keys", "sr_grants", "sr_resources"])
      app.delete(app.findCollectionByNameOrId(n))
  },
)
