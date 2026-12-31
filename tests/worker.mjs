/**
 * Local Cloudflare transport integration. No login, native server or public calls.
 *   npm run build
 *   node tests/worker.mjs
 * Requires Node 24+ and the installed Wrangler/workerd in node_modules.
 * Wrangler auth/config/cache/persistence live in a temporary directory. A child
 * network guard rejects non-loopback Node connections, including update checks.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { initSync, validate, validateArena, sampleGates } from '../web/pkg/engine.js'
import { circuits, movingGates } from '../web/circuits.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const origin = 'https://hardbyte.github.io'
const peers = new Set()
const directory = await mkdtemp(join(tmpdir(), 'spaceracers-worker-'))
let child,
  output = '',
  startupError
const profile = (name) => ({ name, skin: { hull: 0, color: '#37b9ff', accent: '#ff621e', pattern: 0 } })
const idle = { type: 'input', turn: 0, throttle: 0, boost: false, reset: false }

async function port() {
  const socket = createServer()
  await new Promise((accept, reject) => {
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', accept)
  })
  const value = socket.address().port
  await new Promise((accept) => socket.close(accept))
  return value
}

async function until(read, label, timeout = 10000) {
  const deadline = Date.now() + timeout
  do {
    const found = await read()
    if (found) return found
    await delay(50)
  } while (Date.now() < deadline)
  assert.fail(`Timed out waiting for ${label}`)
}

async function launch() {
  const guard = join(directory, 'loopback-only.cjs')
  await writeFile(
    guard,
    `const net = require('node:net');
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === 'object' ? first : typeof first === 'string' ? {path:first} : {host:typeof args[1] === 'string' ? args[1] : 'localhost'};
  const host = options?.host || options?.hostname || 'localhost';
  if (!options?.path && !['localhost','127.0.0.1','::1','[::1]'].includes(host)) throw Error('Local Worker test blocked non-loopback connection: ' + host);
  return original.apply(this,args);
};\n`,
  )
  await mkdir(join(directory, 'config'), { recursive: true })
  await writeFile(join(directory, 'empty.env'), '')
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(CLOUDFLARE_|CF_API_|WRANGLER_|NODE_OPTIONS$|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|http_proxy$|https_proxy$|all_proxy$)/.test(
        key,
      )
    )
      delete env[key]
  }
  Object.assign(env, {
    CI: '1',
    NO_COLOR: '1',
    XDG_CONFIG_HOME: join(directory, 'config'),
    XDG_CACHE_HOME: join(directory, 'cache'),
    WRANGLER_SEND_METRICS: 'false',
    WRANGLER_HIDE_BANNER: 'true',
    WRANGLER_NO_SKILLS_UPDATE_PROMPTS: 'true',
    WRANGLER_WRITE_LOGS: 'false',
    NODE_OPTIONS: `--require=${JSON.stringify(guard)}`,
  })
  const httpPort = await port()
  let inspectorPort = await port()
  while (inspectorPort === httpPort) inspectorPort = await port()
  child = spawn(
    process.execPath,
    [
      join(repo, 'node_modules/wrangler/wrangler-dist/cli.js'),
      'dev',
      '--local',
      '--config',
      join(repo, 'wrangler.jsonc'),
      '--ip',
      '127.0.0.1',
      '--port',
      String(httpPort),
      '--inspector-ip',
      '127.0.0.1',
      '--inspector-port',
      String(inspectorPort),
      '--persist-to',
      join(directory, 'state'),
      '--env-file',
      join(directory, 'empty.env'),
      '--show-interactive-dev-session=false',
      '--log-level=warn',
    ],
    {
      cwd: repo,
      env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const collect = (chunk) => {
    output = (output + chunk).slice(-10000)
  }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  child.once('error', (error) => {
    startupError = error
  })
  const url = `http://127.0.0.1:${httpPort}`
  await until(
    async () => {
      if (startupError) throw startupError
      if (child.exitCode !== null || child.signalCode !== null)
        throw Error(`Wrangler exited before readiness.\n${output}`)
      try {
        return (await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) })).ok
      } catch {
        return false
      }
    },
    'local Wrangler /health',
    30000,
  )
  return url
}

class Pilot {
  messages = []
  expectedErrors = new Set()
  waits = new Set()
  inputs = new Set()
  closed = false

  static async connect(url) {
    const peer = new Pilot()
    peer.socket = new WebSocket(url.replace(/^http/, 'ws') + '/ws')
    peers.add(peer)
    peer.socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      peer.messages.push(message)
      for (const wait of [...peer.waits]) if (wait.test(message)) wait.finish(null, message)
    })
    peer.socket.addEventListener('close', () => {
      peer.closed = true
      clearInterval(peer.heartbeat)
      for (const timer of peer.inputs) clearInterval(timer)
      for (const wait of [...peer.waits]) wait.finish(Error('Pilot socket closed while awaiting a message'))
    })
    await new Promise((accept, reject) => {
      const timer = setTimeout(() => reject(Error('Local WebSocket handshake timed out')), 10000)
      peer.socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer)
          accept()
        },
        { once: true },
      )
      peer.socket.addEventListener(
        'error',
        (event) => {
          clearTimeout(timer)
          reject(Error(event.message || 'Local WebSocket failed'))
        },
        { once: true },
      )
    })
    peer.heartbeat = setInterval(() => peer.send({ type: 'ping', time: performance.now() }), 2500)
    return peer
  }

  send(message) {
    assert.equal(this.socket.readyState, WebSocket.OPEN)
    this.socket.send(JSON.stringify(message))
  }
  wait(type, predicate = () => true, timeout = 10000) {
    const test = (message) => message.type === type && predicate(message)
    const found = this.messages.findLast(test)
    if (found) return Promise.resolve(found)
    if (this.closed) return Promise.reject(Error('Pilot socket is closed'))
    return new Promise((accept, reject) => {
      const waiter = {
        test,
        finish: (error, message) => {
          clearTimeout(timer)
          this.waits.delete(waiter)
          error ? reject(error) : accept(message)
        },
      }
      const timer = setTimeout(() => waiter.finish(Error(`Timed out waiting for Worker ${type}`)), timeout)
      this.waits.add(waiter)
    })
  }
  drive(read) {
    const send = () => this.send(read())
    send()
    const timer = setInterval(send, 120)
    this.inputs.add(timer)
    return () => {
      clearInterval(timer)
      this.inputs.delete(timer)
    }
  }
  async close() {
    clearInterval(this.heartbeat)
    for (const timer of this.inputs) clearInterval(timer)
    if (this.socket.readyState === WebSocket.CLOSED) return
    const done = new Promise((accept) => this.socket.addEventListener('close', accept, { once: true }))
    this.socket.close()
    await Promise.race([done, delay(2000)])
  }
  assertClean() {
    assert.deepEqual(
      this.messages.filter((m) => m.type === 'error' && !this.expectedErrors.has(m.message)),
      [],
      'No unexpected Worker protocol errors',
    )
  }
}

async function rooms(url) {
  const response = await fetch(`${url}/rooms`, {
    headers: { Origin: origin },
    signal: AbortSignal.timeout(3000),
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('access-control-allow-origin'), origin)
  assert.match(response.headers.get('cache-control') || '', /no-store/)
  return response.json()
}

async function deleted(url, code) {
  await until(
    async () => !(await rooms(url)).some((room) => room.code === code),
    'departed room removed from directory',
  )
  // Racing rooms are hidden from the list, so a missing listing alone is not proof
  // of deletion. A fresh peer must receive Room not found rather than In progress.
  const observer = await Pilot.connect(url)
  observer.send({ type: 'join', player: profile('Cleanup observer'), code })
  const error = await observer.wait('error')
  assert.match(error.message, /Room not found/i)
  observer.expectedErrors.add(error.message)
  await observer.close()
}

async function circuit(url) {
  const host = await Pilot.connect(url),
    guest = await Pilot.connect(url)
  const source = { ...structuredClone(circuits[0]), laps: 1, gates: movingGates(circuits[0]) }
  const track = JSON.parse(validate(JSON.stringify(source)))
  assert.ok(track.gates.length, 'The real circuit has moving gates')
  host.send({ type: 'create', player: profile('Worker host'), public: true, bots: 0, track })
  const created = await host.wait('lobby')
  const code = created.code
  assert.deepEqual(created.track, track)
  assert.equal((await rooms(url)).find((room) => room.code === code)?.players, 1)
  guest.send({ type: 'join', player: profile('Worker guest'), code })
  const joined = await guest.wait('lobby', (lobby) => lobby.players.length === 2)
  await host.wait('lobby', (lobby) => lobby.players.length === 2)
  assert.equal((await rooms(url)).find((room) => room.code === code)?.players, 2)
  host.send({ type: 'start' })
  await Promise.all([
    host.wait('countdown', (m) => m.ms === 3000),
    guest.wait('countdown', (m) => m.ms === 3000),
  ])
  const grid = await host.wait('state', (m) => m.tick === 0)
  assert.equal(grid.ships.length, 2)
  assert.deepEqual((await guest.wait('state', (m) => m.tick === 0)).ships, grid.ships)
  const stopHost = host.drive(() => ({ ...idle, throttle: 1 })),
    stopGuest = guest.drive(() => ({ ...idle, throttle: 1 }))
  try {
    await Promise.all([host.wait('countdown', (m) => m.ms === 0), guest.wait('countdown', (m) => m.ms === 0)])
    const moving = await host.wait(
      'state',
      (m) => m.tick >= 30 && m.ships.every((s) => Math.hypot(s.vx, s.vy) > 35),
    )
    assert.notDeepEqual(
      JSON.parse(sampleGates(JSON.stringify(track), 0)),
      JSON.parse(sampleGates(JSON.stringify(track), moving.tick)),
      'Gates move at the authoritative Worker tick',
    )
    assert.ok(
      moving.ships.every(
        (ship, slot) => Math.hypot(ship.x - grid.ships[slot].x, ship.y - grid.ships[slot].y) > 20,
      ),
      'Both pilots’ inputs move their ships',
    )
    stopHost()
    await host.close()
    const migrated = await guest.wait(
      'lobby',
      (lobby) => lobby.host === joined.you && lobby.players[0].connected === false,
    )
    assert.equal(migrated.players.length, 2, 'Grid indices remain stable after host departure')
    const ongoing = await guest.wait('state', (m) => m.tick > moving.tick + 12 && m.ships[0].retired)
    assert.equal(ongoing.done, false)
    stopGuest()
    guest.send({ type: 'leave' })
    await guest.wait('left')
    await guest.close()
    await deleted(url, code)
  } finally {
    stopHost()
    stopGuest()
    await Promise.all([host.close(), guest.close()])
  }
  console.log(
    '✓ Local Worker circuit: two pilots, real moving-gate track, countdown, inputs, host migration and final room deletion.',
  )
}

async function classic(url) {
  const host = await Pilot.connect(url)
  const guest = await Pilot.connect(url)
  const player = profile('Starmap host')
  player.skin.insignia = '0066ffff7e3c1800'
  host.send({ type: 'createClassic', classic: 'starmap', public: true, player })
  const { code } = await host.wait('lobby')
  const listing = (await rooms(url)).find((r) => r.code === code)
  assert.equal(listing.classic, true)
  assert.equal(listing.trackName, 'Starmap')
  assert.equal(listing.capacity, 8)
  guest.send({ type: 'join', player: profile('Starmap guest'), code })
  const lobby = await guest.wait('lobby', (m) => m.players.length === 2)
  assert.equal(lobby.classic, 'starmap')
  assert.deepEqual(lobby.players[0].skin, player.skin)
  host.send({ type: 'start' })
  const grid = await guest.wait('classicState', (m) => m.tick === 0)
  assert.deepEqual(grid.ships[0], grid.ships[1])
  await guest.wait('countdown', (m) => m.ms === 0)
  const stop = guest.drive(() => ({ ...idle, throttle: 1 }))
  try {
    const moving = await host.wait('classicState', (m) => m.tick >= 20 && m.ships[1].vx > 45)
    assert.deepEqual(await guest.wait('classicState', (m) => m.tick === moving.tick), moving)
    assert.ok(moving.ships[0].y > grid.ships[0].y, 'The idle ship falls under Starmap gravity')
    await host.close()
    await guest.wait('lobby', (m) => m.host === m.you && !m.players[0].connected)
    await guest.wait('classicState', (m) => m.ships[0].retired)
  } finally {
    stop()
    await Promise.all([host.close(), guest.close()])
  }
  await deleted(url, code)
  console.log(
    '✓ Local Worker Classic: gravity, input, painted insignia, shared snapshot, host transfer and retirement.',
  )
}

async function retreatClassic(url) {
  for (const [course, spawn] of [
    ['sydney', [709, 1385]],
    ['swish', [119.5, 959]],
  ]) {
    const host = await Pilot.connect(url)
    const guest = await Pilot.connect(url)
    try {
      host.send({ type: 'createClassic', classic: course, public: false, player: profile('Retreat host') })
      const created = await host.wait('lobby')
      assert.equal(created.classic, course)
      assert.ok(!(await rooms(url)).some(({ code }) => code === created.code))

      guest.send({ type: 'join', player: profile('Retreat guest'), code: created.code })
      const lobby = await guest.wait('lobby', (m) => m.players.length === 2)
      assert.equal(lobby.classic, course)
      host.send({ type: 'start' })
      const grid = await guest.wait('classicState', (m) => m.tick === 0)
      assert.deepEqual(
        grid.ships.map(({ x, y }) => [x, y]),
        [spawn, spawn],
        course + ' start zone',
      )
      await guest.wait('countdown', (m) => m.ms === 0)
      const stop = guest.drive(() => ({ ...idle, throttle: 1 }))
      try {
        const moving = await host.wait('classicState', (m) => m.ships[1].y < spawn[1] - 2)
        assert.deepEqual(await guest.wait('classicState', (m) => m.tick === moving.tick), moving)
        assert.equal(moving.ships[0].y, spawn[1], 'An idle ship stays put without gravity')
      } finally {
        stop()
      }

      for (const pilot of [guest, host]) {
        pilot.send({ type: 'leave' })
        await pilot.wait('left')
      }
      await deleted(url, created.code)
    } finally {
      await Promise.all([host.close(), guest.close()])
    }
  }
  console.log(
    '✓ Local Worker Classic: Sydney and Swish support unlisted lobbies, shared grids and pilot input.',
  )
}

async function salvage(url) {
  const host = await Pilot.connect(url),
    guest = await Pilot.connect(url)
  const arena = JSON.parse(
    validateArena(
      JSON.stringify({
        name: 'Worker salvage',
        theme: 0,
        width: 10000,
        height: 6000,
        seconds: 60,
        bases: [
          [800, 3000],
          [9200, 3000],
        ],
        nodes: [
          { x: 1700, y: 3000, value: 2 },
          { x: 8300, y: 3000, value: 3 },
          { x: 5000, y: 2000, value: 5 },
        ],
        walls: [],
      }),
    ),
  )
  host.send({ type: 'createArena', player: profile('Salvage host'), public: true, arena })
  const created = await host.wait('lobby')
  assert.deepEqual(created.arena, arena)
  assert.equal((await rooms(url)).find((room) => room.code === created.code)?.arena, true)
  guest.send({ type: 'join', player: profile('Salvage guest'), code: created.code })
  await Promise.all([
    host.wait('lobby', (m) => m.players.length === 2),
    guest.wait('lobby', (m) => m.players.length === 2),
  ])
  host.send({ type: 'start' })
  await Promise.all([
    host.wait('countdown', (m) => m.ms === 3000),
    guest.wait('countdown', (m) => m.ms === 3000),
  ])
  const initial = await host.wait('arenaState', (m) => m.state.tick === 0)
  assert.equal(initial.state.ships.length, 6)
  const drive = (peer, slot, target) =>
    peer.drive(() => {
      const state = peer.messages.findLast((m) => m.type === 'arenaState')?.state
      return {
        ...idle,
        target: state?.ships[slot].cargo || state?.ships[slot].banked ? -1 : target,
        boost: true,
      }
    })
  const stopHost = drive(host, 0, 0),
    stopGuest = drive(guest, 1, 1)
  try {
    await Promise.all([host.wait('countdown', (m) => m.ms === 0), guest.wait('countdown', (m) => m.ms === 0)])
    const cargo = await Promise.all([
      host.wait('arenaState', (m) => m.state.ships[0].cargo > 0, 35000),
      guest.wait('arenaState', (m) => m.state.ships[1].cargo > 0, 35000),
    ])
    assert.equal(cargo[0].state.ships[0].cargo, 2)
    assert.equal(cargo[1].state.ships[1].cargo, 3)
    const banked = await host.wait(
      'arenaState',
      (m) => m.state.ships[0].banked > 0 && m.state.ships[1].banked > 0,
      20000,
    )
    assert.equal(banked.state.ships[0].banked, 2)
    assert.equal(banked.state.ships[1].banked, 3)
    assert.ok(banked.state.scores[0] >= 2 && banked.state.scores[1] >= 3)
    stopHost()
    stopGuest()
    host.send({ type: 'leave' })
    await host.wait('left')
    await guest.wait('lobby', (m) => m.host === m.you && m.players[0].connected === false)
    guest.send({ type: 'leave' })
    await guest.wait('left')
    await Promise.all([host.close(), guest.close()])
    await deleted(url, created.code)
  } finally {
    stopHost()
    stopGuest()
    await Promise.all([host.close(), guest.close()])
  }
  console.log(
    '✓ Local Worker Salvage: two tactical pilots collect their own cores, bank them, migrate host and remove the room.',
  )
}

try {
  initSync({ module: await readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })
  const url = await launch()
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { service: 'spaceracers', protocol: 2 })
  assert.deepEqual(await rooms(url), [])
  const options = await fetch(`${url}/rooms`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' },
  })
  assert.equal(options.status, 204)
  assert.equal(options.headers.get('access-control-allow-origin'), origin)
  assert.match(options.headers.get('access-control-allow-methods') || '', /\bGET\b/)
  assert.equal(
    (await fetch(`${url}/rooms`, { headers: { Origin: 'https://not-the-game.invalid' } })).status,
    403,
  )
  assert.equal(
    (
      await fetch(`${url}/rooms`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://not-the-game.invalid', 'Access-Control-Request-Method': 'GET' },
      })
    ).status,
    403,
  )
  assert.equal((await fetch(`${url}/ws`)).status, 426)
  console.log(
    '✓ Local Worker health, empty directory, allowed Hardbyte origin/preflight and foreign-origin rejection.',
  )
  await circuit(url)
  await classic(url)
  await retreatClassic(url)
  await salvage(url)
  for (const peer of peers) peer.assertClean()
  assert.deepEqual(await rooms(url), [])
  console.log('All local Worker integration checks passed (no native server or Cloudflare login).')
} catch (error) {
  console.error(error)
  if (output) console.error(`Local Wrangler output:\n${output}`)
  process.exitCode = 1
} finally {
  await Promise.allSettled([...peers].map((peer) => peer.close()))
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((accept) => child.once('exit', accept))
    try {
      process.platform === 'win32' ? child.kill('SIGTERM') : process.kill(-child.pid, 'SIGTERM')
    } catch {
      /* Already stopped. */
    }
    await Promise.race([exited, delay(3000)])
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL')
      } catch {
        /* Already stopped. */
      }
      await Promise.race([exited, delay(1000)])
    }
  }
  await rm(directory, { recursive: true, force: true })
}
