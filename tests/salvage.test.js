import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { initEngine } from '../scripts/duel.mjs'

const execute = promisify(execFile)
const engine = new URL('../web/pkg/engine_bg.wasm', import.meta.url)
const root = new URL('../', import.meta.url)

async function scratch(t) {
  const path = await mkdtemp(join(tmpdir(), 'spaceracers-salvage-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

function salvage(args) {
  return execute(process.execPath, ['scripts/salvage.mjs', ...args], { cwd: root, timeout: 25_000 })
}

test(
  'Salvage CLI pairs a local pilot with a locked entrant and records both base orders',
  { skip: !existsSync(engine) },
  async (t) => {
    const output = join(await scratch(t), 'salvage.json')
    const { stdout } = await salvage([
      '--map',
      '1',
      '--timeout',
      '1500',
      '--output',
      output,
      '["./examples/salvage-coach.mjs"]',
      'astra',
    ])
    const summary = JSON.parse(stdout)
    const text = await readFile(output, 'utf8')
    const transcript = JSON.parse(text)
    assert.deepEqual(Object.keys(transcript).sort(), ['map', 'mode', 'rounds', 'teams', 'version'])
    assert.equal(transcript.version, 1)
    assert.equal(transcript.mode, 'salvage')
    assert.deepEqual(summary.teams, transcript.teams)
    assert.deepEqual(
      transcript.rounds.map((round) => round.swap),
      [0, 1],
    )

    await initEngine()
    const [{ Round, replaySalvage }, { captains }] = await Promise.all([
      import('../web/arena/competition.js'),
      import('../web/arena/captains.js'),
    ])
    const replay = replaySalvage(text)
    const captain = captains.find(({ id }) => id === 'astra')
    assert.equal(summary.teams[1], captain.name)
    const totals = [0, 0]
    for (const { swap, scores, decisions } of transcript.rounds) {
      assert.equal(decisions.length, transcript.map.seconds)
      const round = new Round(transcript.map)
      try {
        const team = (1 + swap) % 2
        const expected = captain.command({ team, map: round.map, state: round.observe() })
        assert.deepEqual(decisions[0][team], expected, 'Locked entrant must command the correct station')
      } finally {
        round.free()
      }
      assert.deepEqual(replay.rounds[swap].frames.at(-1).scores, scores)
      for (const team of [0, 1]) totals[(team + swap) % 2] += scores[team]
    }
    assert.deepEqual(summary.scores, totals)
    assert.ok(totals.some((score) => score > 0))
  },
)

test(
  'Salvage CLI rejects invalid map numbers and invalid pilot targets',
  { skip: !existsSync(engine) },
  async (t) => {
    await assert.rejects(salvage(['--map', '5', 'sol', 'terra']), /Map must be an integer from 1 to 4/)
    const path = await scratch(t)
    const pilot = join(path, 'invalid.mjs')
    const output = join(path, 'invalid.json')
    await writeFile(
      pilot,
      `import { createInterface } from 'node:readline';
    for await (const line of createInterface({ input: process.stdin })) {
      console.log(JSON.stringify(Array.from({ length: 3 }, () => ({ target: -2, boost: false }))));
    }
  `,
    )
    await assert.rejects(
      salvage(['--map', '1', '--timeout', '1500', '--output', output, 'sol', pilot]),
      /Invalid target or boost/,
    )
    assert.equal(existsSync(output), false)
  },
)
