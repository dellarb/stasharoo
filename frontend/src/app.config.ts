import { Navigate } from 'react-router'
import { createElement } from 'react'
import { TablesPage, BucketsPage, ResourcePage, KeysPage, TrashPage, DocsPage } from './app/pages/Stasharoo'
import { InboundPage } from './app/pages/StasharooInbound'
import { OutboundPage } from './app/pages/StasharooOutbound'
import { AdminPage } from './app/pages/StasharooExtras'
import { ActivityPage } from './app/pages/History'
import { signInText } from './app/pages/SignInNote'
import type { AppDefinition } from './core/lib/types'
const Home = () => createElement(Navigate, { to: '/tables', replace: true })
export const app: AppDefinition = {
  tagline: 'Stash it. Sorted.',
  logo: '/brand/mark-256.png',
  signIn: signInText,
  home: Home,
  nav: [
    { to: '/tables', label: 'Tables', icon: 'table' },
    { to: '/buckets', label: 'Files', icon: 'grid' },
    { to: '/inbound', label: 'Inbound', icon: 'download' },
    { to: '/outbound', label: 'Outbound', icon: 'mail' },
    { to: '/keys', label: 'API keys', icon: 'key' },
    { to: '/activity', label: 'Activity', icon: 'clock' },
    { to: '/storage-settings', label: 'Storage & retention', icon: 'settings', minRole: 'admin' },
    { to: '/recycle-bin', label: 'Recycle bin', icon: 'trash' },
    { to: '/api-docs', label: 'API docs', icon: 'download' },
  ],
  routes: [
    { path: 'tables', component: TablesPage },
    { path: 'buckets', component: BucketsPage },
    { path: 'resources/:kind/:ref', component: ResourcePage },
    { path: 'keys', component: KeysPage },
    { path: 'inbound', component: InboundPage },
    { path: 'outbound', component: OutboundPage },
    { path: 'activity', component: ActivityPage },
    { path: 'storage-settings', component: AdminPage, minRole: 'admin' },
    { path: 'recycle-bin', component: TrashPage },
    { path: 'api-docs', component: DocsPage },
  ],
}
