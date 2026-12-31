import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { initEngine } from '../scripts/duel.mjs'
import { freezeArena } from '../web/arena/frozen.js'
import { arenas } from '../web/arena/maps.js'
import { entries } from '../web/blood/entries.js'

const execute = promisify(execFile)
const root = new URL('../', import.meta.url)
const blood = new URL('web/blood/', root)
const options = { skip: !existsSync(new URL('web/pkg/engine_bg.wasm', root)) }

function challenge(args) {
  return execute(process.execPath, ['scripts/blood-challenge.mjs', ...args], { cwd: root, timeout: 75_000 })
}

async function scratch(t) {
  const path = await mkdtemp(join(tmpdir(), 'spaceracers-blood-challenge-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('Blood challenge re-records the starter benchmark and preserves existing output', options, async (t) => {
  const dir = await scratch(t)
  const input = join(dir, 'private starter path.wasm')
  const output = join(dir, 'challenge.json')
  await writeFile(input, await readFile(new URL('starter.wasm', blood)))
  const { stdout } = await challenge([input, '--output', output])
  assert.match(stdout, /moving obstacles[^\n]*\nGemini 4 Carbon\s+526–501\s+You/)
  assert.match(stdout, /frozen obstacles[\s\S]*Gemini 4 Carbon\s+554–556\s+You/)

  const text = await readFile(output, 'utf8')
  assert.equal(text, await readFile(new URL('starter.json', blood), 'utf8'))
  const recording = JSON.parse(text)
  assert.deepEqual(Object.keys(recording), ['version', 'mode', 'models', 'moving', 'frozen'])
  assert.equal(recording.version, 1)
  assert.equal(recording.mode, 'challenge')
  assert.deepEqual(
    recording.models,
    entries.map(({ id, model }) => [id, model]),
  )
  assert.ok(!text.includes('private starter path'))

  await initEngine()
  const [{ replayRound }, { unpack }] = await Promise.all([
    import('../web/arena/competition.js'),
    import('../web/blood/event.js'),
  ])
  for (const [label, maps] of [
    ['moving', arenas],
    ['frozen', arenas.map(freezeArena)],
  ]) {
    const variant = recording[label]
    assert.deepEqual(variant.arenas, maps)
    assert.deepEqual(
      variant.matches.map(({ teams }) => teams),
      entries.map(({ id }) => [id, 'challenger']),
    )
    for (const { rounds } of variant.matches) {
      assert.equal(rounds.length, 2 * maps.length)
      for (const [index, round] of rounds.entries()) {
        assert.deepEqual(Object.keys(round), ['arena', 'swap', 'scores', 'orders'])
        assert.equal(round.arena, Math.floor(index / 2))
        assert.equal(round.swap, index % 2)
        assert.equal(round.orders.length, maps[round.arena].seconds * 6)
      }
    }
    const round = variant.matches[0].rounds[1]
    const map = maps[round.arena]
    const decisions = unpack(map, round.orders)
    const replay = replayRound(map, { ...round, decisions }, round.swap)
    assert.deepEqual(replay.frames.at(-1).scores, round.scores)
  }

  await assert.rejects(challenge([input, '--output', output]), /Output already exists/)
  assert.equal(await readFile(output, 'utf8'), text)
})

test('Blood challenge stops a nonreturning Wasm bid without writing a recording', options, async (t) => {
  const dir = await scratch(t)
  const input = join(dir, 'nonreturning.wasm')
  const output = join(dir, 'absent.json')
  // (func (export "bid") (param i32 x 11) (result i32) (loop (br 0)) (i32.const 0))
  const loop = Buffer.from(
    'AGFzbQEAAAABEAFgC39/f39/f39/f39/AX8DAgEABwcBA2JpZAAACgsBCQADQAwAC0EACw==',
    'base64',
  )
  assert.equal(WebAssembly.validate(loop), true)
  await writeFile(input, loop)
  await assert.rejects(challenge([input, '--output', output, '--timeout', '1000']), /timed out after 1000 ms/)
  assert.equal(existsSync(output), false)
})
