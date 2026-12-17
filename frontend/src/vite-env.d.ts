/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** PocketBase origin. Empty = same origin (dev proxy, and production). */
  readonly VITE_PB_URL?: string
  /** IANA time zone for displayed dates. Default Australia/Perth. */
  readonly VITE_TIMEZONE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** Injected by vite.config.ts; identifies this build for the version check. */
declare const __BUILD_ID__: string

/** Non-secret build metadata. PocketBase target is the build pin, not a runtime probe. */
declare const __APP_VERSION__: string
declare const __PB_TARGET_VERSION__: string
