import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { initSync } from '../web/pkg/engine.js'
import { circuits } from '../web/circuits.js'
import {
  Heat,
  decide,
  runHeat,
  recordedHeat,
  replaySeasonHeat,
  validatePolicy,
} from '../web/league/competition.js'

initSync({ module: await readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })

const clone = (value) => structuredClone(value)
const controller = (changes = {}) => ({
  name: 'Solar squad',
  strategy: 'Hold a steady pace and keep the center lane.',
  ships: Array.from({ length: 3 }, () => ({ pace: 0.8, lane: 0, boost: false, rules: [] })),
  ...changes,
})
const observation = (changes = {}) => ({
  tick: 0,
  ships: Array.from({ length: 6 }, (_, slot) => ({
    team: slot % 2,
    index: Math.floor(slot / 2),
    speed: 200,
    energy: 0.8,
    place: slot + 1,
    lap: 1,
    progress: 0.1,
    offset: 0,
    heading: 0,
    bend100: -0.1,
    bend250: 0.2,
    bend500: -0.3,
    curve: 0.3,
    pad: 99999,
    gap: 99999,
    side: 0,
    ...changes,
  })),
})
const track = () => ({ ...clone(circuits[0]), laps: 1 })

test('policy validation canonicalizes independent data and preserves boundary values', () => {
  const source = controller()
  source.name = '  Solar squad  '
  source.ships[0] = {
    pace: 0,
    lane: -1,
    boost: true,
    rules: [{ if: ['curve', '>', 0.3], set: { pace: 1, lane: 1, boost: false } }],
  }
  const canonical = validatePolicy(source)
  assert.equal(canonical.name, 'Solar squad')
  assert.notEqual(canonical, source)
  canonical.ships[0].rules[0].set.pace = 0.2
  assert.equal(source.ships[0].rules[0].set.pace, 1)
})

test('policy validation rejects malformed or executable-looking declarations', () => {
  const invalid = [
    null,
    [],
    {},
    controller({ name: ' ' }),
    controller({ name: 'x'.repeat(25) }),
    controller({ name: 'Team\tOne' }),
    controller({ strategy: 'x'.repeat(241) }),
    controller({ ships: [] }),
    controller({ ships: Array(3) }),
  ]
  const mutations = [
    (p) => {
      p.extra = true
    },
    (p) => {
      p.ships[0].pace = NaN
    },
    (p) => {
      p.ships[0].pace = Infinity
    },
    (p) => {
      p.ships[0].pace = 1.001
    },
    (p) => {
      p.ships[0].lane = -1.001
    },
    (p) => {
      p.ships[0].boost = 1
    },
    (p) => {
      p.ships[0].reset = false
    },
    (p) => {
      p.ships[0].rules = Array(11).fill({ if: ['curve', '>', 0], set: { pace: 0 } })
    },
    (p) => {
      p.ships[0].rules = [{ if: ['constructor', '>', 0], set: { pace: 0 } }]
    },
    (p) => {
      p.ships[0].rules = [{ if: ['speed', '>=', 0], set: { pace: 0 } }]
    },
    (p) => {
      p.ships[0].rules = [{ if: ['speed', '>', Infinity], set: { pace: 0 } }]
    },
    (p) => {
      p.ships[0].rules = [{ if: ['speed', '>', 0], set: {} }]
    },
    (p) => {
      p.ships[0].rules = [{ if: ['speed', '>', 0], set: { reset: true } }]
    },
    (p) => {
      p.ships[0].rules = [{ if: ['speed', '>', 0], set: { pace: 'fast' } }]
    },
    (p) => {
      p.ships[0].rules = [{ if: ['speed', '>', 0], set: { boost: 'true' } }]
    },
  ]
  for (const mutate of mutations) {
    const p = controller()
    mutate(p)
    invalid.push(p)
  }
  const accessor = controller()
  Object.defineProperty(accessor, 'name', {
    enumerable: true,
    get() {
      throw Error('getter executed')
    },
  })
  invalid.push(accessor)
  for (const value of invalid) assert.throws(() => validatePolicy(value))
})

