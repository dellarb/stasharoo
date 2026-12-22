/// <reference path="../pb_data/types.d.ts" />
// Outbound destinations (webhook / poll feed) and their retained event items. Superuser-only.
migrate(
  (app) => {
    const dates = [
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ]
    app.save(
      new Collection({
        type: "base",
        name: "sr_outbound",
        fields: [
          { name: "kind", type: "text", required: true, max: 8 },
          { name: "resource", type: "text", required: true, max: 32 },
          { name: "label", type: "text", required: true, max: 200 },
          { name: "enabled", type: "bool" },
          { name: "events", type: "json", maxSize: 1024 },
          { name: "fields", type: "json", maxSize: 16384 },
          { name: "url", type: "text", max: 2048 },
          { name: "token", type: "text", max: 600 },
          { name: "failed_total", type: "number", onlyInt: true },
          { name: "dropped", type: "number", onlyInt: true },
          { name: "last_failure", type: "json", maxSize: 4096 },
          { name: "last_success", type: "text", max: 64 },
        ].concat(dates),
        indexes: [
          "CREATE UNIQUE INDEX sr_outbound_label ON sr_outbound (resource,label)",
          "CREATE INDEX sr_outbound_resource ON sr_outbound (resource,enabled)",
        ],
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    )
    app.save(
      new Collection({
        type: "base",
        name: "sr_outbound_items",
        fields: [
          { name: "dest", type: "text", required: true, max: 32 },
          { name: "cursor", type: "number", onlyInt: true, required: true },
          { name: "event_id", type: "text", required: true, max: 40 },
          { name: "payload", type: "json", maxSize: 2097152 },
          { name: "attempts", type: "number", onlyInt: true },
          { name: "next_at", type: "number", onlyInt: true },
          { name: "at", type: "number", onlyInt: true },
        ].concat(dates),
        indexes: ["CREATE UNIQUE INDEX sr_outbound_items_dest ON sr_outbound_items (dest,cursor)"],
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    )
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("sr_outbound_items"))
    app.delete(app.findCollectionByNameOrId("sr_outbound"))
  },
)
