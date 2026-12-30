import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parseModel } from '../scripts/fleet-model.mjs'
import { initEngine } from '../scripts/duel.mjs'
import { playMatch } from '../scripts/command.mjs'
import { dispatch, checkPlan } from '../web/arena/command.js'
import { replaySalvage } from '../web/arena/competition.js'
import { arenas } from '../web/arena/maps.js'

await initEngine()
const raw = await readFile(new URL('../web/arena/command.json', import.meta.url), 'utf8')
const recording = JSON.parse(raw)
const plan = () => structuredClone(recording.rounds[0].briefings[0].plans[0])

test('model CLI defaults to an offline preview and rejects insufficient budgets before launch', () => {
  const args = ['scripts/command.mjs', 'codex:gpt-6.3-astra', 'claude:opus']
  const options = { encoding: 'utf8', stdio: 'pipe', env: { PATH: '' } }
  assert.match(execFileSync(process.execPath, args, options), /12 total CLI calls[\s\S]*No models called/)
  assert.throws(
    () => execFileSync(process.execPath, [...args, '--max-calls', '11', '--output', 'unused.json'], options),
    /covering both rounds/,
  )
  assert.throws(() => parseModel('codex:gpt-6 --another-flag'))
  assert.throws(() => parseModel('other:echo'))
  assert.deepEqual(parseModel('claude:opus'), { provider: 'claude', model: 'opus' })
})

test('queues advance once per pickup and carrying ships bank before starting a fresh route', () => {
  const a = plan()
  a.ships[0] = { route: [3, 6, 7], boost: false }
  const state = { ships: Array.from({ length: 6 }, () => ({ cargo: 0 })) }
  state.ships[0].cargo = 2
  const next = dispatch(arenas[0], state, [a, plan()])
  const issued = (cargo) => {
    state.ships[0].cargo = cargo
    return next(state)[0][0]
  }
  assert.deepEqual(issued(2), { target: -1, boost: false })
  assert.deepEqual(issued(0), { target: 2, boost: false })
  assert.equal(issued(3).target, -1)
  assert.equal(issued(3).target, -1)
  assert.equal(issued(0).target, 5)
  issued(5)
  assert.equal(issued(0).target, 6)
  issued(4)
  assert.equal(issued(0).target, 2)
  a.ships[2].route[1] = 0
  assert.throws(() => checkPlan(a, arenas[0]), /signal/)
})

test('all twelve model decisions reproduce both physical stations and final scores without a provider', async () => {
  const snapshots = []
  const replay = await playMatch(arenas[0], recording.teams, 30, ({ swap, side, spec, second, input }) => {
    assert.equal(spec, recording.teams[swap ^ side])
    const obs = JSON.parse(input.trimEnd().split('\n').at(-1))
    assert.equal(obs.elapsed, second)
    assert.equal(obs.remaining, 90 - second)
    assert.equal(obs.planningWindow, 30)
    assert.deepEqual(obs.home, arenas[0].bases[side])
    if (!side) snapshots.push(obs)
    else {
      const other = snapshots.at(-1)
      assert.deepEqual(other.rivals, obs.ships)
      assert.equal(other.rivalScore, obs.score)
      assert.deepEqual(other.signals, obs.signals)
      assert.deepEqual(other.walls, obs.walls)
    }
    return recording.rounds[swap].briefings[second / 30].plans[side]
  })
  assert.equal(snapshots.length, 6)
  assert.deepEqual(replay, recording)
  const { rounds } = replaySalvage(raw)
  assert.deepEqual(
    rounds.map((r) => r.scores),
    [
      [49, 45],
      [51, 49],
    ],
  )
  assert.deepEqual(
    [0, 1].map((i) => rounds[0].scores[i] + rounds[1].scores[i ^ 1]),
    [98, 96],
  )
})

test('the viewer refuses inconsistent route queues, target choices and briefing times', () => {
  for (const change of [
    (r) => (r.briefings[0].plans[0].ships[0].route[0] = 2),
    (r) => (r.briefings[0].plans[0].radio = ''),
    (r) => r.briefings[1].tick++,
    (r) => r.briefings.push(r.briefings[0]),
  ]) {
    const data = structuredClone(recording)
    change(data.rounds[0])
    assert.throws(() => replaySalvage(JSON.stringify(data)), /fleet plan|recorded orders|command log/i)
  }
})
