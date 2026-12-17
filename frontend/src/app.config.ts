import { Navigate } from 'react-router'
import { createElement } from 'react'
import { TablesPage, BucketsPage, ResourcePage, KeysPage, TrashPage, DocsPage } from './app/pages/Stasharoo'
import type { AppDefinition } from './core/lib/types'
const Home=()=>createElement(Navigate,{to:'/tables',replace:true})
export const app:AppDefinition={
  tagline:'Tables and files, for people and agents',
  logo:'/brand/logo.svg',
  home:Home,
  nav:[
    {to:'/tables',label:'Tables',icon:'table'},
    {to:'/buckets',label:'Buckets',icon:'grid'},
    {to:'/keys',label:'API keys',icon:'key'},
    {to:'/recycle-bin',label:'Recycle bin',icon:'trash'},
    {to:'/api-docs',label:'API docs',icon:'download'},
  ],
  routes:[
    {path:'tables',component:TablesPage},{path:'buckets',component:BucketsPage},
    {path:'resources/:kind/:ref',component:ResourcePage},{path:'keys',component:KeysPage},
    {path:'recycle-bin',component:TrashPage},{path:'api-docs',component:DocsPage},
  ],
}
