import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { decide, decisionRequest } from '../scripts/decisions-api.mjs'
import { runDecisions } from '../scripts/decisions.mjs'
import { initEngine } from '../scripts/duel.mjs'
import { choices } from '../web/arena/choices.js'
import { replaySalvage, Round } from '../web/arena/competition.js'
import { arenas } from '../web/arena/maps.js'

await initEngine()
const key = 'dummy-token-never-record'
const title = 'QA private title'
const map = { ...arenas[0], name: title, seconds: 60 }
const pilot = new Round(map)
const opening = { map: pilot.map, state: pilot.observe(), team: 0 }
pilot.free()
const options = choices(opening)
const request = decisionRequest(opening, options)

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'choices-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'match.json')
}

function mockAnswer(menu) {
  return {
    type: 'choice',
    name: 'fleet',
    choice: menu.at(-1).value,
    confidence: 0.87,
    probabilities: menu
      .map(({ value }, i) => ({ value, probability: i === menu.length - 1 ? 0.8 : 0.2 / (menu.length - 1) }))
      .reverse(),
  }
}

test('one question selects a whole fleet without forwarding map titles or local details', () => {
  assert.equal(request.model, 'gpt-6-luna')
  assert.equal(request.questions.length, 1)
  const q = request.questions[0]
  assert.equal(q.type, 'choice')
  assert.equal(q.name, 'fleet')
  assert.ok(q.choices.length >= 2)
  assert.deepEqual(
    q.choices.map((c) => c.value),
    options.map((c) => c.value),
  )
  assert.ok(q.choices.every((c) => c.description.includes('Orders: ')))
  assert.equal(JSON.stringify(request).includes(title), false)
  const field = request.input[0].content.find((c) => c.type === 'input_json').data
  assert.equal(field.planningWindow, 1)
  assert.equal(field.remaining, 60)
  assert.deepEqual(field.home, map.bases[0])
  assert.equal(field.ships.length, 3)
  assert.equal(field.rivals.length, 3)
  assert.equal(field.walls.length, map.walls.length)
})

test('preview, invalid budgets, absent key and offline play never contact a provider', async (t) => {
  const path = await scratch(t)
  const mapFile = path + '.arena'
  await writeFile(mapFile, JSON.stringify(map))
  const log = []
  const run = (...extra) =>
    runDecisions(['--map-file', mapFile, ...extra], {
      apiKey: '',
      post: () => assert.fail('unexpected request'),
      log: (text) => log.push(text),
    })
  await run()
  assert.match(log.join(' '), /at most 120 API requests.*No models called/)
  await assert.rejects(run('--max-calls', '20'), /--output/)
  await assert.rejects(run('--output', path), /--max-calls/)
  await assert.rejects(run('--output', path, '--max-calls', '0'), /positive integer/)
  await assert.rejects(run('--output', path, '--max-calls', '1'), /OPENAI_API_KEY/)
  await assert.rejects(run('--output', path, '--offline', '--max-calls', '1'), /Offline mode/)
  assert.ok(!existsSync(path + '.turns'))
  await run('--output', path, '--offline')
  const { rounds } = replaySalvage(await readFile(path, 'utf8'))
  for (const { selector } of rounds) {
    assert.equal(selector.model, 'offline')
    assert.equal(selector.turns.length, map.seconds)
    for (const turn of selector.turns) {
      assert.equal(turn.source, turn.options.length === 1 ? 'forced' : 'offline')
      assert.equal(turn.confidence, null)
      assert.equal(turn.latencyMs, null)
      assert.equal(turn.choice, 'nearby')
      assert.deepEqual(turn.probabilities, [])
    }
  }
  assert.ok(!existsSync(path + '.turns'))
  await assert.rejects(run('--output', path, '--offline'), /already exists/)
})

