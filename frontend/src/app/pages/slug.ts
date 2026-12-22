import { useState } from 'react'
// Mirrors pb_hooks/app_sr_slug.js. Keep both in sync.
const slugReserved = ['by-id', 'new', 'bulk', 'schema']
const keyReserved = [
  'id',
  'created',
  'updated',
  '_revision',
  'created_by',
  'updated_by',
  'revision',
  'constructor',
  'prototype',
  '__proto__',
]
const words = (text: string, sep: string) =>
  text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, sep)
    .replace(new RegExp('^' + sep + '+|' + sep + '+$', 'g'), '')
const fit = (s: string, sep: string, max: number) => s.slice(0, max).replace(new RegExp(sep + '+$'), '')
function pick(base: string, sep: string, max: number, taken: (s: string) => boolean) {
  if (!taken(base)) return base
  for (let n = 2; n < 1000; n++) {
    const tail = sep + n,
      c = fit(base, sep, max - tail.length) + tail
    if (!taken(c)) return c
  }
  return base
}
export function slugify(name: string, fallback = 'item', taken: (s: string) => boolean = () => false) {
  let s = fit(words(name, '-'), '-', 64)
  if (s && !/^[a-z]/.test(s)) s = fit(fallback[0] + '-' + s, '-', 64)
  if (s.length < 2 || slugReserved.includes(s)) s = s ? fallback : ''
  if (/^[a-z0-9]{15}$/.test(s)) s += '-1'
  return s && pick(s, '-', 64, taken)
}
export function keyify(label: string, taken: (s: string) => boolean = () => false) {
  let s = fit(words(label, '_'), '_', 48)
  if (!s) return ''
  if (!/^[a-z]/.test(s)) s = fit('f_' + s, '_', 48)
  if (keyReserved.includes(s)) s = fit('field_' + s, '_', 48)
  return pick(s, '_', 48, taken)
}
/** Derived identifier that follows its source until the user edits it; clearing it returns to auto. */
export function useAutoId(source: string, derive: (s: string) => string) {
  const [custom, setCustom] = useState<string | null>(null)
  const auto = derive(source)
  return {
    value: custom ?? auto,
    custom: custom !== null,
    set: (v: string) => setCustom(v === '' ? null : v),
    reset: () => setCustom(null),
  }
}
