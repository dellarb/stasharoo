module.exports = {
  appName: "Stasharoo",
  roles: [{value:"member",label:"Member"},{value:"admin",label:"Admin"}],
  defaultRole:"member",
  permissions:[{key:"tables.create",label:"Create tables"},{key:"buckets.create",label:"Create buckets"},{key:"keys.create",label:"Create API keys"}],
  basePath:"", sessionHours:8,idleMinutes:0,superuserMfa:"off",
}
