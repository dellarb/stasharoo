// CORE FILE (pocketbase-base). Do not edit in an app: brand in src/app/app.css,
// structure in src/app.config.ts.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './core/core.css'
import './app/app.css'
import App from './core/App'

// The router lives in App: its base path (app_config.basePath) comes from the
// server config. PocketBase serves the built app with an SPA fallback (and
// core_routes.pb.js under a base path), so deep links reach the router.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
