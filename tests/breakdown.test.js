import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { initSync } from '../web/pkg/engine.js'
import { playRound } from '../web/arena/competition.js'
import { arenas } from '../web/arena/maps.js'
import { captains } from '../web/arena/captains.js'
import { breakdown, stats, turningPoint } from '../web/league/breakdown.js'

initSync({ module: await readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })
const ships = (values = {}) =>
  Array.from({ length: 6 }, (_, slot) => ({ banked: 0, cargo: 0, ...values[slot] }))
const fleet = (targets) => targets.map((target) => ({ target, boost: false }))
const frame = (tick, values) => ({ tick, ships: ships(values) })
const fixture = (swap = 0) => ({
  swap,
  scores: [5, 4],
  frames: [
    frame(0),
    frame(6, { 0: { banked: 2 }, 1: { banked: 4 } }),
    frame(12, { 0: { banked: 5, cargo: 1 }, 1: { banked: 4, cargo: 5 }, 2: { cargo: 3 } }),
  ],
  decisions: [],
})

test('delivery totals, mean core value and outstanding cargo use recorded ship data', () => {
  const result = stats(fixture())
  assert.deepEqual(result[0], {
    team: 0,
    side: 0,
    banked: 5,
    deliveries: 2,
    deliveredValue: 5,
    meanCoreValue: 2.5,
    cargoAtEnd: 4,
    carryingShips: 2,
    signalChanges: 0,
  })
  assert.deepEqual(result[1], {
    team: 1,
    side: 1,
    banked: 4,
    deliveries: 1,
    deliveredValue: 4,
    meanCoreValue: 4,
    cargoAtEnd: 5,
    carryingShips: 1,
    signalChanges: 0,
  })
  const swap = stats(fixture(1))
  assert.deepEqual(
    swap.map((team) => [team.team, team.side, team.banked, team.cargoAtEnd]),
    [
      [0, 1, 4, 5],
      [1, 0, 5, 4],
    ],
  )
})

test('signal switches count only adjacent, direct changes between different signals', () => {
  const round = {
    swap: 0,
    scores: [0, 0],
    frames: [frame(0)],
    decisions: [
      [fleet([0, -1, 2]), fleet([-1, -1, -1])],
      [fleet([1, 3, 2]), fleet([0, 0, 0])],
      [fleet([-1, 4, 1]), fleet([1, 2, 3])],
      [fleet([2, -1, 3]), fleet([-1, -1, -1])],
      [fleet([2, -1, 3]), fleet([4, 5, 6])],
    ],
  }
  round.decisions[1][0][2].boost = true
  const before = structuredClone(round)
  assert.deepEqual(
    stats(round).map((team) => team.signalChanges),
    [4, 3],
  )
  assert.deepEqual(
    stats({ ...round, swap: 1 }).map((team) => team.signalChanges),
    [3, 4],
  )
  assert.deepEqual(round, before, 'Analysis does not mutate the replay')
})

test('no deliveries has no invented mean, even with cargo still aboard', () => {
  const round = { swap: 0, scores: [0, 0], frames: [frame(0, { 0: { cargo: 5 } })], decisions: [] }
  const result = stats(round)
  assert.equal(result[0].meanCoreValue, null)
  assert.equal(result[0].cargoAtEnd, 5)
  assert.equal(result[0].deliveries, 0)
  const html = breakdown(round, [
    { label: 'A', color: '#ff7435' },
    { label: 'B', color: '#45d6f5' },
  ])
  assert.match(html, /No deliveries/)
  assert.doesNotMatch(html, /NaN|Infinity/)
})

test('missing, sparse or inconsistent delivery evidence is rejected', () => {
  assert.throws(() => stats({ ...fixture(), frames: [] }), /complete/)
  assert.throws(() => stats({ ...fixture(), scores: [6, 4] }), /scores differ/)
  const sparse = fixture()
  sparse.frames[1].tick = 60
  sparse.frames[2].tick = 120
  assert.throws(() => stats(sparse), /full replay frames/)
  const reset = fixture()
  reset.frames[2].ships[0].banked = 1
  assert.throws(() => stats(reset), /cannot decrease/)
  const partial = fixture()
  partial.frames.shift()
  assert.throws(() => stats(partial), /before the first delivery/)
})

test('HTML escapes submitted captain names and prevents CSS injection through colors', () => {
  const html = breakdown(fixture(), [
    { label: '<img src=x onerror="bad()">', color: '#abc; background:url(evil)' },
    { name: 'B & "crew"', color: '#45d6f5' },
  ])
  assert.match(html, /&lt;img src=x onerror=&quot;bad\(\)&quot;&gt;/)
  assert.match(html, /B &amp; &quot;crew&quot;/)
  assert.doesNotMatch(html, /<img|url\(evil\)/)
  assert.match(html, /--crew:#ff7435/)
})

test('real WASM rounds agree with cargo transitions and final scores in both starting orders', () => {
  for (const swap of [0, 1]) {
    const round = playRound(arenas[0], captains.slice(0, 2), swap, true)
    const result = stats(round)
    for (const [team, total] of result.entries()) {
      const side = team ^ swap
      const slots = [side, side + 2, side + 4]
      let deliveries = 0
      for (let i = 1; i < round.frames.length; i++)
        for (const slot of slots) {
          const before = round.frames[i - 1].ships[slot],
            after = round.frames[i].ships[slot]
          if (before.cargo > 0 && after.banked > before.banked) deliveries++
        }
      assert.equal(total.banked, round.scores[side])
      assert.equal(total.deliveries, deliveries)
      assert.ok(deliveries > 0)
      assert.equal(total.meanCoreValue, total.banked / deliveries)
      assert.equal(
        total.cargoAtEnd,
        slots.reduce((sum, slot) => sum + round.frames.at(-1).ships[slot].cargo, 0),
      )
      assert.equal(
        total.carryingShips,
        slots.filter((slot) => round.frames.at(-1).ships[slot].cargo > 0).length,
      )
    }
    const html = breakdown(round, captains.slice(0, 2))
    assert.ok(html.indexOf(captains[0].label) < html.indexOf(captains[1].label))
    assert.match(html, /Direct signal-to-signal orders/)
  }
})

test('score highlights follow the final change of leader and group simultaneous deliveries', () => {
  const score = (tick, a, b) => ({ scores: [a, b], ...frame(tick, { 2: { banked: a }, 5: { banked: b } }) })
  const frames = [
    score(0, 0, 0),
    score(6, 0, 2),
    score(12, 3, 2),
    score(18, 5, 5),
    score(24, 6, 8),
    score(30, 7, 8),
  ]
  assert.equal(turningPoint(frames.slice(0, 1)), null)
  assert.deepEqual(turningPoint(frames.slice(0, 3)), { tick: 12, slot: 2, draw: false })
  assert.deepEqual(turningPoint(frames.slice(0, 4)), { tick: 18, slot: 5, draw: true })
  assert.deepEqual(turningPoint(frames), { tick: 24, slot: 5, draw: false })
  assert.deepEqual(turningPoint([...frames, score(36, 8, 8)]), { tick: 36, slot: 2, draw: true })
  assert.equal(turningPoint([score(0, 0, 0), score(6, 1, 1)]), null)
})
