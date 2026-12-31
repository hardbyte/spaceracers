import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { arenas } from '../web/arena/maps.js'
import { Round, replaySalvage } from '../web/arena/competition.js'
import { dispatch, checkPlan } from '../web/arena/command.js'
import { initEngine } from './duel.mjs'
import { readEditorLayout } from './editor-layout.mjs'
import { parseModel, requestPlan } from './fleet-model.mjs'

const prompt = await readFile(new URL('../web/arena/briefing.txt', import.meta.url), 'utf8')
const usage = `Usage: node scripts/command.mjs [--map 1-4 | --map-file arena.json] [--interval 30] [--output file.json --max-calls N] [--resume] SIDE_A SIDE_B

Sides use codex:MODEL or claude:MODEL with your signed-in CLI. Default is a free preview.
Passing --max-calls AND --output runs a paid two-round match. Calls pause the game clock.
Use --resume with the same output path to reuse previous valid orders after an interruption.`

export function briefing(map, state, team, interval) {
  const elapsed = state.tick / 60
  const ships = (side) =>
    [0, 2, 4].map((i) => {
      const s = state.ships[i + side]
      return [
        ...[s.x, s.y, s.vx, s.vy].map(Math.round),
        s.cargo,
        Math.round(100 * s.energy),
        s.banked,
        Math.max(0, s.target + 1),
      ]
    })
  const field = {
    arena: map.name,
    width: map.width,
    height: map.height,
    elapsed,
    remaining: map.seconds - elapsed,
    planningWindow: Math.min(interval, map.seconds - elapsed),
    home: map.bases[team],
    score: state.scores[team],
    ships: ships(team),
    rivalHome: map.bases[1 - team],
    rivalScore: state.scores[1 - team],
    rivals: ships(1 - team),
    signals: map.nodes.map(({ x, y, value }, i) => [
      i + 1,
      x,
      y,
      value,
      Math.ceil(state.cooldowns[i] / 6) / 10,
    ]),
    walls: map.walls.map(({ a, b, radius, travel, period, phase }) => [
      ...a,
      ...b,
      radius,
      ...travel,
      period,
      +phase.toFixed(4),
    ]),
  }
  return prompt + '\n' + JSON.stringify(field)
}

// Both plans see one frozen public observation. No response, latency or order
// from one side is sent to the other side during a planning window.
export async function playMatch(map, teams, interval, ask) {
  const rounds = []
  let canonical
  for (const swap of [0, 1]) {
    const game = new Round(map)
    try {
      canonical = game.map
      let state = game.observe(),
        readOrders
      const briefings = [],
        decisions = []
      for (let second = 0; second < map.seconds; second++) {
        if (second % interval === 0) {
          const answers = await Promise.allSettled(
            [0, 1].map((side) =>
              ask({
                swap,
                side,
                second,
                spec: teams[side ^ swap],
                input: briefing(canonical, state, side, interval),
              }),
            ),
          )
          for (const reply of answers) if (reply.status === 'rejected') throw reply.reason
          const plans = answers.map((reply) => reply.value)
          readOrders = dispatch(canonical, state, plans)
          briefings.push({ tick: state.tick, plans })
        }
        const orders = readOrders(state)
        decisions.push(orders)
        state = game.step(orders)
      }
      rounds.push({ swap, scores: state.scores, briefings, decisions })
    } finally {
      game.free()
    }
  }
  return { version: 1, mode: 'salvage', interval, teams, map: canonical, rounds }
}

async function main(args) {
  const { values, positionals: teams } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      map: { type: 'string' },
      'map-file': { type: 'string' },
      interval: { type: 'string', default: '30' },
      output: { type: 'string' },
      'max-calls': { type: 'string' },
      resume: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(usage)
  if (teams.length !== 2) throw new Error(usage)
  teams.forEach(parseModel)
  const mapFile = values['map-file']
  if (values.map !== undefined && mapFile !== undefined) throw new Error('Use either --map or --map-file.')
  const interval = Number(values.interval)
  if (!Number.isInteger(interval) || interval < 10 || interval > 60)
    throw new Error('Choose an interval of 10 to 60 seconds.')
  const stock = mapFile === undefined
  const map = stock
    ? arenas[Number(values.map ?? 1) - 1]
    : await readEditorLayout(mapFile, 'arena', (await initEngine()).validateArena)
  if (!map) throw new Error('Choose a stock arena from 1 to 4 or provide --map-file.')
  const required = 4 * Math.ceil(map.seconds / interval)
  const output = values.output,
    cap = Number(values['max-calls'])
  console.log(`${map.name} · ${teams.join(' vs ')} · 2 rounds · ${required} total CLI calls`)
  if (!output && values['max-calls'] === undefined && !values.resume) {
    console.log(
      'Preview only. No models called. To play, specify --max-calls ' + required + ' --output path.json',
    )
    return
  }
  if (!output || !Number.isSafeInteger(cap) || cap < 1 || (!values.resume && cap < required))
    throw new Error('Specify --output and a --max-calls budget covering both rounds.')
  if (existsSync(output)) throw new Error('The output already exists. Choose a new recording path.')
  if (stock) await initEngine()
  const cache = output + '.turns'
  if (values.resume && !existsSync(cache)) throw new Error('No previous turns to resume.')
  await mkdir(dirname(output), { recursive: true })
  if (!values.resume) await mkdir(cache)
  const config = JSON.stringify({ version: 1, teams, map, interval, prompt })
  const manifest = join(cache, 'match.json')
  if (!values.resume) await writeFile(manifest, config, { flag: 'wx' })
  else if ((await readFile(manifest, 'utf8')) !== config)
    throw new Error('The original map, prompt and models must match.')
  let calls = 0
  const record = await playMatch(map, teams, interval, async ({ swap, side, second, spec, input }) => {
    const path = join(cache, `${swap}-${second}-${side}.json`)
    if (values.resume && existsSync(path)) {
      const stored = JSON.parse(await readFile(path, 'utf8'))
      if (stored.input !== input || stored.spec !== spec)
        throw new Error('The current game no longer matches the saved turn.')
      return checkPlan(stored.plan, map)
    }
    if (calls >= cap) throw new Error('Call budget exhausted. Resume with an additional explicit budget.')
    calls++
    const { plan, tokens } = await requestPlan(spec, input, map)
    await writeFile(path, JSON.stringify({ input, spec, plan, tokens }), { flag: 'wx' })
    console.log(
      `Round ${swap + 1}, ${second}s · ${spec} · orders accepted${tokens ? ' · ' + tokens + ' CLI tokens' : ''}`,
    )
    return plan
  })
  const text = JSON.stringify(record) + '\n'
  replaySalvage(text)
  await writeFile(output, text, { flag: 'wx' })
  const totals = [0, 1].map((i) => record.rounds.reduce((n, r) => n + r.scores[i ^ r.swap], 0))
  console.log(`Final · ${totals[0]} – ${totals[1]} · ${calls} new calls · saved ${output}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
