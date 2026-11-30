import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

async function mountPanel(snapshot, useState) {
  let module, renderPanel
  const fixture = { snapshot, readAt: Date.parse('2026-11-29T08:39:20Z'), busy: false, error: null }
  const react = { createElement: (type, props, ...children) => ({ type, props, children }),
    useEffect() {}, useRef: () => ({ current: null }),
    useState: initial => initial && Object.hasOwn(initial, 'snapshot') ? [fixture] : useState?.(initial) ?? [initial] }
  const code = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  runInNewContext(code, {
    window: { __ModuleLoader__: { load: value => { module = value } } },
    Intl: { NumberFormat: Intl.NumberFormat, DateTimeFormat() { throw Error('time zone was overridden') } },
  })
  assert.equal(module.id, 'dsh-feiyu-travel')
  module.factory(() => react).apply({ get: () => ({
    inject: (slot, register) => { assert.equal(slot, 'settings.section'); register() },
    register: (section, render) => { assert.equal(section.label(), '云旅行'); renderPanel = render },
  }) })
  return renderPanel()
}

test('the travel settings section shows Beijing time even when Intl formatting is overridden', async () => {
  const panel = JSON.stringify(await mountPanel({ phase: 'traveling', trip: null, working: false, timeline: [],
    schedule: { status: 'active', nextAt: '2026-11-29T10:30:00Z', lastAt: '2026-11-28T16:00:00Z' } }))
  assert.match(panel, /11\/29 18:30/)
  assert.match(panel, /11\/29 00:00/)
  assert.match(panel, /已同步 16:39:20/)
})

function findNode(node, matches) {
  if (!node || typeof node !== 'object') return undefined
  if (matches(node)) return node
  for (const item of Array.isArray(node) ? node : node.children) {
    const found = findNode(item, matches)
    if (found) return found
  }
}

test('the return album lazily presents only the selected photo and navigates within its bounds', async () => {
  const tripId = '2026-11-28'
  let current = 1
  const panel = await mountPanel({ phase: 'returned', trip: { id: tripId }, working: false, timeline: [],
    push: { phase: 'sent', photoReady: true, photoCount: 3 } }, initial =>
    initial === 1 ? [current, next => { current = next }] : [initial])
  const journal = findNode(panel, node => node.type?.name === 'Journal')
  const album = findNode(journal.type(journal.props), node => node.type?.name === 'Album')
  const render = () => album.type(album.props)
  const button = (view, label) => findNode(view, node => node.type === 'button' && node.children[0] === label)
  const photo = () => {
    const node = findNode(render(), item => item.type?.name === 'Photo')
    return findNode(node.type(node.props), item => item.type === 'img')
  }
  assert.equal(button(render(), '上一张').props.disabled, true)
  assert.equal(photo().props.src, `/api/feiyu-travel/photo?tripId=${tripId}&index=1`)
  assert.equal(photo().props.loading, 'lazy')
  button(render(), '下一张').props.onClick()
  assert.equal(photo().props.src, `/api/feiyu-travel/photo?tripId=${tripId}&index=2`)
  button(render(), '下一张').props.onClick()
  assert.equal(button(render(), '下一张').props.disabled, true)
})
