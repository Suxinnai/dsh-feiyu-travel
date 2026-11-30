import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { registerTravelRoutes } from '../lib/travel-routes.js'

test('travel views register owner-only connection routes with private responses and a fixed image', async t => {
  const home = await mkdtemp(join(tmpdir(), 'feiyu-travel-route-'))
  t.after(() => rm(home, { force: true, recursive: true }))
  const routes = new Map()
  const connection = { fetch: { register: route => routes.set(route.path, route) } }
  registerTravelRoutes({ connection, get: () => ({ catalog: async () => [
    { record: { title: '大肥鱼 · 云旅行' }, executionActive: true },
  ] }) }, home)
  const paths = ['status', 'character', 'photo'].map(item => '/api/feiyu-travel/' + item)
  assert.deepEqual([...routes.keys()], paths)
  assert.ok([...routes.values()].every(route => JSON.stringify(route.methods) === '["GET"]'))
  const get = (index, query = '') => routes.get(paths[index]).fetch(new Request('http://example.test' + paths[index] + query))
  const status = await get(0)
  assert.equal(status.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual((({ phase, working }) => ({ phase, working }))(await status.json()), { phase: 'not-started', working: true })
  assert.equal((await get(1)).status, 404)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
  await mkdir(join(home, 'assets'))
  await writeFile(join(home, 'assets', 'feiyu-travel-panel-character.png'), png)
  const image = await get(1)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)
  assert.equal((await get(2, '?tripId=..%2Fsecret.png')).status, 404)
  assert.equal((await get(2, '?tripId=2026-11-28&tripId=2026-11-28')).status, 404)
  const tripId = '2024-11-28'
  const room = join(home, 'worlds', 'dafeiyu', 'room', '旅行'), queue = join(room, '推送队列')
  await mkdir(queue, { recursive: true })
  await writeFile(join(room, '状态.json'), JSON.stringify({ startedAt: tripId, destination: '烟墩角', traveling: false }))
  const photos = [1, 2, 3].map(i => `${tripId}-${i}.png`)
  await writeFile(join(queue, `${tripId}.json`), JSON.stringify({ tripId, destination: '烟墩角',
    summary: '看见了天鹅。', completedAt: '2024-11-30T18:30:00+08:00', photos }))
  await Promise.all(photos.map((name, i) => writeFile(join(queue, name), Buffer.concat([png, Buffer.of(i)]))))
  const albumImage = await get(2, `?tripId=${tripId}&index=2`)
  assert.equal(albumImage.status, 200)
  assert.deepEqual(Buffer.from(await albumImage.arrayBuffer()), Buffer.concat([png, Buffer.of(1)]))
  for (const index of ['4', '02', '0', '-1', '1.0', '1&index=2']) {
    assert.equal((await get(2, `?tripId=${tripId}&index=${index}`)).status, 404)
  }
})
