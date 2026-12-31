import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compareMotion, orderDifference } from '../web/league/motion-stats.js'
import { initSync } from '../web/pkg/engine.js'
import { replayRound } from '../web/arena/competition.js'
import { freezeArena } from '../web/arena/frozen.js'
import { pack, replayBids, verifyEvent } from '../web/blood/event.js'
import { captain } from '../web/blood/runtime.js'
import { sampleArena } from '../web/league/arena-viewer.js'

const read = (name) => readFileSync(new URL('../web/' + name, import.meta.url))
const cup = JSON.parse(read('arena/results.json'))
const frozen = JSON.parse(read('arena/frozen.json'))
const blood = JSON.parse(read('blood/results.json'))
const bloodFrozen = JSON.parse(read('blood/frozen.json'))
initSync({ module: read('pkg/engine_bg.wasm') })

test('paired analysis separates reversals and draws and accounts for starting-station swaps', () => {
  const { pairs, totals, ties, flips, featured } = compareMotion(cup, frozen)
  assert.equal(new Set(pairs.map((p) => p.route)).size, 24)
  assert.equal(ties, 5)
  assert.equal(flips, 10)
  assert.deepEqual(
    [...totals],
    [
      ['astra', [1011, 1087]],
      ['sol', [1076, 1135]],
      ['terra', [1051, 1122]],
    ],
  )
  assert.deepEqual(pairs[1].scores, [
    [53, 58],
    [61, 57],
  ])
  assert.equal(pairs[0].tieChanged, true)
  assert.equal(pairs[0].flipped, false)
  assert.equal(featured.route, '#motion/astra/sol/6')
  assert.deepEqual(featured.scores, [
    [73, 71],
    [68, 81],
  ])
  assert.equal(featured.swing, 15)
})

test('first changed order and maximum distance use the selected ship at equal times', () => {
  const { featured } = compareMotion(cup, frozen)
  const rounds = [cup, frozen].map((data, i) =>
    replayRound(data.arenas[featured.arena], featured.rounds[i], featured.swap),
  )
  const { first, when, gap } = orderDifference(rounds, 0)
  assert.equal(first, 240)
  assert.equal(when, 4896)
  assert.equal((gap / 1000).toFixed(2), '6.58')
  assert.deepEqual(orderDifference([rounds[0], rounds[0]], 5), { first: null, when: 0, gap: 0 })
  const targets = rounds.map((round) => sampleArena(round, when).sceneState.ships[0].target)
  assert.deepEqual(targets, [12, 4])
  for (const round of rounds) {
    const last = round.frames.at(-1)
    assert.deepEqual(sampleArena(round, last.tick).sceneState.scores, last.scores)
    const snap = structuredClone(round.frames[40])
    const halfway = sampleArena(round, 243)
    assert.equal(halfway.sceneState.tick, 243)
    assert.equal(halfway.sceneState.ships[0].target, round.decisions[4][0][0].target)
    assert.deepEqual(round.frames[40], snap)
  }
})

test('unpaired matches and different schedules cannot produce a comparison', () => {
  const mismatched = structuredClone(frozen)
  mismatched.matches[0].teams.reverse()
  assert.throws(() => compareMotion(cup, mismatched), /captains/)
  mismatched.matches[0].teams.reverse()
  mismatched.matches[0].rounds[0].swap = 1
  assert.throws(() => compareMotion(cup, mismatched), /starting stations/)
  mismatched.matches.pop()
  assert.throws(() => compareMotion(cup, mismatched), /tournaments/)
})

test('the Blood Cup pairs compact rounds separately from Season 01 and preserves team totals', () => {
  assert.equal(verifyEvent(blood), blood.matches)
  assert.equal(verifyEvent(bloodFrozen, blood.arenas.map(freezeArena)), bloodFrozen.matches)
  const comparison = compareMotion(blood, bloodFrozen)
  assert.equal(comparison.routePrefix, '#blood-motion')
  const legacy = new Set(compareMotion(cup, frozen).pairs.map(({ route }) => route))
  const routes = new Set(comparison.pairs.map(({ route }) => route))
  assert.equal(routes.size, blood.matches.length * blood.arenas.length * 2)
  assert.ok([...routes].every((route) => !legacy.has(route)))
  assert.ok(routes.has(comparison.featured.route))
  for (const [id, points] of comparison.totals) {
    const actual = [blood, bloodFrozen].map((event) =>
      event.matches.reduce((sum, match) => {
        const team = match.teams.indexOf(id)
        return team < 0
          ? sum
          : sum + match.rounds.reduce((subtotal, { scores, swap }) => subtotal + scores[team ^ swap], 0)
      }, 0),
    )
    assert.deepEqual(points, actual)
  }
})

test('the moving and frozen Blood runs replay with fresh compiled orders on both stations', () => {
  const { pairs } = compareMotion(blood, bloodFrozen)
  const pair = pairs.find(
    ({ swap, rounds: [moving, fixed] }) =>
      swap === 1 && moving.orders.some((order, index) => order !== fixed.orders[index]),
  )
  assert.ok(pair)
  const teams = pair.teams.map((id) => captain(read(`blood/${id}.wasm`)))
  const rounds = [blood, bloodFrozen].map((event, index) =>
    replayBids(pair.rounds[index], teams, event.arenas[pair.arena]),
  )
  for (const [index, round] of rounds.entries()) {
    assert.deepEqual(pack(round.decisions), pair.rounds[index].orders)
    assert.deepEqual(round.frames.at(-1).scores.toReversed(), pair.scores[index])
  }
  assert.equal(rounds[0].frames.length, rounds[1].frames.length)
  assert.ok([0, 1, 2, 3, 4, 5].some((slot) => orderDifference(rounds, slot).first !== null))
})

test('Blood motion rejects a different edition or incompatible clocks and compact orders', () => {
  assert.throws(() => compareMotion(blood, frozen), /tournaments/)
  assert.throws(() => compareMotion(cup, bloodFrozen), /tournaments/)
  const altered = structuredClone(bloodFrozen)
  const originalModel = altered.models[0][1]
  altered.models[0][1] += ' altered'
  assert.throws(() => compareMotion(blood, altered), /tournaments/)
  altered.models[0][1] = originalModel
  altered.arenas[0].seconds++
  assert.throws(() => compareMotion(blood, altered), /clock/)
  altered.arenas[0].seconds--
  altered.matches[0].rounds[0].orders.pop()
  assert.throws(() => compareMotion(blood, altered), /clock/)
})
