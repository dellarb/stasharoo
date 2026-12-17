/// <reference path="../pb_data/types.d.ts" />
// CORE MIGRATION (pocketbase-base). Do not edit in an app.
//
// Core migrations live in 1700000000–1709999999 and are idempotent: every
// step checks what already exists, so this can run over an existing app (e.g.
// one that already has some of these fields) without loss.
//
//   users:      role, full_name, phone, suspended, suspended_reason, deleted_at
//               + API rules (security fields can never be written over REST)
//   audit_log:  append-only, written only by server hooks
//   core_meta:  key/value state for the core (e.g. the bootstrap marker)
//
// The `role` select values are created from app_config.js here and re-synced
// to it on every boot (core_boot.pb.js), so the ladder stays authoritative.

migrate((app) => {
  const roles = require(`${__hooks}/core_roles.js`)
  const users = app.findCollectionByNameOrId("users")

  const has = (name) => !!users.fields.getByName(name)
  if (!has("role")) {
    users.fields.add(new SelectField({ name: "role", required: true, maxSelect: 1, values: roles.values() }))
  }
  if (!has("full_name")) users.fields.add(new TextField({ name: "full_name", max: 200 }))
  if (!has("phone")) users.fields.add(new TextField({ name: "phone", max: 40 }))
  if (!has("suspended")) users.fields.add(new BoolField({ name: "suspended" }))
  if (!has("suspended_reason")) users.fields.add(new TextField({ name: "suspended_reason", max: 500 }))
  if (!has("deleted_at")) users.fields.add(new DateField({ name: "deleted_at" }))
  app.save(users) // fields must exist before rules can reference them

  const LIVE = roles.RULE_LIVE
  const ADMIN = roles.ruleAtLeast("admin")
  // Security fields: only server hooks (which bypass API rules) may write them.
  const LOCKED = ["role", "suspended", "suspended_reason", "deleted_at"]
    .map((f) => `@request.body.${f}:isset = false`).join(" && ")

  // Invite-only: accounts are created and deleted by the admin hooks only.
  users.createRule = null
  users.deleteRule = null
  // No REST "manage" (changing another user's email/password): hooks only.
  users.manageRule = null
  users.listRule = `(${LIVE} && id = @request.auth.id) || ${ADMIN}`
  users.viewRule = users.listRule
  // Profile fields (full_name, phone, …) by the owner or an admin; never the
  // security fields. Email and password changes follow PocketBase's own rules
  // (owner + old password / email-change flow).
  users.updateRule = `${LIVE} && ${LOCKED} && (id = @request.auth.id || ${ADMIN})`
  // Blocks new sign-ins (password, OTP) for suspended or deleted accounts.
  // Existing tokens are cut off by rotating tokenKey (core_auth.pb.js).
  users.authRule = 'suspended = false && deleted_at = ""'

  users.passwordAuth.identityFields = ["email"]
  users.oauth2.enabled = false
  app.save(users)

  if (!exists(app, "audit_log")) {
    app.save(new Collection({
      type: "base",
      name: "audit_log",
      fields: [
        // Plain text ids, not relations: purging an account must not cascade
        // away the record of what happened to it or what it did.
        { name: "actor_id", type: "text", max: 64 },
        { name: "actor_email", type: "text", max: 200 },
        { name: "target_id", type: "text", required: true, max: 64 },
        { name: "target_email", type: "text", max: 200 },
        // Text, not select: apps log their own actions without a core change.
        { name: "action", type: "text", required: true, max: 64 },
        { name: "detail", type: "text", max: 2000 },
        { name: "created", type: "autodate", onCreate: true },
      ],
      indexes: [
        "CREATE INDEX idx_audit_log_target ON audit_log (target_id)",
        "CREATE INDEX idx_audit_log_created ON audit_log (created)",
      ],
      listRule: ADMIN,
      viewRule: ADMIN,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    }))
  }

  if (!exists(app, "core_meta")) {
    app.save(new Collection({
      type: "base",
      name: "core_meta",
      fields: [
        { name: "key", type: "text", required: true, max: 100 },
        { name: "value", type: "json", maxSize: 100000 },
        { name: "created", type: "autodate", onCreate: true },
        { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_core_meta_key ON core_meta (key)"],
      // Superuser / server only.
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    }))
  }

  function exists(app, name) {
    try {
      app.findCollectionByNameOrId(name)
      return true
    } catch {
      return false
    }
  }
}, (app) => {
  for (const name of ["core_meta", "audit_log"]) {
    try {
      app.delete(app.findCollectionByNameOrId(name))
    } catch {
      // already gone
    }
  }
  const users = app.findCollectionByNameOrId("users")
  for (const f of ["role", "full_name", "phone", "suspended", "suspended_reason", "deleted_at"]) {
    users.fields.removeByName(f)
  }
  users.authRule = ""
  users.manageRule = null
  users.createRule = ""
  users.deleteRule = "id = @request.auth.id"
  users.listRule = "id = @request.auth.id"
  users.viewRule = "id = @request.auth.id"
  users.updateRule = "id = @request.auth.id"
  app.save(users)
})
