# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Primary: non-technical maintainers, staff who edit table rows and files (for example the people keeping the manager-to-cost-centre mapping current). They need a clear, safe UI with obvious permission and error states.
Secondary: administrators who provision resources, import spreadsheets, and grant access; applications and agents that use scoped API keys (the UI is not their interface, but every UI operation has an API equivalent).

## Product Purpose
Stasharoo is a lightweight, self-hosted, API-first service for storing, maintaining and sharing structured tables and files. Promise: create a table or bucket, maintain its contents, share it with people, and give applications and agents scoped API access. First concrete use: the authoritative manager-to-cost-centre mapping for Gatemate and other applications. Success: maintainers keep data correct without help, and consuming apps read it through read-only keys.

## Positioning
Tables and file buckets with one permission model for people and keys, a full API equivalent for every UI operation, and deployment as a single native Esky app with no extra services, databases or containers.

## Operating Context
Self-hosted on Esky (or standalone Docker), built on PocketBase Base (PBB) with a React/Vite frontend and PocketBase JS hooks. Source spec: `stasharoo_spec.md`; status: `docs/implementation-status.md`. Development stage, not production ready.

## Capabilities and Constraints
- Two resource types only: tables and buckets (virtual folders inside buckets). No workspaces, groups, tags or favourites in V1.
- Left navigation: Tables, Buckets, API Keys, Activity, Recycle Bin, API Docs; admin-only Users and Settings. No landing dashboard.
- Default-deny permissions, private by default, attributable audit history with rollback, soft delete with Recycle Bin.
- No runtime CDN dependencies; frontend assets are vendored into the release.
- Frontend follows PBB conventions. App-owned files live in `frontend/src/app/**`, `frontend/src/app.config.ts`, `frontend/public/brand/**`; core files (`frontend/src/core/**`) belong to upstream PBB.

## Brand Commitments
Name: Stasharoo. Tagline: Stash it. Sorted. Typeface: Inter (self-hosted, `frontend/public/brand/fonts/`). Palette (from the brand pack, `../brand/stasharoo-brand/theme.css`): outback #B24E2A, rust #E27633, sand #FDBA74, dune #FDF3E7, charcoal #3B2417, eucalyptus #5F7F67; accent links use a slightly darkened outback (#A04526) for contrast. Assets in `frontend/public/brand/`: `mark-256.png` (rounded app tile used as the shell/auth logo), `logo.png` (horizontal lockup), `icon-{16..512}.png`, `favicon.ico`, `site.webmanifest`. The UI stays consistent with the PBB interface: brand colours are applied as token overrides in `frontend/src/app/app.css`, not as layout changes.

## Evidence on Hand
Complete spec and acceptance criteria in `stasharoo_spec.md`. No customer testimonials, benchmarks or production usage exist; do not invent any.

## Product Principles
- Safe by default: permissions, errors and irreversible actions are always legible.
- Maintainers first: editing data should need no technical knowledge.
- API parity: nothing is UI-only; docs and key management are first-class.
- Small and focused: do not grow V1 beyond the agreed scope.

## Accessibility & Inclusion
Keyboard-accessible and responsive per the spec; clear permission and error states. No formal WCAG level stated yet.