test('mocked API match resumes after an exact request cap and replays both station orders', async (t) => {
  const path = await scratch(t)
  const calls = new Set()
  const logs = []
  const args = ['--opponent', 'astra', '--map', '1', '--output', path]
  const post = async (url, request) => {
    assert.equal(url, 'https://api.openai.com/v1/decisions')
    assert.equal(request.method, 'POST')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.Authorization, 'Bearer ' + key)
    assert.ok(!request.body.includes(key))
    const { input, questions } = JSON.parse(request.body)
    const { elapsed, home } = input[0].content[1].data
    const id = JSON.stringify([home, elapsed])
    assert.ok(!calls.has(id), 'resume cannot double charge a completed turn')
    calls.add(id)
    const menu = questions[0].choices
    assert.ok(menu.length >= 2 && menu.length <= 4)
    return Response.json({ answers: [mockAnswer(menu)], usage: { input_tokens: 821 }, unexpected: key })
  }
  const run = (...extra) =>
    runDecisions([...args, ...extra], { apiKey: key, post, log: (text) => logs.push(text) })
  await assert.rejects(run('--max-calls', '2'), /budget reached/)
  assert.equal(calls.size, 2)
  assert.ok(!existsSync(path))
  assert.ok(!(await readFile(path + '.turns/0-0.json', 'utf8')).includes(key))
  await assert.rejects(
    runDecisions(['--opponent', 'terra', '--output', path, '--max-calls', '2', '--resume'], {
      apiKey: key,
      post,
    }),
    /same map, model and opponent/,
  )
  await run('--max-calls', '180', '--resume')
  const raw = await readFile(path, 'utf8')
  assert.ok(!raw.includes(key) && !logs.join('').includes(key))
  const { rounds } = replaySalvage(raw)
  let accepted = 0
  for (const r of rounds) {
    assert.equal(r.selector.model, 'gpt-6-luna')
    for (const [i, turn] of r.selector.turns.entries()) {
      if (turn.options.length === 1) {
        assert.equal(turn.source, 'forced')
        continue
      }
      accepted++
      assert.equal(turn.source, 'api')
      assert.equal(turn.inputTokens, 821)
      assert.equal(turn.confidence, 0.87)
      assert.equal(turn.probabilities.at(-1).probability, 0.8)
      assert.equal(turn.choice, turn.options.at(-1).value)
      assert.deepEqual(r.decisions[i][r.swap], turn.options.at(-1).orders)
    }
  }
  assert.equal(calls.size, accepted)
  assert.ok(accepted > 2 && accepted < 180)
  const tampered = JSON.parse(raw)
  const turn = tampered.rounds[0].selector.turns[0]
  turn.choice = 'nearby'
  assert.throws(() => replaySalvage(JSON.stringify(tampered)), /differs from the ship orders/)
  turn.probabilities[0].probability = 0.01
  assert.throws(() => replaySalvage(JSON.stringify(tampered)), /sum to one/)
})

test('the reference selector can play both sides against a compiled Blood captain', async (t) => {
  const path = await scratch(t)
  const config = { log: () => {}, post: () => assert.fail('Offline play contacted a provider') }
  await assert.rejects(runDecisions(['--opponent', 'blood/../sol'], config), /choose a season/i)
  const record = await runDecisions(['--opponent', 'blood/carbon', '--offline', '--output', path], config)
  assert.deepEqual(record.teams, ['Offline reference', 'Gemini 4 Carbon · Blood'])
  const replay = replaySalvage(await readFile(path, 'utf8'))
  assert.deepEqual(
    replay.rounds.map((r) => r.swap),
    [0, 1],
  )
  for (const r of replay.rounds) assert.ok(r.scores[1 - r.swap] > 0)
})

test('invalid responses and refusals stop the run without fabricated fallback choices', async () => {
  const valid = mockAnswer(options)
  for (const [overrides, pattern] of [
    [{ type: 'refusal' }, /declined/],
    [{ name: 'not_fleet' }, /one fleet choice/],
    [{ choice: 'unknown' }, /Unexpected fleet choice/],
    [{ confidence: -1 }, /Invalid Decisions/],
    [{ probabilities: [] }, /score every plan/],
    [
      { probabilities: options.map(() => ({ value: options[0].value, probability: 0.5 })) },
      /Invalid plan probability/,
    ],
  ]) {
    await assert.rejects(
      decide(request, options, key, async () =>
        Response.json({ answers: [{ ...valid, ...overrides }], usage: { input_tokens: 800 } }),
      ),
      pattern,
    )
  }
  let attempts = 0
  await assert.rejects(
    decide(request, options, key, async () => {
      attempts++
      return new Response(key, { status: 429 })
    }),
    (e) => e.message.includes('HTTP 429') && !e.message.includes(key),
  )
  assert.equal(attempts, 1)
})
