import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  challengeStandings,
  checkChallengeRound,
  replayChallenge,
  verifyChallenge,
} from '../web/blood/challenge.js'
import { entries } from '../web/blood/entries.js'
import { pack } from '../web/blood/event.js'
import { captain } from '../web/blood/runtime.js'
import { initSync } from '../web/pkg/engine.js'

const base = new URL('../web/blood/', import.meta.url)
const read = (name) => readFileSync(new URL(name, base))
initSync({ module: read('../pkg/engine_bg.wasm') })
const data = JSON.parse(read('starter.json'))
const compiled = (name) => captain(read(`${name}.wasm`))

test('the published starter challenge has both variants and a balanced schedule for every entrant', () => {
  assert.equal(verifyChallenge(data), data)
  for (const schedule of [data.moving, data.frozen]) {
    assert.deepEqual(
      schedule.matches.map(({ teams }) => teams[0]),
      entries.map(({ id }) => id),
    )
    for (const match of schedule.matches) {
      assert.equal(match.teams[1], 'challenger')
      assert.equal(match.rounds.length, 2 * schedule.arenas.length)
      assert.deepEqual(
        match.rounds.map(({ arena, swap }) => [arena, swap]),
        schedule.arenas.flatMap((_, arena) => [
          [arena, 0],
          [arena, 1],
        ]),
      )
    }
  }
  const reordered = {
    ...data,
    moving: {
      ...data.moving,
      arenas: data.moving.arenas.map((map) => Object.fromEntries(Object.entries(map).reverse())),
    },
  }
  assert.equal(verifyChallenge(reordered), reordered)
})

test('challenge verification rejects wrong versions, models, arenas, rounds, scores and compact orders', () => {
  const fail = (mutate, message) => {
    const changed = structuredClone(data)
    mutate(changed, changed.moving.matches[0].rounds[0])
    assert.throws(() => verifyChallenge(changed), message)
  }
  fail((d) => {
    d.mode = 'blood'
  }, /recording/)
  fail((d) => {
    d.models.reverse()
  }, /model list/)
  fail((d) => {
    d.moving.arenas[0].seconds++
  }, /moving arenas/)
  fail((d) => {
    d.frozen.arenas[0].walls[0].travel[0] = 1
  }, /frozen arenas/)
  fail((d) => {
    d.frozen.matches.pop()
  }, /frozen schedule/)
  fail((d) => {
    d.moving.matches[0].teams.reverse()
  }, /moving schedule/)
  fail((_, r) => {
    r.arena = 1
  }, /moving schedule/)
  fail((_, r) => {
    r.swap = 1
  }, /moving schedule/)
  fail((_, r) => {
    r.lead = null
  }, /moving schedule/)
  fail((_, r) => {
    r.scores[1] = -1
  }, /scores/)
  fail((_, r) => {
    r.scores[0] = Number.MAX_SAFE_INTEGER
  }, /scores/)
  fail((_, r) => {
    r.orders.pop()
  }, /orders/)
  fail((d, r) => {
    r.orders[0] = (d.moving.arenas[0].nodes.length + 1) * 2
  }, /orders/)
  fail((_, r) => {
    r.orders[0] = 2
    r.orders[1] = 3
  }, /orders/)
})

test('challenge standings rank by official points margin and attribute swapped stations', () => {
  const [a, b] = entries
  const matches = [
    {
      teams: [a.id, 'challenger'],
      rounds: [
        { arena: 0, swap: 0, scores: [11, 15] },
        { arena: 0, swap: 1, scores: [17, 20] },
        { arena: 1, swap: 0, scores: [10, 10] },
      ],
    },
    {
      teams: [b.id, 'challenger'],
      rounds: [
        { arena: 0, swap: 0, scores: [8, 3] },
        { arena: 0, swap: 1, scores: [3, 8] },
        { arena: 1, swap: 0, scores: [6, 10] },
      ],
    },
  ]
  const schedule = { matches }
  assert.deepEqual(challengeStandings(schedule), [
    { id: b.id, match: matches[1], points: 22, against: 16, wins: 2, draws: 0, losses: 1 },
    { id: a.id, match: matches[0], points: 41, against: 42, wins: 1, draws: 1, losses: 1 },
  ])
  assert.deepEqual(
    challengeStandings(schedule, 1).map(({ id, points, against }) => [id, points, against]),
    [
      [a.id, 10, 10],
      [b.id, 6, 10],
    ],
  )
})

test('full and frame-free checks verify compiled bids in real swapped rounds on both map variants', () => {
  for (const schedule of [data.moving, data.frozen]) {
    const match = schedule.matches[0]
    const record = match.rounds.find(({ swap }) => swap === 1)
    const map = schedule.arenas[record.arena]
    const teams = [compiled(match.teams[0]), compiled('starter')]
    const round = replayChallenge(record, teams, map)
    assert.equal(round.swap, 1)
    assert.equal(round.frames.length, 10 * map.seconds + 1)
    assert.equal(round.frames.at(-1).tick, 60 * map.seconds)
    assert.deepEqual(round.frames.at(-1).scores, record.scores)
    assert.deepEqual(pack(round.decisions), record.orders)
    assert.equal(checkChallengeRound(record, teams, map), undefined)
  }
})

test('an import checks the official orders and physics while accepting a metadata-only challenger', () => {
  const schedule = data.moving
  const match = schedule.matches[0]
  const record = match.rounds.find(({ swap }) => swap === 1)
  const map = schedule.arenas[record.arena]
  const official = compiled(match.teams[0])
  const starter = compiled('starter')
  const imported = { label: 'Local challenger' }
  const teams = [official, imported]
  const round = replayChallenge(record, teams, map)

  // Changing boost permission for a parked ship does not change the replayed score.
  function flipParkedShip(station) {
    const frame = round.frames.at(-11)
    const [homeX, homeY] = map.bases[station]
    const slot = frame.ships.findIndex(
      ({ x, y, vx, vy }, slot) =>
        slot % 2 === station &&
        round.decisions.at(-1)[station][slot >> 1].target === -1 &&
        Math.hypot(x - homeX, y - homeY) < 180 &&
        Math.hypot(vx, vy) < 45,
    )
    assert.ok(slot >= 0, 'expected a parked ship at each station')
    const orders = record.orders.slice()
    orders[orders.length - 6 + station * 3 + (slot >> 1)] ^= 1
    return { ...record, orders }
  }

  const changedChallenger = flipParkedShip(1 - record.swap)
  assert.equal(checkChallengeRound(changedChallenger, teams, map), undefined)
  assert.throws(
    () => checkChallengeRound(changedChallenger, [official, starter], map),
    /disagrees.*recorded orders/,
  )
  assert.throws(
    () => checkChallengeRound(flipParkedShip(record.swap), teams, map),
    /disagrees.*recorded orders/,
  )
  assert.throws(
    () => checkChallengeRound({ ...record, scores: [record.scores[0] + 1, record.scores[1]] }, teams, map),
    /score doesn’t match/,
  )
  assert.throws(() => replayChallenge(record, [imported, imported], map), /requires the official captain/)
})
