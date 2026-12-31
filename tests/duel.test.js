import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { ExecutablePilot, validateOrders } from '../scripts/duel.mjs'
import { circuits } from '../web/circuits.js'

const execute = promisify(execFile)
const orders = [0, 0.5, 1].map((pace) => ({ pace, lane: 0, boost: false, reset: false }))
const engine = new URL('../web/pkg/engine_bg.wasm', import.meta.url)
const root = new URL('../', import.meta.url)

async function scratch(t) {
  const path = await mkdtemp(join(tmpdir(), 'spaceracers-duel-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

async function pilotFixture(t, source, args = []) {
  const module = join(await scratch(t), 'pilot.mjs')
  await writeFile(module, source)
  const pilot = new ExecutablePilot(module, args)
  t.after(() => pilot.stop())
  return pilot
}

function readOnce(source) {
  return `import { createInterface } from 'node:readline';
    createInterface({ input: process.stdin }).once('line', line => { ${source} });`
}

test('requires three bounded orders and rejects reset requests', () => {
  assert.deepEqual(validateOrders(orders), orders)
  assert.throws(() => validateOrders(orders.slice(0, 2)), /three ship orders/)
  assert.throws(() => validateOrders([{ ...orders[0], reset: true }, ...orders.slice(1)]), /reset=false/)
  assert.throws(() => validateOrders([{ ...orders[0], lane: Infinity }, ...orders.slice(1)]), /invalid order/)
  assert.throws(() => validateOrders([{ ...orders[0], boost: 1 }, ...orders.slice(1)]), /invalid order/)
  assert.throws(() => validateOrders([{ ...orders[0], throttle: 0 }, ...orders.slice(1)]), /invalid order/)
})

test('passes arguments as literals, strips credentials, and accepts split JSON lines', async (t) => {
  const restoreEnv = process.env.SPACERACERS_TEST_SECRET
  process.env.SPACERACERS_TEST_SECRET = 'omitted'
  t.after(() => {
    if (restoreEnv === undefined) delete process.env.SPACERACERS_TEST_SECRET
    else process.env.SPACERACERS_TEST_SECRET = restoreEnv
  })
  const pilot = await pilotFixture(
    t,
    readOnce(`
    const { team, tick } = JSON.parse(line);
    if (team !== 1 || tick !== 15 || process.env.SPACERACERS_TEST_SECRET !== undefined
      || process.argv[2] !== 'a; b $c') process.exit(2);
    process.stdout.write('[');
    setImmediate(() => process.stdout.write(${JSON.stringify(`${JSON.stringify(orders).slice(1)}\n`)}));
  `),
    ['a; b $c'],
  )
  assert.deepEqual(await pilot.order({ team: 1, tick: 15 }, performance.now() + 1200), orders)
})

test('stopping a pilot never signals its process group after exit', async (t) => {
  const exited = await pilotFixture(t, 'process.exit(0)')
  const calls = t.mock.method(exited, 'signal', () => {})
  await exited.closed
  await exited.stop()
  assert.equal(calls.mock.callCount(), 0)

  const running = await pilotFixture(t, 'process.stdin.resume()')
  const signals = t.mock.method(running, 'signal')
  await running.stop()
  assert.deepEqual(
    signals.mock.calls.map((call) => call.arguments[0]),
    ['SIGTERM'],
  )
})

test('rejects malformed or oversized output and times out stalled pilots', async (t) => {
  const malformed = await pilotFixture(t, readOnce(`process.stdout.write(${JSON.stringify('{}\n')});`))
  await assert.rejects(malformed.order({}, performance.now() + 1200), /three ship orders/)

  const oversized = await pilotFixture(t, readOnce(`process.stdout.write(' '.repeat(4097));`))
  await assert.rejects(oversized.order({}, performance.now() + 1200), /4096 bytes/)

  const stalled = await pilotFixture(t, `process.on('SIGTERM', () => {}); process.stdin.resume();`)
  await assert.rejects(stalled.order({}, performance.now() + 150), /deadline exceeded/)
  await stalled.stop()
  assert.ok(stalled.child.exitCode !== null || stalled.child.signalCode !== null)
})

test(
  'runs a mixed duel on a large editor circuit and replays it with the authored gates',
  { skip: !existsSync(engine) },
  async (t) => {
    const dir = await scratch(t)
    const trackFile = join(dir, 'large circuit.json')
    const output = join(dir, 'duel.json')
    const circuit = {
      ...circuits[2],
      name: 'High Arc Circuit',
      points: circuits[2].points.map(([x, y]) => [x * 1.25, y * 1.25]),
      gates: [5, 8],
    }
    await writeFile(trackFile, JSON.stringify(circuit))
    const { stdout } = await execute(
      process.execPath,
      [
        'scripts/duel.mjs',
        '--track-file',
        trackFile,
        '--gates',
        '--output',
        output,
        '--timeout',
        '1500',
        '["./examples/coach.mjs"]',
        './web/league/teams/sol.json',
      ],
      { cwd: root, timeout: 25000 },
    )
    const summary = JSON.parse(stdout)
    const transcript = JSON.parse(await readFile(output, 'utf8'))
    assert.equal(summary.track, circuit.name)
    assert.deepEqual(transcript.track, { ...circuit, laps: 1 })
    assert.equal(transcript.version, 1)
    assert.deepEqual(
      summary.heats.map((heat) => heat.swap),
      [0, 1],
    )
    assert.deepEqual(summary.teams, transcript.teams)
    const { initSync } = await import('../web/pkg/engine.js')
    initSync({ module: await readFile(engine) })
    const { Heat } = await import('../web/league/competition.js')
    const { replayDuel } = await import('../web/league/replays.js')
    assert.deepEqual(replayDuel(JSON.stringify(transcript)).track, transcript.track)
    const points = [0, 0]
    for (const entry of transcript.heats) {
      const heat = new Heat(transcript.track, entry.swap)
      try {
        for (const { tick, orders: decision } of entry.decisions) {
          assert.equal(heat.observe().tick, tick)
          heat.step(decision)
        }
        assert.ok(heat.done)
        assert.equal(heat.observe().tick, entry.finishTick)
        assert.deepEqual(heat.results(), entry.results)
        for (const result of entry.results) points[result.team] += result.points
      } finally {
        heat.free()
      }
    }
    assert.deepEqual(
      summary.teams.map((team) => team.points),
      points,
    )
  },
)

test(
  'rejects an invalid editor circuit before starting an executable pilot',
  { skip: !existsSync(engine) },
  async (t) => {
    const dir = await scratch(t)
    const trackFile = join(dir, 'invalid.json')
    const pilot = join(dir, 'pilot.mjs')
    const marker = join(dir, 'launched')
    await writeFile(trackFile, JSON.stringify({ ...circuits[0], laps: 0 }))
    await writeFile(
      pilot,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'launched');`,
    )
    const duel = (...flags) =>
      execute(process.execPath, ['scripts/duel.mjs', '--track-file', trackFile, ...flags, pilot, pilot], {
        cwd: root,
        timeout: 25000,
      })
    await assert.rejects(duel('--track', '1'), /either --track or --track-file/)
    await assert.rejects(duel(), /1 to 5 laps/)
    assert.equal(existsSync(marker), false)
  },
)
