import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { extname, join } from 'node:path'

const TRAVEL_TITLE = '大肥鱼 · 云旅行'
const TRAVEL_ROOM = ['worlds', 'dafeiyu', 'room', '旅行']
const PHOTO_LIMIT = 5 * 1024 * 1024
const ALBUM_LIMIT = 18 * 1024 * 1024
const ALBUM_FIELDS = ['tripId', 'destination', 'completedAt', 'summary', 'photos']
const PHOTO_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }
const RECEIPT_COUNTS = ['sent', 'pending', 'sending', 'unconfirmed']
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
const JPEG = Buffer.from('ffd8ff', 'hex')

const absent = error => error?.code === 'ENOENT'
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const amount = value => Number.isFinite(value) && value >= 0 ? value : null
const days = value => Number.isSafeInteger(value) && value >= 1 && value <= 366 ? value : null

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return null
  const instant = Date.parse(value)
  return Number.isFinite(instant) ? new Date(instant).toISOString() : null
}

function dayKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null
  const instant = timestamp(`${value}T00:00:00Z`)
  return instant?.startsWith(value) ? value : null
}

function text(value, limit) {
  return typeof value === 'string' ? value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
    .replace(/\b(?:session|schedule)-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/giu, '[标识已隐藏]')
    .replace(/((?:QQ(?:号(?:码)?)?|群号)\s*[:：]?\s*)[1-9]\d{4,11}\b/giu, '$1[号码已隐藏]')
    .replace(/(\b(?:token|api[_-]?key|secret|password)\s*=\s*)[^&#\s<>`"']+/giu, '$1[已隐藏]')
    .replace(/(?:file:\/\/\/|(?<![\w:/])(?:[a-z]:[\\/]|\/(?:home|workspace|opt|etc|var|vol\d+|tmp)\/))[^\s`"'<>，。；：]+/giu, '[本地路径已隐藏]')
    .trim().slice(0, limit) : ''
}

async function directory(root, names) {
  let current = root
  for (const name of names) {
    current = join(current, name)
    if (!(await lstat(current)).isDirectory() || await realpath(current) !== current) throw new Error('Unsafe travel directory')
  }
  return current
}

async function file(path, limit, headerLength) {
  const before = await lstat(path)
  if (!before.isFile() || before.nlink !== 1 || before.size > limit || await realpath(path) !== path) throw new Error('Unsafe travel file')
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.nlink !== 1 || stats.dev !== before.dev || stats.ino !== before.ino || stats.size > limit
      || await realpath(path) !== path) throw new Error('Unsafe travel file')
    const bytes = Buffer.alloc(headerLength === undefined ? stats.size + 1 : Math.min(stats.size, headerLength))
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== Math.min(stats.size, headerLength ?? stats.size)) throw new Error('Travel file changed during read')
    return { bytes: bytes.subarray(0, length), mtimeMs: stats.mtimeMs, size: stats.size }
  } finally { await handle.close() }
}

async function json(path, limit) {
  const result = await file(path, limit)
  const value = JSON.parse(result.bytes.toString('utf8'))
  if (!object(value)) throw new Error('Expected a travel JSON object')
  return { value, mtimeMs: result.mtimeMs }
}

async function schedule(root) {
  const unavailable = { status: 'unavailable', nextAt: null, lastAt: null }
  try {
    const store = await directory(root, ['storages'])
    const { value } = await json(join(store, 'schedule.json'), 2 * 1024 * 1024)
    const tasks = value.tables?.tasks
    if (!object(tasks)) return unavailable
    const matching = Object.values(tasks).filter(task => task?.record?.title === TRAVEL_TITLE)
    if (matching.length !== 1) return unavailable
    const [task] = matching
    const { status } = task
    if (status !== 'active' && status !== 'paused') return unavailable
    return { status, nextAt: status === 'active' ? timestamp(task.record.scheduledAt) : null,
      lastAt: timestamp(task.lastDelivery?.deliveredAt) }
  } catch { return unavailable }
}

async function journal(room, tripId, destination) {
  try {
    const names = (await readdir(room, { withFileTypes: true })).filter(entry => entry.isFile()
      && entry.name.startsWith(`${tripId}-`) && /^\d{4}-\d{2}-\d{2}-[^\\/\u0000-\u001f]{1,180}\.md$/u.test(entry.name))
    if (names.length !== 1) return null
    const { bytes } = await file(join(room, names[0].name), 256 * 1024)
    const content = text(bytes.toString('utf8'), 256 * 1024)
    if (!content) return null
    const heading = content.match(/^#\s+([^\n]+)$/mu)?.[1]
    return { title: text(heading, 100) || destination, content }
  } catch { return null }
}

function photoType(ext, bytes) {
  if (bytes.length < 12) return null
  const valid = ext === '.png' ? bytes.subarray(0, 8).equals(PNG)
    : ext === '.webp' ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
      : bytes.subarray(0, 3).equals(JPEG)
  return valid ? PHOTO_TYPES[ext] : null
}

function albumNames(record, tripId) {
  const { photos } = record
  if (Object.keys(record).length !== ALBUM_FIELDS.length || !ALBUM_FIELDS.every(key => Object.hasOwn(record, key))
    || !Array.isArray(photos) || photos.length < 3 || photos.length > 5
    || !photos.every((name, index) => name === `${tripId}-${index + 1}.png`)) return null
  return photos
}

async function readyPhoto(room, tripId, now, index = null) {
  let queue, record
  try {
    queue = await directory(room, ['推送队列'])
    record = (await json(join(queue, `${tripId}.json`), 4096)).value
  } catch (error) { return { status: absent(error) ? 'missing' : 'invalid' } }
  try {
    const completedAt = timestamp(record.completedAt)
    const isAlbum = Object.hasOwn(record, 'photos')
    if (record.tripId !== tripId || !completedAt || Date.parse(completedAt) > now
      || typeof record.destination !== 'string' || !record.destination.trim() || record.destination.length > 60
      || typeof record.summary !== 'string' || !record.summary.trim()
      || (isAlbum ? [...record.summary].length > 650 : record.summary.length > 350)) return { status: 'invalid' }
    const names = isAlbum ? albumNames(record, tripId) : [typeof record.photo === 'string' ? record.photo : '']
    if (!names || (index !== null && index > names.length)) return { status: 'invalid' }
    const photos = await Promise.all(names.map(async (name, position) => {
      const ext = extname(name)
      if (!Object.hasOwn(PHOTO_TYPES, ext) || (!isAlbum && name !== `${tripId}${ext}`)) throw new Error('Invalid travel photo name')
      const { bytes, size } = await file(join(queue, name), PHOTO_LIMIT, index === position + 1 ? undefined : 12)
      const contentType = photoType(ext, bytes)
      if (!contentType) throw new Error('Invalid travel photo format')
      return { bytes, contentType, size }
    }))
    if (isAlbum && photos.reduce((sum, photo) => sum + photo.size, 0) > ALBUM_LIMIT) return { status: 'invalid' }
    return { status: 'valid', ...(isAlbum ? { count: photos.length } : {}), ...(index === null ? {} : photos[index - 1]) }
  } catch { return { status: 'invalid' } }
}

async function receipts(root, tripId) {
  try {
    const dir = await directory(root, ['feiyu-travel-push-status'])
    const { value } = await json(join(dir, `${tripId}.json`), 4096)
    if (value.tripId !== tripId || !Number.isSafeInteger(value.total) || value.total < 1 || value.total > 100
      || !RECEIPT_COUNTS.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0)
      || RECEIPT_COUNTS.reduce((sum, key) => sum + value[key], 0) !== value.total) return { status: 'invalid' }
    return { status: 'valid', counts: { sent: value.sent, pending: value.pending, sending: value.sending,
      unconfirmed: value.unconfirmed, total: value.total } }
  } catch (error) { return { status: absent(error) ? 'missing' : 'invalid' } }
}

function pushStatus(photo, receipt, preparing) {
  const photoReady = photo.status === 'valid'
  const counts = receipt.counts ?? null
  let phase = preparing ? 'preparing' : 'not-ready'
  if (counts?.sent === counts?.total && counts) phase = 'sent'
  else if (counts?.unconfirmed || photo.status === 'invalid') phase = 'attention'
  else if (receipt.status === 'invalid' || (counts && !photoReady)) phase = 'unknown'
  else if (counts?.sending) phase = 'sending'
  else if (photoReady) phase = 'queued'
  return { phase, photoReady, counts, ...(photoReady && photo.count ? { photoCount: photo.count } : {}) }
}

function tripState(value) {
  const id = dayKey(value.startedAt)
  const destination = text(value.destination, 60)
  if (!id || !destination || typeof value.traveling !== 'boolean') throw new Error('Invalid travel state')
  const events = Array.isArray(value.events) ? value.events.slice(0, 366) : []
  const timeline = events.flatMap(event => {
    const day = days(event?.day), date = dayKey(event?.date)
    return day && date ? [{ day, date, activity: text(event.did, 2000),
      feeling: text(event.felt, 400), spent: amount(event.spent) }] : []
  }).sort((left, right) => left.day - right.day || left.date.localeCompare(right.date))
  const nextDay = days(value.day)
  return { timeline, trip: { id, destination, reason: text(value.why, 400), mood: text(value.mood, 100),
    startedOn: id, returnedOn: dayKey(value.returnedOn), completedDays: nextDay ? nextDay - 1 : timeline.at(-1)?.day ?? 0,
    plannedDays: days(value.plannedDays), budget: amount(value.budgetYuan), spent: amount(value.spentYuan) } }
}

export async function readTravelSnapshot(home, { now = Date.now(), working = false } = {}) {
  const base = { phase: 'not-started', updatedAt: null, trip: null,
    schedule: { status: 'unavailable', nextAt: null, lastAt: null }, working: working === true, timeline: [],
    journal: null, push: { phase: 'not-ready', photoReady: false, counts: null } }
  let root, room
  try { root = await realpath(home) } catch { return { ...base, phase: 'unavailable' } }
  base.schedule = await schedule(root)
  try {
    room = await directory(root, TRAVEL_ROOM)
    const { value, mtimeMs } = await json(join(room, '状态.json'), 256 * 1024)
    const { trip, timeline } = tripState(value)
    const [currentJournal, photo, receipt] = await Promise.all([
      journal(room, trip.id, trip.destination), readyPhoto(room, trip.id, now), receipts(root, trip.id),
    ])
    return { ...base, phase: value.traveling ? 'traveling' : 'returned', updatedAt: new Date(mtimeMs).toISOString(),
      trip, timeline, journal: currentJournal, push: pushStatus(photo, receipt,
        value.traveling === false && value.pendingPush?.tripId === trip.id) }
  } catch (error) { return absent(error) ? base : { ...base, phase: 'unavailable' } }
}

export async function readTravelPhoto(home, tripId, index = 1) {
  if (!dayKey(tripId) || !Number.isInteger(index) || index < 1 || index > 5) return null
  try {
    const room = await directory(await realpath(home), TRAVEL_ROOM)
    const { value } = await json(join(room, '状态.json'), 256 * 1024)
    if (tripState(value).trip.id !== tripId) return null
    const photo = await readyPhoto(room, tripId, Date.now(), index)
    return photo.status === 'valid' ? { bytes: photo.bytes, contentType: photo.contentType } : null
  } catch { return null }
}
