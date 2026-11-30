import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { readTravelPhoto, readTravelSnapshot } from './travel-data.js'

const TITLE = '大肥鱼 · 云旅行'
const ROUTE = '/api/feiyu-travel/'
const CHARACTER_LIMIT = 2 * 1024 * 1024
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
const privateHeaders = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }

async function readCharacter(home) {
  const directory = join(await realpath(home), 'assets')
  if (await realpath(directory) !== directory) return null
  const path = join(directory, 'feiyu-travel-panel-character.png')
  const initial = await lstat(path)
  if (!initial.isFile()) return null
  const file = await open(path,
    constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.dev !== initial.dev || stat.ino !== initial.ino || stat.nlink !== 1
      || stat.size < 12 || stat.size > CHARACTER_LIMIT) return null
    const bytes = Buffer.alloc(stat.size + 1)
    let size = 0
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    return size === stat.size && bytes.subarray(0, 8).equals(PNG)
      ? { bytes: bytes.subarray(0, size), contentType: 'image/png' }
      : null
  } finally {
    await file.close()
  }
}

async function travelWorking(ctx) {
  try {
    const schedule = ctx.get?.('schedule')
    if (typeof schedule?.catalog !== 'function') return false
    const tasks = (await schedule.catalog()).filter(task => (task.record?.title ?? task.title) === TITLE)
    return tasks.length === 1 && tasks[0].executionActive === true
  } catch {
    return false
  }
}

function imageResponse(result) {
  return result
    ? new Response(result.bytes, { headers: { ...privateHeaders, 'content-type': result.contentType } })
    : new Response(null, { status: 404, headers: privateHeaders })
}

export function registerTravelRoutes(ctx, home) {
  // The DSH connection dispatches exact Fetch routes only for its authenticated owner.
  const get = (suffix, fetch) => ctx.connection.fetch.register({
    path: ROUTE + suffix, methods: ['GET'], requestBody: 'buffered', fetch,
  })
  get('status', async () => {
    try {
      const snapshot = await readTravelSnapshot(home, { working: await travelWorking(ctx) })
      return Response.json(snapshot, { headers: privateHeaders })
    } catch {
      return Response.json({ error: '旅行状态暂不可用' }, { status: 503, headers: privateHeaders })
    }
  })
  get('character', async () => imageResponse(await readCharacter(home).catch(() => null)))
  get('photo', async request => {
    const params = new URL(request.url).searchParams
    const ids = params.getAll('tripId'), indices = params.getAll('index')
    if (ids.length !== 1 || indices.length > 1 || (indices.length && !/^[1-5]$/u.test(indices[0]))) return imageResponse(null)
    return imageResponse(await readTravelPhoto(home, ids[0], Number(indices[0] ?? 1)).catch(() => null))
  })
}
