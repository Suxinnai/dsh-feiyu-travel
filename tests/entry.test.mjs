import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../lib/index.js'

test('the plugin adds the travel routes using the configured DSH data directory', async t => {
  const home = await mkdtemp(join(tmpdir(), 'feiyu-travel-entry-'))
  const original = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(async () => {
    if (original === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
    await rm(home, { recursive: true, force: true })
  })

  const room = join(home, 'worlds', 'dafeiyu', 'room', '旅行')
  await mkdir(room, { recursive: true })
  await writeFile(join(room, '状态.json'), JSON.stringify({ traveling: true, destination: '示例目的地', startedAt: '2025-01-10' }))
  const routes = new Map()
  const connection = { fetch: { register(route) { routes.set(route.path, route) } } }
  apply({
    inject(dependencies, install) {
      assert.deepEqual(dependencies, ['connection'])
      install({ connection })
    },
  })
  assert.equal(routes.size, 3)
  const response = await routes.get('/api/feiyu-travel/status').fetch()
  const snapshot = await response.json()
  assert.equal(response.status, 200)
  assert.equal(snapshot.phase, 'traveling')
  assert.equal(snapshot.trip.destination, '示例目的地')
})
