// CORE TEST FIXTURE: the ladder the core tests run against, so they do not
// depend on (and an app's ladder cannot break) them. Deliberately no
// sessionHours/idleMinutes/superuserMfa: the core tests rely on the built-in
// fallbacks (8h, idle off, superuser MFA off), which is also what an
// app_config written before those keys existed resolves to.
module.exports = {
  appName: "Core Test",
  roles: [
    { value: "member", label: "Member" },
    { value: "staff", label: "Staff" },
    { value: "admin", label: "Admin" },
  ],
  defaultRole: "member",
}
