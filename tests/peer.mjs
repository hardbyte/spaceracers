/**
 * Setup: npm ci && npx playwright install chromium
 * Build: npm run build
 * Run:   node tests/peer.mjs (or set CHROME_CHANNEL=chrome)
 * Uses the real browser PeerJS and WebRTC data channels with local signaling and no ICE servers.
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { arenas } from '../web/arena/maps.js'
import { circuits } from '../web/circuits.js'

const roomPrefix = 'spaceracers-v1-room-'
const clients = new Map()
const roomRegistrations = []
const errors = []
const wait = 15_000
const web = new URL('../web/', import.meta.url)
const assets = new Map([
  ['peer.js', 'text/javascript'],
  ['host-worker.js', 'text/javascript'],
  ['peer-vendor/peerjs.min.js', 'text/javascript'],
  ['pkg/engine.js', 'text/javascript'],
  ['pkg/engine_bg.wasm', 'application/wasm'],
])

const server = createServer(async (request, response) => {
  const path = request.url.slice(1)
  if (!path) return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>')
  if (path === 'favicon.ico') return response.writeHead(204).end()
  const type = assets.get(path)
  if (!type) return response.writeHead(404).end()
  try {
    const bytes = await readFile(new URL(path, web))
    response.writeHead(200, { 'Content-Type': type }).end(bytes)
  } catch {
    response.writeHead(500).end()
  }
})

function signal(socket) {
  const id = new URL(socket.url()).searchParams.get('id')
  const send = (payload) => socket.send(JSON.stringify(payload))
  const open = () => {
    clients.set(id, socket)
    send({ type: 'OPEN' })
  }
  socket.onClose(() => {
    if (clients.get(id) === socket) clients.delete(id)
  })
  socket.onMessage((data) => {
    const message = JSON.parse(data)
    if (message.type === 'HEARTBEAT') return
    const destination = clients.get(message.dst)
    if (destination) destination.send(JSON.stringify({ ...message, src: id }))
    else if (message.type === 'OFFER') send({ type: 'EXPIRE', src: message.dst })
  })
  if (id.startsWith(roomPrefix)) {
    roomRegistrations.push({ id, open, send, socket })
    if (roomRegistrations.length === 1 || roomRegistrations.length === 2) return
  }
  open()
}

async function page(browser, base) {
  const context = await browser.newContext()
  await context.routeWebSocket('wss://0.peerjs.com/**', signal)
  await context.route('**/*', (route) => {
    return route.request().url().startsWith(base) ? route.continue() : route.abort()
  })
  await context.addInitScript(() => {
    window.RTCPeerConnection = class extends window.RTCPeerConnection {
      constructor(config) {
        super({ ...config, iceServers: [] })
      }
    }
  })
  const tab = await context.newPage()
  tab.on('pageerror', (error) => errors.push(error.message))
  tab.setDefaultTimeout(wait)
  await tab.goto(base)
  return tab
}

async function connect(page, command, name) {
  await page.evaluate(
    async ({ command, name }) => {
      const { openPeerSocket } = await import('./peer.js')
      const player = { name, skin: { hull: 0, pattern: 0, color: '#55eeff', accent: '#ff5cbb' } }
      const socket = openPeerSocket(command)
      window.roomTest = { socket, events: [], closeReason: null }
      socket.onopen = () => socket.send(JSON.stringify({ ...command, player }))
      socket.onmessage = ({ data }) => roomTest.events.push(JSON.parse(data))
      socket.onclose = ({ reason }) => (roomTest.closeReason = reason)
    },
    { command, name },
  )
}

const send = (page, command) =>
  page.evaluate((command) => roomTest.socket.send(JSON.stringify(command)), command)
const close = (page) => page.evaluate(() => roomTest.socket.close())

async function match(page, predicate, arg) {
  return until(async () => {
    const events = await page.evaluate(() => roomTest.events)
    return events.find((event) => predicate(event, arg))
  }, String(predicate))
}

async function until(read, name) {
  const deadline = Date.now() + wait
  do {
    const value = await read()
    if (value) return value
    await delay(20)
  } while (Date.now() < deadline)
  assert.fail(`Timed out waiting for ${name}`)
}

async function rejectCreate(page, code) {
  const error = await page.evaluate(async (code) => {
    const badPeer = new Peer('spaceracers-v1-guest-' + 'a'.repeat(32))
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Invalid join received no response')), 5000)
      badPeer.on('error', reject)
      badPeer.on('open', () => {
        const conn = badPeer.connect(`spaceracers-v1-room-${code}`, {
          label: 'spaceracers-v1',
          serialization: 'raw',
          reliable: true,
        })
        conn.on('open', () => conn.send('{"type":"create"}'))
        conn.on('data', (text) => {
          clearTimeout(timeout)
          badPeer.destroy()
          resolve(JSON.parse(text))
        })
      })
    })
  }, code)
  assert.deepEqual(error, { type: 'error', message: 'Join using the room code.' })
}

