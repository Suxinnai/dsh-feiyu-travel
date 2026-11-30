import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readTravelPhoto, readTravelSnapshot } from '../lib/travel-data.js'

const tripId = '2024-11-28'
const now = Date.parse('2024-11-30T14:00:00Z')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
const jpg = Buffer.from('ffd8ffe000104a4649460001', 'hex')
const webp = Buffer.from('524946462200000057454250', 'hex')
const status = (sent, pending, sending, unconfirmed) => ({ tripId, sent, pending, sending, unconfirmed, total: 5 })

function album(photos = [1, 2, 3].map(index => `${tripId}-${index}.png`)) {
  return { tripId, destination: '山东荣成·烟墩角', completedAt: '2024-11-29T18:35:00+08:00',
    summary: '海边看见天鹅。'.repeat(55), photos }
}

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'feiyu-travel-data-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const room = join(home, 'worlds', 'dafeiyu', 'room', '旅行')
  const queue = join(room, '推送队列')
  const storages = join(home, 'storages')
  const projections = join(home, 'feiyu-travel-push-status')
  for (const folder of [queue, storages, projections]) await mkdir(folder, { recursive: true })
  const json = (path, value) => writeFile(path, JSON.stringify(value))
  const state = overrides => json(join(room, '状态.json'), { traveling: true, destination: '山东荣成·烟墩角',
    why: '想看看天鹅', mood: '期待', startedAt: tripId, day: 2, plannedDays: 3, budgetYuan: 800, spentYuan: 25,
    events: [{ day: 1, date: tripId, did: '看天鹅越冬', felt: '冷里有暖意', spent: 25 }], ...overrides })
  const makeSchedule = (overrides = {}, duplicate) => {
    const task = { record: { title: '大肥鱼 · 云旅行', scheduledAt: '2024-11-30T18:30:00+08:00',
      prompt: 'private instruction', id: 'schedule-private' }, status: 'active',
    lastDelivery: { deliveredAt: '2024-11-29T10:30:00.130Z', targetSessionId: 'private target' }, ...overrides }
    return json(join(storages, 'schedule.json'), { tables: { tasks: { private: task,
      different: { record: { title: '大肥鱼 · 云旅旅行' }, status: 'active' }, ...(duplicate ? { duplicate: task } : {}) } } })
  }
  const diary = (name, body) => writeFile(join(room, name), body)
  const receipt = value => json(join(projections, `${tripId}.json`), value)
  const ready = (overrides = {}, photo = png) => {
    const record = { tripId, destination: '山东荣成·烟墩角', completedAt: '2024-11-29T18:35:00+08:00',
      summary: '看了在这里过冬的天鹅。', photo: `${tripId}.png`, ...overrides }
    return Promise.all([json(join(queue, `${tripId}.json`), record),
      ...(photo && typeof record.photo === 'string' && !record.photo.includes('/')
        ? [writeFile(join(queue, record.photo), photo)] : [])])
  }
  return { home, queue, room, state, schedule: makeSchedule, diary, receipt, ready }
}

test('missing travel state keeps the known schedule and working indicator private and available', async t => {
  const f = await fixture(t)
  await f.schedule()
  assert.deepEqual(await readTravelSnapshot(f.home, { now, working: true }), {
    phase: 'not-started', updatedAt: null, trip: null,
    schedule: { status: 'active', nextAt: '2024-11-30T10:30:00.000Z', lastAt: '2024-11-29T10:30:00.130Z' },
    working: true, timeline: [], journal: null, push: { phase: 'not-ready', photoReady: false, counts: null },
  })
})

test('reads current progress and unique diary without exposing incidental metadata or local paths', async t => {
  const f = await fixture(t)
  await f.state({ secret: 'private credential', sessionId: 'embedded hidden identifier' })
  await f.schedule()
  await f.diary(`${tripId}-烟墩角.md`, '# 烟墩角游记\n\n## 第 1 天\n刚到海边。\n'
    + '/home/node/.dsh/private.txt QQ号 76543210 https://example.net/data?token=sensitive-value')
  await f.diary('足迹.md', 'Not the trip journal.')
  const value = await readTravelSnapshot(f.home, { now })
  assert.equal(value.phase, 'traveling')
  assert.match(value.updatedAt, /Z$/u)
  assert.deepEqual(value.trip, { id: tripId, destination: '山东荣成·烟墩角', reason: '想看看天鹅', mood: '期待', startedOn: tripId,
    returnedOn: null, completedDays: 1, plannedDays: 3, budget: 800, spent: 25 })
  assert.deepEqual(value.timeline, [{ day: 1, date: tripId, activity: '看天鹅越冬', feeling: '冷里有暖意', spent: 25 }])
  assert.equal(value.journal.title, '烟墩角游记')
  assert.match(value.journal.content, /刚到海边/u)
  assert.doesNotMatch(JSON.stringify(value), /private (?:credential|instruction|target)|embedded hidden identifier|\.dsh|76543210|sensitive-value/u)
})