test('all matching rules apply in order, partial sets preserve values, defaults reset each decision', () => {
  const policy = controller()
  policy.ships[0].rules = [
    { if: ['speed', '>', 100], set: { pace: 0.4, lane: -0.6 } },
    { if: ['energy', '>', 0.5], set: { pace: 0.9, boost: true } },
    { if: ['curve', '>', 0.25], set: { boost: false } },
  ]
  assert.deepEqual(decide(policy, observation(), 0)[0], { pace: 0.9, lane: -0.6, boost: false, reset: false })
  assert.deepEqual(decide(policy, observation({ speed: 100, energy: 0.5, curve: 0.25 }), 0)[0], {
    pace: 0.8,
    lane: 0,
    boost: false,
    reset: false,
  })
  assert.equal(policy.ships[0].pace, 0.8)
})

test('season replays reject a changed order even when all six finishes agree', () => {
  const policies = [controller(), controller()]
  const replay = runHeat(track(), policies, 1, true)
  const record = recordedHeat(replay)
  assert.equal(record.decisions.length, replay.tick / 15)
  assert.deepEqual(record.decisions[0][0], [0.8, 0, 0])
  assert.deepEqual(replay.frames.at(-1).orders, replay.frames.at(-2).orders)
  assert.deepEqual(replaySeasonHeat(track(), policies, record).results, record.results)
  record.decisions[0][0][2] = 1
  assert.throws(() => replaySeasonHeat(track(), policies, record), /recorded orders/)
})

test('every declared sensor is available to strict comparisons and team indices follow observation identity', () => {
  const keys = [
    'speed',
    'energy',
    'place',
    'lap',
    'progress',
    'offset',
    'heading',
    'bend100',
    'bend250',
    'bend500',
    'curve',
    'pad',
    'gap',
    'side',
  ]
  for (const sensor of keys) {
    const policy = controller()
    const obs = observation()
    const value = obs.ships[1][sensor]
    policy.ships[0].rules = [{ if: [sensor, '<', value + 1], set: { lane: 0.7 } }]
    obs.ships.reverse()
    assert.equal(decide(policy, obs, 1)[0].lane, 0.7, sensor)
  }
  assert.throws(() => decide(controller(), observation(), 2), /Team/)
})

test('real WASM heat maps alternate slots and swaps squad sides without changing front-to-back indices', () => {
  for (const swap of [0, 1]) {
    const heat = new Heat(track(), swap)
    try {
      const state = heat.observe()
      assert.equal(state.tick, 0)
      assert.equal(state.ships.length, 6)
      state.ships.forEach((ship, slot) => {
        assert.equal(ship.team, (slot + swap) % 2)
        assert.equal(ship.index, Math.floor(slot / 2))
        for (const key of [
          'speed',
          'energy',
          'place',
          'lap',
          'progress',
          'offset',
          'heading',
          'bend100',
          'bend250',
          'bend500',
          'curve',
          'pad',
          'gap',
          'side',
        ])
          assert.ok(Number.isFinite(ship[key]), key)
        assert.equal(
          ship.curve,
          Math.max(Math.abs(ship.bend100), Math.abs(ship.bend250), Math.abs(ship.bend500)),
        )
      })
      const fast = controller(),
        stopped = controller()
      stopped.ships.forEach((ship) => {
        ship.pace = 0
      })
      const next = heat.step([decide(fast, state, 0), decide(stopped, state, 1)])
      assert.equal(next.tick, 15)
      assert.ok(next.ships.filter((ship) => ship.team === 0).every((ship) => ship.speed > 0))
      assert.ok(next.ships.filter((ship) => ship.team === 1).every((ship) => ship.speed < 1))
    } finally {
      heat.free()
      heat.free()
    }
    assert.throws(() => heat.observe(), /freed/)
  }
})

