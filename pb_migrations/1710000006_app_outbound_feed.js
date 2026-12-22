/// <reference path="../pb_data/types.d.ts" />
// Poll feeds: a per-feed checkpoint secret and prune floor, and one revocable feed-only key per receiver.
migrate(
  (app) => {
    const o = app.findCollectionByNameOrId("sr_outbound")
    o.fields.add(new TextField({ name: "salt", max: 64 }), new NumberField({ name: "pruned_to", onlyInt: true }))
    app.save(o)
    const dates = [
      { name: "created", type: "autodate", onCreate: true },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ]
    app.save(
      new Collection({
        type: "base",
        name: "sr_outbound_keys",
        fields: [
          { name: "feed", type: "text", required: true, max: 32 },
          { name: "label", type: "text", required: true, max: 200 },
          { name: "digest", type: "text", required: true, max: 128 },
          { name: "revoked", type: "bool" },
          { name: "last_used", type: "text", max: 64 },
        ].concat(dates),
        indexes: ["CREATE INDEX sr_outbound_keys_feed ON sr_outbound_keys (feed)"],
        listRule: null,
        viewRule: null,
        createRule: null,
        updateRule: null,
        deleteRule: null,
      }),
    )
  },
  (app) => {
    throw new Error("Outbound feed migration is forward-only")
  },
)