server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = `http://127.0.0.1:${server.address().port}/`
let browser
try {
  browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  const host = await page(browser, base)
  const guest = await page(browser, base)
  const visitor = await page(browser, base)

  await connect(host, { type: 'create', track: circuits[0], bots: 6, public: true }, 'Host')
  const collision = await until(() => roomRegistrations[0], 'a room registration')
  assert.deepEqual(
    await host.evaluate(() => roomTest.events),
    [],
    'Hold the lobby until signaling accepts it',
  )
  collision.send({ type: 'ID-TAKEN' })
  const registration = await until(() => roomRegistrations[1], 'another registration after a collision')
  assert.deepEqual(await host.evaluate(() => roomTest.events), [])
  registration.open()
  const { code, you: hostId, public: listed } = await match(host, (event) => event.type === 'lobby')
  assert.equal(roomPrefix + code, registration.id)
  assert.equal(listed, false)

  await connect(guest, { type: 'join', code: collision.id.slice(roomPrefix.length) }, 'Guest')
  const missing = await guest.waitForFunction(() => roomTest.closeReason)
  assert.match(await missing.jsonValue(), /room not found/i)

  await connect(guest, { type: 'join', code: code.toLowerCase() }, 'Guest')
  const lobby = await match(guest, (event) => event.type === 'lobby' && event.players.length === 2)
  assert.equal(lobby.code, code)
  assert.equal(lobby.host, hostId)
  assert.notEqual(lobby.you, hostId)
  assert.deepEqual(
    lobby.players.map((player) => player.name),
    ['Host', 'Guest'],
  )
  await rejectCreate(guest, code)
  await connect(visitor, { type: 'join', code }, 'Visitor')
  const full = await match(visitor, (event) => event.type === 'error')
  assert.match(full.message, /room is full/i)
  await close(visitor)

  await send(guest, { type: 'start' })
  const rejectedStart = await match(guest, (event) => event.type === 'error')
  assert.match(rejectedStart.message, /only the host/i)
  await send(host, { type: 'start' })
  await match(guest, (event) => event.type === 'countdown' && event.ms === 0)
  await send(guest, { type: 'input', throttle: 1, turn: 0, boost: false, reset: false })
  await match(host, (event) => event.type === 'state' && event.tick > 0 && Math.abs(event.ships[1].vx) > 1)
  await registration.socket.close({ code: 1001 })
  const reconnect = await until(() => roomRegistrations[2], 'the host to regain signaling')
  assert.equal(reconnect.id, registration.id, 'Signaling reconnects under the published room code')
  await match(guest, (event) => event.type === 'state' && event.tick >= 75)
  await close(guest)
  await match(
    host,
    (event, id) => event.type === 'lobby' && event.players.find((p) => p.id === id)?.connected === false,
    lobby.you,
  )
  await match(host, (event) => event.type === 'state' && event.ships[1].retired)
  await close(host)

  await connect(host, { type: 'createClassic', classic: 'aga', public: false }, 'Classic host')
  const classic = await match(host, (e) => e.type === 'lobby' && e.classic === 'aga')
  await connect(guest, { type: 'join', code: classic.code }, 'Classic guest')
  await match(guest, (e) => e.type === 'lobby' && e.classic === 'aga' && e.players.length === 2)
  await send(host, { type: 'start' })
  await match(guest, (e) => e.type === 'countdown' && e.ms === 0)
  await send(guest, { type: 'input', turn: 0, throttle: 1, boost: false, reset: false })
  const moving = await match(host, (e) => e.type === 'classicState' && e.ships[1].vx < -50)
  assert.equal(moving.ships[0].vx, 0)
  assert.deepEqual(await match(guest, (e) => e.type === 'classicState' && e.tick === moving.tick), moving)
  await close(guest)
  await close(host)

  await connect(host, { type: 'createArena', arena: arenas[0], public: false }, 'Host')
  const arenaLobby = await match(host, (event) => event.type === 'lobby')
  await connect(guest, { type: 'join', code: arenaLobby.code }, 'Guest')
  const arenaGuest = await match(guest, (event) => event.type === 'lobby')
  await connect(visitor, { type: 'join', code: arenaLobby.code }, 'Visitor')
  await match(visitor, (event) => event.type === 'lobby' && event.players.length === 3)
  await send(host, { type: 'start' })
  const before = await match(guest, (event) => event.type === 'arenaState' && event.state.tick >= 3)
  assert.equal(Math.hypot(before.state.ships[1].vx, before.state.ships[1].vy), 0)
  await send(guest, { type: 'leave' })
  await match(guest, (event) => event.type === 'left')
  await match(
    visitor,
    (event, id) =>
      event.type === 'lobby' && event.players.find((player) => player.id === id)?.connected === false,
    arenaGuest.you,
  )
  await match(visitor, (event) => {
    if (event.type !== 'arenaState') return false
    const ship = event.state.ships[1]
    return Math.hypot(ship.vx, ship.vy) > 1
  })
  await host.reload()
  const closed = await visitor.waitForFunction(() => roomTest.closeReason)
  assert.match(await closed.jsonValue(), /connection to the room host closed/i)
  assert.deepEqual(errors, [])
  console.log('Browser-hosted multiplayer passed with real WebRTC and local signaling.')
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
}
