import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { captains } from '../web/arena/captains.js'
import { replayRound, Round, validateFleet } from '../web/arena/competition.js'
import { freezeArena } from '../web/arena/frozen.js'
import { arenas } from '../web/arena/maps.js'
import { initSync } from '../web/pkg/engine.js'

const read = (path) => readFileSync(new URL(path, import.meta.url))
initSync({ module: read('../web/pkg/engine_bg.wasm') })

test('freezing preserves exact tick-zero geometry and cannot mutate an official arena', () => {
  const untouched = structuredClone(arenas)
  const hold = Array.from({ length: 2 }, () =>
    Array.from({ length: 3 }, () => ({ target: -1, boost: false })),
  )
  let sawPhaseOffset = false
  for (const map of arenas) {
    const frozen = freezeArena(map)
    const live = new Round(map)
    const fixed = new Round(frozen)
    try {
      const start = live.observe()
      assert.deepEqual(fixed.observe(), start)
      assert.notEqual(frozen.bases, map.bases)
      assert.notEqual(frozen.nodes, map.nodes)
      assert.deepEqual(
        frozen.walls,
        live.map.walls.map((wall, index) => ({ ...wall, ...start.walls[index], travel: [0, 0] })),
      )
      if (
        map.walls.some(
          (wall, index) => wall.phase > 0 && wall.a.some((x, i) => x !== start.walls[index].a[i]),
        )
      )
        sawPhaseOffset = true
      for (const tick of [60, 120]) {
        assert.notDeepEqual(live.step(hold).walls, start.walls)
        const state = fixed.step(hold)
        assert.equal(state.tick, tick)
        assert.deepEqual(state.walls, start.walls)
      }
    } finally {
      live.free()
      fixed.free()
    }
  }
  assert.ok(sawPhaseOffset)
  assert.deepEqual(arenas, untouched)
})

test('every frozen round pairs with the official Cup and replays fresh captain decisions', () => {
  const official = JSON.parse(read('../web/arena/results.json'))
  const frozen = JSON.parse(read('../web/arena/frozen.json'))
  assert.equal(frozen.version, official.version)
  assert.equal(frozen.mode, 'frozen')
  assert.deepEqual(frozen.arenas, official.arenas.map(freezeArena))
  assert.deepEqual(
    frozen.matches.map(({ teams }) => teams),
    official.matches.map(({ teams }) => teams),
  )
  let count = 0
  let changed = 0
  for (const [index, match] of frozen.matches.entries()) {
    const baseline = official.matches[index]
    const crews = match.teams.map((id) => captains.find((captain) => captain.id === id))
    const totals = [0, 0]
    assert.deepEqual(
      match.rounds.map(({ arena, swap }) => [arena, swap]),
      baseline.rounds.map(({ arena, swap }) => [arena, swap]),
    )
    for (const [roundIndex, round] of match.rounds.entries()) {
      const map = frozen.arenas[round.arena]
      const { frames } = replayRound(map, round, round.swap)
      assert.equal(frames.at(-1).tick, map.seconds * 60)
      assert.deepEqual(frames.at(-1).scores, round.scores)
      for (const [second, decisions] of round.decisions.entries()) {
        for (const team of [0, 1]) {
          const state = frames[second * 10]
          const fresh = crews[team ^ round.swap].command(structuredClone({ team, map, state }))
          assert.deepEqual(decisions[team], validateFleet(fresh, map))
        }
      }
      for (const team of [0, 1]) totals[team ^ round.swap] += round.scores[team]
      if (JSON.stringify(round.decisions) !== JSON.stringify(baseline.rounds[roundIndex].decisions)) changed++
      count++
    }
    assert.deepEqual(match.score, totals)
  }
  assert.equal(count, 24)
  assert.ok(changed > 0)
})
