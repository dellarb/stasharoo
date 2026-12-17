import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// Node APIs without @types/node (which would leak Node globals into app code).
interface Fs {
  readdirSync(path: string, opts: { withFileTypes: true }): Array<{ name: string; isDirectory(): boolean }>
  existsSync(path: string): boolean
  readFileSync(path: string, encoding: 'utf8'): string
}
const proc = (globalThis as { process?: { env: Record<string, string | undefined>; getBuiltinModule(id: string): unknown } }).process
const env = proc?.env ?? {}
const fs = proc?.getBuiltinModule('node:fs') as Fs

// The dev PocketBase (../dev-app, see dev-app.example/). Override with PB_DEV_URL.
const pb = env.PB_DEV_URL ?? 'http://127.0.0.1:8095'

/**
 * HTML entry points: index.html, plus <dir>/index.html for any top-level
 * folder that has one (e.g. admin/index.html when app_config.basePath is
 * "/admin" and the root serves another app). Apps add a page by adding the
 * file; this config does not change.
 */
const root = new URL('.', import.meta.url).pathname
const SKIP = new Set(['node_modules', 'dist', 'public', 'src'])
const pages = fs
  .readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !SKIP.has(d.name) && !d.name.startsWith('.') && fs.existsSync(`${root}${d.name}/index.html`))
  .map((d) => d.name)
const input = Object.fromEntries([['main', `${root}index.html`], ...pages.map((p) => [p, `${root}${p}/index.html`])])

/** Dev only: deep links under /<page>/ get that page, as core_routes.pb.js does in production. */
function pageFallback(): Plugin {
  return {
    name: 'page-fallback',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req: { url?: string }, _res: unknown, next: () => void) => {
        const url = req.url ?? ''
        const path = url.split('?')[0]
        const page = pages.find((p) => path.startsWith(`/${p}/`))
        if (page && !/\.[a-z0-9]+$/i.test(path)) req.url = `/${page}/index.html${url.slice(path.length)}`
        next()
      })
    },
  }
}

/**
 * A unique ID for this build, and a `/version.json` that reports it.
 *
 * Deliberately a timestamp, not a content hash: re-deploying identical code is
 * still a new deploy, and a content hash would be unchanged, so an open tab
 * would never notice it had been superseded. The same value is baked into the
 * bundle (`__BUILD_ID__`) and written to the build output, which PocketBase
 * serves from pb_public. The client compares the two on navigation
 * (src/lib/useVersionCheck.ts).
 */
const BUILD_ID = Date.now().toString(36)
const APP_VERSION = String(JSON.parse(fs.readFileSync(`${root}package.json`, 'utf8')).version || 'Unknown')
const pinFile = `${root}../pocketbase.version`
const PB_TARGET_VERSION = env.PB_BUILD_TARGET || (fs.existsSync(pinFile)
  ? fs.readFileSync(pinFile, 'utf8').match(/^PB_VERSION=(\S+)/m)?.[1] : undefined) || 'Unknown'

function buildVersionFile(): Plugin {
  return {
    name: 'build-version',
    apply: 'build',
    // emitFile puts it in the build output with no Node imports needed here.
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify({ build: BUILD_ID, appVersion: APP_VERSION, pocketbaseTarget: PB_TARGET_VERSION })}\n` })
    },
  }
}

export default defineConfig({
  plugins: [react(), buildVersionFile(), pageFallback()],
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __PB_TARGET_VERSION__: JSON.stringify(PB_TARGET_VERSION),
  },
  server: {
    host: '0.0.0.0', // reachable on the LAN
    port: 5173,
    strictPort: true,
    // Same-origin API in dev, exactly like production where PocketBase serves the build.
    proxy: {
      '/api': { target: pb, changeOrigin: true },
      '/_': { target: pb, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist', // baked into the image as /pb_public
    emptyOutDir: true,
    rollupOptions: { input },
  },
})