test('rival sensors use the nearest opponent ahead, including equal distance, and defined missing values', () => {
  const t = track()
  t.boosts = []
  const heat = new Heat(t)
  try {
    const raw = JSON.parse(heat.sim.ships())
    ;[0, 300, 900, 50, 100, 600].forEach((distance, i) => {
      raw[i].course_distance = distance
    })
    heat.sim.restore(0, JSON.stringify(raw))
    const state = heat.observe()
    assert.equal(state.ships[0].gap, 50)
    assert.equal(state.ships[0].rival, 3)
    assert.equal(state.ships[0].side, state.ships[3].offset)
    assert.equal(state.ships[2].gap, 99999)
    assert.equal(state.ships[2].side, 0)
    assert.equal(state.ships[2].pad, 99999)
    raw[1].course_distance = 0
    heat.sim.restore(0, JSON.stringify(raw))
    assert.equal(heat.observe().ships[0].gap, 0)
  } finally {
    heat.free()
  }
})

test('invalid orders are rejected before simulation advances', () => {
  const heat = new Heat(track())
  try {
    const state = heat.observe()
    const orders = [decide(controller(), state, 0), decide(controller(), state, 1)]
    orders[1][2].pace = 2
    assert.throws(() => heat.step(orders), /pace/)
    assert.equal(heat.observe().tick, 0)
    assert.throws(() => heat.step([]), /two teams/)
  } finally {
    heat.free()
  }
})

test('DNF deadline is three minutes and finishers receive place points in original slot order', () => {
  const heat = new Heat(track(), 1)
  try {
    const raw = JSON.parse(heat.sim.ships())
    const places = [3, 1, 6, 2, 5, 4]
    raw.forEach((ship, i) => {
      ship.place = places[i]
      ship.finished = i === 2 ? null : 500 + i
      ship.next_checkpoint = i === 2 ? 1 : 13
    })
    heat.sim.restore(10800, JSON.stringify(raw))
    assert.equal(heat.done, true)
    const result = heat.results()
    assert.deepEqual(
      result.map((ship) => ship.points),
      [4, 10, 0, 6, 2, 3],
    )
    assert.deepEqual(
      result.map((ship) => [ship.team, ship.index]),
      [
        [1, 0],
        [0, 0],
        [1, 1],
        [0, 1],
        [1, 2],
        [0, 2],
      ],
    )
    const state = heat.observe()
    heat.step([decide(controller(), state, 0), decide(controller(), state, 1)])
    assert.equal(heat.observe().tick, 10800)
  } finally {
    heat.free()
  }
})

test('runHeat produces deterministic race results and an optional complete spectator timeline', () => {
  const slow = controller({ name: 'Stopped squad' })
  slow.ships.forEach((ship) => {
    ship.pace = 0
  })
  const policies = [slow, controller()]
  const first = runHeat(track(), policies, 0, true)
  assert.equal(first.frames[0].tick, 0)
  assert.equal(first.frames.at(-1).tick, first.tick)
  assert.ok(first.tick <= 10800)
  assert.equal(first.frames.length, first.tick / 15 + 1)
  first.frames.forEach((frame, i) => {
    assert.equal(frame.tick, i * 15)
    assert.equal(frame.ships.length, 6)
    assert.deepEqual(
      frame.orders.map((team) => team.length),
      [3, 3],
    )
  })
  assert.ok(
    first.results
      .filter((ship) => ship.team === 0)
      .every((ship) => ship.finished === null && ship.points === 0),
  )
  assert.ok(first.results.some((ship) => ship.team === 1 && ship.finished !== null && ship.points > 0))
  const repeat = runHeat(track(), policies, 0, false)
  assert.deepEqual(repeat.results, first.results)
  assert.equal(repeat.tick, first.tick)
  assert.deepEqual(repeat.frames, [])
})
