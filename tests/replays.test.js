import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { circuits } from '../web/circuits.js'
import { initSync } from '../web/pkg/engine.js'
import { MAX_REPLAY_BYTES, practiceDuel, replayDuel } from '../web/league/replays.js'

const execute = promisify(execFile)
const policy = (name, pace) => ({
  name,
  strategy: 'Stay centered with a steady pace.',
  ships: Array.from({ length: 3 }, () => ({ pace, lane: 0, boost: false, rules: [] })),
})
let scratch
let transcript
let content

before(async () => {
  initSync({ module: await readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })
  scratch = await mkdtemp(join(tmpdir(), 'spaceracers-replay-'))
  const squad = join(scratch, 'policy.json')
  const output = join(scratch, 'duel.json')
  await writeFile(squad, JSON.stringify(policy('Steady squad', 0.83)))
  await execute(
    process.execPath,
    [
      'scripts/duel.mjs',
      '--track',
      '2',
      '--output',
      output,
      '--timeout',
      '1500',
      'examples/coach.mjs',
      squad,
    ],
    { cwd: new URL('../', import.meta.url), timeout: 25000 },
  )
  content = await readFile(output, 'utf8')
  transcript = JSON.parse(content)
})

after(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true })
})

test('replays a real CLI transcript with verified standings and complete frames', () => {
  const duel = replayDuel(content)
  assert.equal(duel.track.name, transcript.track.name)
  assert.deepEqual(duel.teams, transcript.teams)
  for (const [index, heat] of duel.heats.entries()) {
    const recorded = transcript.heats[index]
    assert.equal(heat.swap, index)
    assert.equal(heat.tick, recorded.finishTick)
    assert.deepEqual(heat.results, recorded.results)
    assert.equal(heat.frames.length, 1 + heat.tick / 15)
    assert.equal(heat.frames[0].tick, 0)
    assert.equal(heat.frames.at(-1).tick, heat.tick)
    assert.equal(heat.frames[0].ships[0].team, index)
    assert.deepEqual(heat.frames[3].orders, recorded.decisions[3].orders)
    assert.deepEqual(heat.frames.at(-1).orders, recorded.decisions.at(-1).orders)
  }
})

test('rejects oversized and malformed replay files', () => {
  assert.throws(() => replayDuel(' '.repeat(MAX_REPLAY_BYTES + 1)), /2 MiB/)
  assert.throws(() => replayDuel('{'), /valid JSON/)
  assert.throws(() => replayDuel('{}'), /header/)
  const cases = [
    (value) => {
      value.teams[0].name = 'X'.repeat(65)
    },
    (value) => {
      value.track.laps = 2
    },
    (value) => {
      value.heats.reverse()
    },
    (value) => {
      value.heats[0].decisions[1].tick = 0
    },
    (value) => {
      value.heats[0].decisions[0].orders[1][0].pace = 2
    },
    (value) => {
      delete value.heats[0].decisions[0].orders[1][0].reset
    },
  ]
  for (const mutate of cases) {
    const modified = structuredClone(transcript)
    mutate(modified)
    assert.throws(() => replayDuel(JSON.stringify(modified)))
  }
})

test('rejects shortened heats and falsified results', () => {
  const cases = [
    [
      (value) => {
        value.heats[0].decisions.pop()
        value.heats[0].finishTick -= 15
      },
      /did not finish/,
    ],
    [
      (value) => {
        value.heats[0].results[0].finished = 15
      },
      /Results do not match/,
    ],
    [
      (value) => {
        value.teams[0].points = (value.teams[0].points + 1) % 41
      },
      /Overall result/,
    ],
    [
      (value) => {
        value.winner = value.winner === 0 ? 1 : 0
      },
      /Overall result/,
    ],
  ]
  for (const [mutate, expected] of cases) {
    const modified = structuredClone(transcript)
    mutate(modified)
    assert.throws(() => replayDuel(JSON.stringify(modified)), expected)
  }
})

test('practice validates two policies and runs both grid positions on one lap', () => {
  assert.throws(() => practiceDuel(circuits[0], []), /exactly two/)
  assert.throws(() => practiceDuel(circuits[0], [policy('Fast', 2), policy('Slow', 0.7)]), /pace/)
  const teams = [policy('Moving', 0.95), policy('Stopped', 0)]
  assert.throws(() => practiceDuel({ ...circuits[0], width: -1 }, teams), /width/)
  const practice = practiceDuel(circuits[0], teams)
  assert.equal(practice.track.laps, 1)
  assert.equal(circuits[0].laps, 3)
  assert.deepEqual(
    practice.heats.map((heat) => heat.frames[0].ships.slice(0, 2).map((ship) => ship.team)),
    [
      [0, 1],
      [1, 0],
    ],
  )
  assert.equal(practice.teams[0].name, 'Moving')
  assert.ok(practice.teams[0].points > 0)
  assert.equal(practice.teams[1].points, 0)
  for (const heat of practice.heats) {
    assert.equal(heat.frames.at(-1).tick, heat.tick)
    assert.ok(heat.frames.at(-1).orders.every((orders) => orders.length === 3))
  }
})