test('handles incomplete legacy state and paused or ambiguous schedules without guessing new dates', async t => {
  const f = await fixture(t)
  await f.state({ traveling: false, day: null, returnedOn: null })
  await f.schedule({ status: 'paused' })
  let value = await readTravelSnapshot(f.home, { now })
  assert.equal(value.phase, 'returned')
  assert.equal(value.trip.completedDays, 1)
  assert.equal(value.trip.returnedOn, null)
  assert.equal(value.push.phase, 'not-ready')
  assert.deepEqual(value.schedule, { status: 'paused', nextAt: null, lastAt: '2024-11-29T10:30:00.130Z' })
  await f.schedule({}, true)
  value = await readTravelSnapshot(f.home, { now })
  assert.deepEqual(value.schedule, { status: 'unavailable', nextAt: null, lastAt: null })
  await writeFile(join(f.room, '状态.json'), '{invalid json')
  assert.equal((await readTravelSnapshot(f.home, { now })).phase, 'unavailable')
})

test('shows each observable push state without exposing raw recipient or message identifiers', async t => {
  const f = await fixture(t)
  await f.state({ traveling: false, returnedOn: '2024-11-29', pendingPush: { tripId } })
  const read = async () => (await readTravelSnapshot(f.home, { now })).push
  assert.deepEqual(await read(), { phase: 'preparing', photoReady: false, counts: null })
  await f.ready()
  assert.deepEqual(await read(), { phase: 'queued', photoReady: true, counts: null })
  for (const [phase, data] of [['queued', status(2, 3, 0, 0)], ['sending', status(2, 2, 1, 0)],
    ['attention', status(2, 2, 0, 1)], ['sent', status(5, 0, 0, 0)]]) {
    await f.receipt({ ...data, deliveries: { 'private:1000001': { messageId: '1090001' } } })
    const { tripId: _id, ...counts } = data
    assert.deepEqual(await read(), { phase, photoReady: true, counts })
  }
  await f.receipt(status(3, 4, 0, 0))
  assert.deepEqual(await read(), { phase: 'unknown', photoReady: true, counts: null })
})

test('holds a missing or invalid photo and a text-only queue marker', async t => {
  const f = await fixture(t)
  await f.state({ traveling: false, returnedOn: '2024-11-29' })
  for (const [overrides, bytes] of [[{ photo: undefined }, null], [{}, null], [{ photo: '../outside.png' }, null],
    [{}, jpg], [{ completedAt: '2025-11-29T18:35:00+08:00' }, png],
    [{}, Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)])]]) {
    await f.ready(overrides, bytes)
    assert.deepEqual((await readTravelSnapshot(f.home, { now })).push, { phase: 'attention', photoReady: false, counts: null })
    if (!overrides.completedAt) assert.equal(await readTravelPhoto(f.home, tripId), null)
  }
  // An invalid photo for a once-confirmed push still leaves its real delivery counts available.
  await f.receipt(status(5, 0, 0, 0))
  const push = (await readTravelSnapshot(f.home, { now })).push
  assert.equal(push.phase, 'sent')
  assert.equal(push.photoReady, false)
})

test('reads PNG, JPEG and WebP only for the current trip and uses signature-specific content types', async t => {
  const f = await fixture(t)
  await f.state({ traveling: false, returnedOn: '2024-11-29' })
  for (const [ext, contentType, bytes] of [['png', 'image/png', png], ['jpg', 'image/jpeg', jpg],
    ['jpeg', 'image/jpeg', jpg], ['webp', 'image/webp', webp]]) {
    await f.ready({ photo: `${tripId}.${ext}` }, bytes)
    assert.deepEqual(await readTravelPhoto(f.home, tripId), { bytes, contentType })
  }
  assert.equal(await readTravelPhoto(f.home, '../outside'), null)
  assert.equal(await readTravelPhoto(f.home, '2024-11-27'), null)
})

