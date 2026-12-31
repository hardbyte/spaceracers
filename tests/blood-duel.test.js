import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { initEngine } from '../scripts/duel.mjs'
import { arenas } from '../web/arena/maps.js'

const execute = promisify(execFile)
const root = new URL('../', import.meta.url)
const engine = new URL('../web/pkg/engine_bg.wasm', import.meta.url)

function wasmBid(instructions) {
  const body = [0, ...instructions, 0x0b]
  return Uint8Array.from([
    0,
    0x61,
    0x73,
    0x6d,
    1,
    0,
    0,
    0,
    // Type (i32 x 11) -> i32.
    1,
    16,
    1,
    0x60,
    11,
    ...Array(11).fill(0x7f),
    1,
    0x7f,
    // Function 0 uses type 0 and is exported as "bid".
    3,
    2,
    1,
    0,
    7,
    7,
    1,
    3,
    0x62,
    0x69,
    0x64,
    0,
    0,
    10,
    body.length + 2,
    1,
    body.length,
    ...body,
  ])
}

async function scratch(t) {
  const path = await mkdtemp(join(tmpdir(), 'spaceracers-blood-duel-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

function duel(args) {
  return execute(process.execPath, ['scripts/blood-duel.mjs', ...args], { cwd: root, timeout: 20_000 })
}

const options = { skip: !existsSync(engine) }

test('Blood duel records both stations and replays a custom editor arena', options, async (t) => {
  const dir = await scratch(t)
  const first = join(dir, 'all signals.wasm')
  const second = join(dir, 'stay home.wasm')
  const mapFile = join(dir, 'custom arena.json')
  const output = join(dir, 'recording.json')
  const map = { ...arenas[0], name: 'Test Shipyard', seconds: 60 }
  await Promise.all([
    writeFile(first, wasmBid([0x41, 1])),
    writeFile(second, wasmBid([0x41, 0])),
    writeFile(mapFile, JSON.stringify(map)),
  ])
  const args = [first, second, '--map-file', mapFile, '--output', output]
  const { stdout } = await duel(args)
  const summary = JSON.parse(stdout)
  const text = await readFile(output, 'utf8')
  await initEngine()
  const { replaySalvage } = await import('../web/arena/competition.js')
  const recording = replaySalvage(text)

  assert.deepEqual(recording.teams, ['all signals.wasm', 'stay home.wasm'])
  assert.deepEqual(recording.map, map)
  const total = [0, 0]
  for (const [swap, round] of recording.rounds.entries()) {
    assert.equal(round.swap, swap)
    assert.equal(round.decisions.length, 60)
    assert.ok(round.decisions[0][swap].every(({ target }) => target >= 0))
    assert.ok(round.decisions[0][swap ^ 1].every(({ target, boost }) => target === -1 && !boost))
    assert.deepEqual(round.frames.at(-1).scores, round.scores)
    for (const side of [0, 1]) total[side ^ swap] += round.scores[side]
  }
  assert.deepEqual(summary.scores, total)
  assert.equal(summary.winner, 0)
  await assert.rejects(duel(args), /Output already exists/)
  assert.equal(await readFile(output, 'utf8'), text)
})

test('Blood duel rejects malformed modules and stops a nonreturning captain', options, async (t) => {
  const dir = await scratch(t)
  const good = join(dir, 'valid.wasm')
  const invalid = join(dir, 'invalid.wasm')
  const loop = join(dir, 'loop.wasm')
  const output = join(dir, 'absent.json')
  await Promise.all([
    writeFile(good, wasmBid([0x41, 0])),
    writeFile(invalid, 'invalid bytes'),
    // loop { br 0 }; i32.const 0 follows to satisfy the result type.
    writeFile(loop, wasmBid([0x03, 0x40, 0x0c, 0x00, 0x0b, 0x41, 0x00])),
  ])
  await assert.rejects(duel([good, invalid, '--output', output]), /invalid\.wasm:/)
  await assert.rejects(duel([loop, good, '--output', output, '--timeout', '1000']), /timed out after 1000 ms/)
  assert.equal(existsSync(output), false)
})
