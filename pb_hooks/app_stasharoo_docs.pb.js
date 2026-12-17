routerAdd("GET","/openapi.json",e=>e.json(200,require(__hooks+"/app_sr_contract.js").contract()))
routerAdd("GET","/api/v1/openapi.json",e=>e.json(200,require(__hooks+"/app_sr_contract.js").contract()))
routerAdd("GET","/SKILL.md",e=>e.string(200,require(__hooks+"/app_sr_contract.js").skill()))
