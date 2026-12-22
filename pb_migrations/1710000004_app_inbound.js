/// <reference path="../pb_data/types.d.ts" />
// Inbound webhook sources: setup records only. Captured rows live in ordinary table collections.
migrate(
  (app) => {
    const dates = [
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ]
    app.save(
      new Collection({
        type: "base",
        name: "sr_inbound",
        fields: [
          { name: "resource", type: "text", required: true, max: 32 },
          { name: "label", type: "text", required: true, max: 200 },
          { name: "mode", type: "text", required: true, max: 8 },
          { name: "digest", type: "text", required: true, max: 128 },
          { name: "paused", type: "bool" },
          { name: "log_failures", type: "bool" },
          { name: "mapping", type: "json", maxSize: 65536 },
          { name: "last_received", type: "text", max: 64 },
        ].concat(dates),
        indexes: ["CREATE UNIQUE INDEX sr_inbound_label ON sr_inbound (resource,label)"],
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    )
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("sr_inbound"))
  },
)