test('reports the return album and serves just the requested photo', async t => {
  const f = await fixture(t)
  await f.state({ traveling: false, returnedOn: '2024-11-29' })
  const record = album([1, 2, 3, 4, 5].map(index => `${tripId}-${index}.png`))
  const images = record.photos.map((name, i) => ({ path: join(f.queue, name), bytes: Buffer.concat([png, Buffer.of(i)]) }))
  await Promise.all(images.map(image => writeFile(image.path, image.bytes)))
  await writeFile(join(f.queue, `${tripId}.json`), JSON.stringify(record))
  assert.deepEqual((await readTravelSnapshot(f.home, { now })).push,
    { phase: 'queued', photoReady: true, counts: null, photoCount: 5 })
  assert.deepEqual(await readTravelPhoto(f.home, tripId), { bytes: images[0].bytes, contentType: 'image/png' })
  assert.deepEqual(await readTravelPhoto(f.home, tripId, 5), { bytes: images[4].bytes, contentType: 'image/png' })
  for (const index of [0, 2.5, '2', 6]) assert.equal(await readTravelPhoto(f.home, tripId, index), null)
})

test('holds incomplete, oversized or malformed return albums', async t => {
  const f = await fixture(t)
  await f.state({ traveling: false, returnedOn: '2024-11-29' })
  const record = album()
  const manifest = join(f.queue, `${tripId}.json`)
  const assertHeld = async value => {
    await writeFile(manifest, JSON.stringify(value))
    assert.deepEqual((await readTravelSnapshot(f.home, { now })).push,
      { phase: 'attention', photoReady: false, counts: null })
    assert.equal(await readTravelPhoto(f.home, tripId), null)
  }
  await Promise.all(record.photos.slice(0, 2).map(name => writeFile(join(f.queue, name), png)))
  await assertHeld(record)
  await writeFile(join(f.queue, record.photos[2]), jpg)
  await assertHeld(record)
  await writeFile(join(f.queue, record.photos[2]), png)
  await assertHeld(album(record.photos.slice(0, 2)))
  await assertHeld(album([record.photos[0], record.photos[0], record.photos[2]]))
  await assertHeld(album([record.photos[0], record.photos[1], '../outside.png']))
  await assertHeld({ ...record, photo: `${tripId}.png` })
  await assertHeld({ ...record, summary: '晚'.repeat(651) })
  const photos = [...record.photos, `${tripId}-4.png`]
  await writeFile(join(f.queue, photos[3]), png)
  await Promise.all(photos.map(name => truncate(join(f.queue, name), 5 * 1024 * 1024)))
  await assertHeld(album(photos))
})

test('does not select an ambiguous or oversized journal', async t => {
  const f = await fixture(t)
  await f.state()
  const first = `${tripId}-烟墩角.md`
  await f.diary(first, 'x'.repeat(256 * 1024 + 1))
  assert.equal((await readTravelSnapshot(f.home, { now })).journal, null)
  await f.diary(first, 'The intended journal.')
  await f.diary(`${tripId}-另一个目的地.md`, 'An ambiguous match.')
  assert.equal((await readTravelSnapshot(f.home, { now })).journal, null)
})

test('refuses model-controlled symlink photos, journal files and traversal directories', async t => {
  const f = await fixture(t)
  await f.state({ traveling: false })
  const elsewhere = join(f.home, 'outside')
  await mkdir(elsewhere)
  const outsidePhoto = join(elsewhere, `${tripId}.png`)
  const outsideDiary = join(elsewhere, `${tripId}-journal.md`)
  await writeFile(outsidePhoto, png)
  await writeFile(outsideDiary, 'outside data')
  await f.ready({}, null)
  try {
    await symlink(outsidePhoto, join(f.queue, `${tripId}.png`), 'file')
    await symlink(outsideDiary, join(f.room, `${tripId}-journal.md`), 'file')
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('symbolic links unavailable in this environment')
    throw error
  }
  assert.equal(await readTravelPhoto(f.home, tripId), null)
  let value = await readTravelSnapshot(f.home, { now })
  assert.equal(value.journal, null)
  assert.equal(value.push.phase, 'attention')
  await rm(join(f.room, '推送队列'), { recursive: true })
  await symlink(elsewhere, f.queue, 'junction')
  value = await readTravelSnapshot(f.home, { now })
  assert.equal(value.push.phase, 'attention')
})

test('refuses a journal that is hard-linked to an unrelated file', async t => {
  const f = await fixture(t)
  await f.state()
  const unrelated = join(f.home, 'unrelated.txt')
  await writeFile(unrelated, 'Unrelated private text')
  await link(unrelated, join(f.room, `${tripId}-journal.md`))
  assert.equal((await readTravelSnapshot(f.home, { now })).journal, null)
})
