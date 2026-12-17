/// <reference path="../pb_data/types.d.ts" />
// CORE MIGRATION: locked storage, separate from self-service users records.
migrate((app) => {
  let existing
  try { existing = app.findCollectionByNameOrId("core_feature_grants") } catch { /* absent */ }
  if (existing) throw new Error("core_feature_grants is reserved by PocketBase Base; resolve the collection name collision before migrating")
  const users = app.findCollectionByNameOrId("users")
  app.save(new Collection({
    type: "base", name: "core_feature_grants",
    fields: [
      { name: "permission_key", type: "text", required: true, max: 80 },
      { name: "user_id", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: true },
      { name: "role", type: "text", max: 32 },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_core_feature_grant ON core_feature_grants (permission_key, user_id, role)",
      "CREATE INDEX idx_core_feature_grant_user ON core_feature_grants (user_id)",
    ],
    listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null,
  }))
}, (app) => {
  app.delete(app.findCollectionByNameOrId("core_feature_grants"))
})
