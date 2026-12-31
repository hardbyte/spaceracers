import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { on, once } from 'node:events'
import { existsSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { arenas } from '../web/arena/maps.js'
import { circuits } from '../web/circuits.js'
import { courses } from '../web/classic.js'
import {
  ArenaSimulation,
  classicMap,
  ClassicSimulation,
  initSync,
  sampleGates,
  Simulation,
  validate,
  validateArena,
} from '../web/pkg/engine.js'

initSync({ module: await readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })

const ticksPerSecond = 60
const raceLimit = 300 * ticksPerSecond
const finishGrace = 20 * ticksPerSecond

function withGates(circuit) {
  const gates = circuit.points
    .map((_, index) => index)
    .filter(
      (index) => index % 3 === 2 && index < circuit.points.length - 1 && !circuit.boosts.includes(index),
    )
  return { ...circuit, gates }
}

function verifyBotFinish(race, laps) {
  let deadline = raceLimit
  let ships = JSON.parse(race.ships())
  assert.equal(ships.length, 8)
  while (race.tick < deadline && ships.some((ship) => ship.finished === null)) {
    const nextSnapshot = Math.min(race.tick + ticksPerSecond, deadline)
    while (race.tick < nextSnapshot) race.step(0, 0, 0, false, false)
    ships = JSON.parse(race.ships())
    const finishTicks = ships.map((ship) => ship.finished).filter(Number.isInteger)
    if (finishTicks.length) deadline = Math.min(raceLimit, Math.min(...finishTicks) + finishGrace)
  }
  ships.sort((a, b) => a.place - b.place)
  for (const [index, ship] of ships.entries()) {
    assert.equal(ship.place, index + 1)
    assert.equal(ship.lap, laps)
    assert.equal(ship.progress, 1)
    assert.ok(
      Number.isInteger(ship.finished) && ship.finished > 0 && ship.finished <= deadline,
      `Ship ${index + 1} missed the deadline at tick ${deadline}`,
    )
    if (index > 0) assert.ok(ships[index - 1].finished <= ship.finished)
  }
}

for (const circuit of circuits) {
  test(`all eight Wasm bots finish ${circuit.name} within the race limit and finish grace`, () => {
    const race = new Simulation(JSON.stringify(circuit), 0, 8)
    try {
      assert.deepEqual(JSON.parse(race.gates()), [])
      verifyBotFinish(race, circuit.laps)
    } finally {
      race.free()
    }
  })

  test(`all eight Wasm bots finish ${circuit.name} with its optional moving gates`, () => {
    const gated = withGates(circuit)
    const definition = JSON.stringify(gated)
    assert.ok(gated.gates.length > 0)
    assert.deepEqual(JSON.parse(validate(definition)).gates, gated.gates)
    const race = new Simulation(definition, 0, 8)
    try {
      const initial = JSON.parse(race.gates())
      assert.deepEqual(
        initial.map(({ point }) => point),
        gated.gates,
      )
      for (let t = 0; t < ticksPerSecond; t++) race.step(0, 0, 0, false, false)
      const updated = JSON.parse(race.gates())
      assert.notDeepEqual(updated, initial)
      assert.deepEqual(updated, JSON.parse(sampleGates(definition, race.tick)))
      assert.deepEqual(updated, JSON.parse(sampleGates(definition, race.tick + 6 * ticksPerSecond)))
      verifyBotFinish(race, circuit.laps)
    } finally {
      race.free()
    }
  })
}

const executable = `spacerace-server${process.platform === 'win32' ? '.exe' : ''}`
const server = ['debug', 'release']
  .map((profile) => fileURLToPath(new URL(`../target/${profile}/${executable}`, import.meta.url)))
  .find((candidate) => existsSync(candidate))

test(
  'Wasm restores a native WebSocket snapshot and predicts a later snapshot exactly',
  {
    skip: !server && 'Build the native server with cargo build --locked --bin spacerace-server',
    timeout: 15_000,
  },
  async (t) => {
    const child = spawn(server, [], {
      env: { ...process.env, BIND_ADDR: '127.0.0.1:0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const output = createInterface({ input: child.stdout })
    t.after(() => {
      output.close()
      child.kill()
    })
    const address = await Promise.race([
      once(output, 'line', { signal: t.signal }).then(([line]) => line.match(/127\.0\.0\.1:\d+/)?.[0]),
      once(child, 'exit', { signal: t.signal }).then(([code]) => {
        throw Error(`Native server exited with code ${code}`)
      }),
    ])
    assert.ok(address, 'The native server announces its loopback address')

    const socket = new WebSocket(`ws://${address}/ws`)
    t.after(() => socket.close())
    const messages = on(socket, 'message', { signal: t.signal, close: ['close'] })
    const receive = async (type, earliestTick = 0) => {
      for (;;) {
        const { value, done } = await messages.next()
        assert.ok(!done, `Socket closed before receiving ${type}`)
        const packet = JSON.parse(value[0].data)
        if (packet.type === 'error') assert.fail(packet.message)
        if (packet.type === type && (packet.tick ?? 0) >= earliestTick) return packet
      }
    }
    await once(socket, 'open', { signal: t.signal })
    const send = (command) => socket.send(JSON.stringify(command))
    send({
      type: 'create',
      player: { name: 'Snapshot Pilot', skin: { hull: 0, pattern: 0, color: '#fff3df', accent: '#ff621e' } },
      track: withGates(circuits[0]),
      public: false,
      bots: 7,
    })
    const lobby = await receive('lobby')
    assert.deepEqual(lobby.track.gates, withGates(circuits[0]).gates)
    const prediction = new Simulation(JSON.stringify(lobby.track), lobby.players.length, lobby.bots)
    t.after(() => prediction.free())
    send({ type: 'start' })
    const initial = await receive('state', 60)
    assert.equal(initial.done, false)
    assert.ok(initial.ships.some((ship) => Math.hypot(ship.vx, ship.vy) > 0))
    prediction.restore(initial.tick, JSON.stringify(initial.ships))
    assert.equal(prediction.tick, initial.tick)
    assert.deepEqual(JSON.parse(prediction.ships()), initial.ships)
    assert.deepEqual(
      JSON.parse(prediction.gates()),
      JSON.parse(sampleGates(JSON.stringify(lobby.track), initial.tick)),
    )

    const later = await receive('state', initial.tick + 90)
    while (prediction.tick < later.tick) prediction.step(0, 0, 0, false, false)
    assert.deepEqual(JSON.parse(prediction.ships()), later.ships)
  },
)

const classicRoutes = {
  starmap: {
    speed: 86,
    points: [
      [142, 365],
      [234, 367],
      [287, 389],
      [389, 394],
      [490, 371],
      [541, 331],
      [572, 270],
      [570, 209],
      [544, 175],
      [524, 151],
      [465, 146],
      [408, 163],
      [366, 208],
      [331, 229],
      [232, 233],
      [182, 219],
      [133, 190],
      [113, 157],
      [114, 129],
      [149, 92],
      [216, 70],
      [304, 55],
      [546, 59],
      [636, 94],
    ],
  },
  aga: {
    speed: 210,
    points: [
      [1080, 1237],
      [1010, 1284],
      [897, 1320],
      [836, 1345],
      [660, 1298],
      [400, 1205],
    ],
  },
  christchurch: {
    speed: 186,
    points: [
      [393, 282],
      [850, 174],
      [1247, 131],
    ],
  },
}

const retreatRoutes = JSON.parse(
  await readFile(new URL('../spacerace-core/tests/fixtures/retreat-routes.json', import.meta.url), 'utf8'),
)

const asset = (name) => new URL(`../web/classic-assets/${name}`, import.meta.url)
const attributes = (tag) =>
  Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]))

async function loadClassicFixture(course) {
  // Read the archived Tiled data independently of the parser compiled into Wasm.
  const [xml] = await Promise.all([
    readFile(asset(`maps/${course.id}.tmx`), 'utf8'),
    access(asset(course.skin)),
    access(asset(course.ship)),
  ])
  const map = attributes(xml.match(/<map\b([^>]+)>/)[1])
  assert.equal(map.orientation, 'orthogonal')
  const properties = Object.fromEntries(
    [...xml.matchAll(/<property\b([^>]+)\/>/g)]
      .map(([, tag]) => attributes(tag))
      .map(({ name, value }) => [name, value]),
  )
  assert.equal(properties.skin, course.skin)
  assert.equal(properties.ship, course.ship)

  const geometry = {
    width: Number(map.width) * Number(map.tilewidth),
    height: Number(map.height) * Number(map.tileheight),
    heading: course.heading,
    gravity: Number(properties.gravity ?? 0),
    walls: [],
  }
  for (const [, tag, body] of xml.matchAll(/<object\b([^<>]*?)(?:\/>|>([\s\S]*?)<\/object>)/g)) {
    const polygon = body?.match(/<polygon\b([^>]+)\/>/)
    if (!polygon) continue
    const object = attributes(tag)
    const points = attributes(polygon[1])
      .points.trim()
      .split(/\s+/)
      .map((pair) => {
        const [x, y] = pair.split(',').map(Number)
        return [Number(object.x) + x, Number(object.y) + y]
      })
    const kind = object.class ?? object.type
    if (kind === 'start' || kind === 'finish') {
      assert.equal(geometry[kind], undefined, `Duplicate ${kind} zone in ${course.name}`)
      geometry[kind] = points
    } else {
      geometry.walls.push(points)
    }
  }
  assert.ok(geometry.start && geometry.finish && geometry.walls.length)
  return geometry
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

function verifyRetreatSprint(race, points) {
  let state = JSON.parse(race.state())
  for (const [x, y] of points) {
    const distance = () => Math.hypot(x - state.x, y - state.y)
    for (let tick = 0; tick < 8 * ticksPerSecond && !state.finished && distance() >= 2.5; tick++) {
      const bearing = Math.atan2(y - state.y, x - state.x) - state.angle
      const error = Math.atan2(Math.sin(bearing), Math.cos(bearing))
      const speed = Math.hypot(state.vx, state.vy)
      const targetSpeed = Math.min(distance() * 2.5, 175)
      const throttle = Math.abs(error) < 0.22 ? clamp((targetSpeed - speed) * 0.03, -1, 1) : -1
      race.step(clamp(error * 12, -1, 1), throttle, false)
      state = JSON.parse(race.state())
      assert.ok(!state.collision, `Pilot collided approaching (${x}, ${y}) at tick ${state.tick}`)
    }
    assert.ok(state.finished || distance() < 2.5, `Pilot missed (${x}, ${y}) at tick ${state.tick}`)
  }
  assert.ok(state.finished)
  assert.ok(state.tick > ticksPerSecond)
}

for (const course of courses) {
  test(`the archived ${course.name} TMX course fits a real Wasm sprint`, async () => {
    const source = await loadClassicFixture(course)
    const geometry = JSON.parse(classicMap(course.id))
    const toFloat32 = (_, v) => (typeof v === 'number' ? Math.fround(v) : v)
    assert.deepEqual(
      JSON.parse(JSON.stringify(geometry, toFloat32)),
      JSON.parse(JSON.stringify(source, toFloat32)),
    )
    const race = new ClassicSimulation(classicMap(course.id))
    try {
      if (retreatRoutes[course.id]) {
        verifyRetreatSprint(race, retreatRoutes[course.id])
        return
      }
      const { speed, points } = classicRoutes[course.id]
      let state = JSON.parse(race.state())
      let waypoint = 0
      while (!state.finished && state.tick < 45 * ticksPerSecond) {
        let [x, y] = points[waypoint]
        if (Math.hypot(x - state.x, y - state.y) < 12 && waypoint < points.length - 1) {
          ;[x, y] = points[++waypoint]
        }
        const distance = Math.hypot(x - state.x, y - state.y)
        const targetSpeed = Math.min(speed, 18 + distance * 3)
        const ax = (((x - state.x) / distance) * targetSpeed - state.vx) * 4 + state.vx * 0.75
        const ay =
          (((y - state.y) / distance) * targetSpeed - state.vy) * 4 + state.vy * 0.75 - geometry.gravity * 23
        const bearing = Math.atan2(ay, ax) - state.angle
        const error = Math.atan2(Math.sin(bearing), Math.cos(bearing))
        const throttle = (Math.hypot(ax, ay) * Math.cos(error)) / 650
        race.step(clamp(error * 4, -1, 1), clamp(throttle, 0, 1), false)
        state = JSON.parse(race.state())
      }
      assert.ok(state.finished, `Pilot stopped at waypoint ${waypoint + 1} after ${state.tick} ticks`)
      assert.ok(state.tick > ticksPerSecond)
    } finally {
      race.free()
    }
  })
}

test('Classic only accepts registered maps and restores validated online snapshots', () => {
  assert.throws(() => classicMap('unknown'), /course/i)
  const map = classicMap('starmap')
  const reference = new ClassicSimulation(map)
  const predicted = new ClassicSimulation(map)
  try {
    for (let i = 0; i < 50; i++) reference.step(0.1, 1, true)
    const state = JSON.parse(reference.state())
    predicted.restore(JSON.stringify({ ...state, retired: false }))
    assert.equal(predicted.state(), reference.state())
    assert.throws(() => predicted.restore(JSON.stringify({ ...state, radius: 1 })))
    assert.throws(() => predicted.restore(JSON.stringify({ ...state, energy: 5 })))
    assert.throws(() => predicted.restore(JSON.stringify({ ...state, x: -80 })))
    for (let i = 0; i < 25; i++) {
      predicted.step(-0.1, 0.6, false)
      reference.step(-0.1, 0.6, false)
    }
    assert.equal(predicted.state(), reference.state())
  } finally {
    reference.free()
    predicted.free()
  }
})

for (const map of arenas) {
  test(`all six arena pilots bank cargo on ${map.name} before the clock expires`, () => {
    const canonical = validateArena(JSON.stringify(map))
    const game = new ArenaSimulation(canonical)
    try {
      const initial = JSON.parse(game.state())
      game.advance('[]', ticksPerSecond)
      assert.notDeepEqual(JSON.parse(game.state()).walls, initial.walls)
      for (let second = 1; second < map.seconds; second++) game.advance('[]', ticksPerSecond)

      const result = JSON.parse(game.state())
      assert.equal(game.tick, map.seconds * ticksPerSecond)
      assert.equal(result.ships.length, 6)
      const scores = [0, 0]
      for (const [index, ship] of result.ships.entries()) {
        assert.ok(ship.banked > 0, `Pilot in slot ${index} did not bank cargo`)
        assert.ok(ship.x >= 0 && ship.x <= map.width && ship.y >= 0 && ship.y <= map.height)
        scores[index % 2] += ship.banked
      }
      assert.deepEqual(result.scores, scores)
      game.advance('[]', ticksPerSecond)
      assert.deepEqual(JSON.parse(game.state()), result)
    } finally {
      game.free()
    }
  })
}

test('arena Wasm resumes mixed manual, tactical and bot controls from a serialized snapshot', () => {
  const canonical = validateArena(JSON.stringify(arenas[0]))
  const reference = new ArenaSimulation(canonical)
  const resumed = new ArenaSimulation(canonical)
  try {
    const initialOrders = JSON.stringify([
      { target: 3, boost: true },
      null,
      { turn: -0.25, throttle: 0.75, boost: false, reset: false },
    ])
    for (let i = 0; i < 5; i++) reference.advance(initialOrders, ticksPerSecond)
    resumed.restore(JSON.stringify(JSON.parse(reference.state())))
    assert.equal(resumed.tick, reference.tick)

    const returnOrders = JSON.stringify([
      { target: -1, boost: true },
      { target: 5, boost: false },
    ])
    for (let i = 0; i < 4; i++) {
      reference.advance(returnOrders, ticksPerSecond)
      resumed.advance(returnOrders, ticksPerSecond)
      assert.deepEqual(JSON.parse(resumed.state()), JSON.parse(reference.state()))
    }
    assert.throws(() => resumed.advance('[{"target":999,"boost":true}]', 1), /target/i)
  } finally {
    resumed.free()
    reference.free()
  }
})
