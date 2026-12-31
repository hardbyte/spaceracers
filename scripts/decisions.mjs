import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { captains } from '../web/arena/captains.js'
import { replaySalvage } from '../web/arena/competition.js'
import { arenas } from '../web/arena/maps.js'
import { modelID } from '../web/arena/selector.js'
import { selectorMatch } from '../web/arena/selector-match.js'
import { entries } from '../web/blood/entries.js'
import { captain } from '../web/blood/runtime.js'
import { initEngine } from './duel.mjs'
import { readEditorLayout } from './editor-layout.mjs'
import { decide, decisionRequest } from './decisions-api.mjs'

const usage = `Usage: node scripts/decisions.mjs [--map 1-4 | --map-file arena.json] [--opponent astra|sol|terra|blood/ID]
       [--offline --output replay.json | --max-calls N --output replay.json [--resume]]

Default: preview the maximum request count without calling a model.
Blood Cup opponents: ${entries.map((t) => 'blood/' + t.id).join(', ')}
--offline runs the nearby reference pilot with no API calls.
Live selection uses OPENAI_API_KEY and the separately billed OpenAI Decisions API.
The --max-calls limit applies to new requests in this invocation across both rounds.
Use --resume with a new explicit budget to continue a partial live match.`

export async function runDecisions(
  args,
  { apiKey = process.env.OPENAI_API_KEY, post, log = console.log } = {},
) {
  const { values: v } = parseArgs({
    args,
    options: {
      map: { type: 'string' },
      'map-file': { type: 'string' },
      opponent: { type: 'string', default: 'sol' },
      output: { type: 'string' },
      'max-calls': { type: 'string' },
      offline: { type: 'boolean' },
      resume: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (v.help) return log(usage)
  let rival = captains.find((c) => c.id === v.opponent)
  const entry = entries.find((c) => 'blood/' + c.id === v.opponent)
  if (entry) {
    const wasm = await readFile(new URL('../web/blood/' + entry.id + '.wasm', import.meta.url))
    rival = { ...captain(wasm), id: v.opponent, label: entry.label + ' · Blood' }
  }
  if (!rival) throw Error('Choose a Season 01 or Blood Cup captain. Use --help to list the opponents.')
  if (v.map !== undefined && v['map-file'] !== undefined) throw Error('Use either --map or --map-file.')
  const { validateArena } = await initEngine()
  const map =
    v['map-file'] === undefined
      ? arenas[Number(v.map ?? 1) - 1]
      : await readEditorLayout(v['map-file'], 'arena', validateArena)
  if (!map) throw Error('Choose an arena from 1 to 4.')
  const max = map.seconds * 2
  const cap = Number(v['max-calls'])
  const output = v.output
  if (!v.offline && !v.resume && !output && v['max-calls'] === undefined) {
    log(
      `${modelID} via Decisions vs ${rival.label} · ${map.name} · 2 × ${map.seconds}s · at most ${max} API requests.`,
    )
    log('No models called. Use --offline --output path.json to try the nearby reference pilot.')
    return
  }
  if (!output) throw Error('Specify --output to save the match.')
  if (existsSync(output)) throw Error('That output already exists. Choose a new recording path.')
  if (v.offline) {
    if (v['max-calls'] !== undefined || v.resume)
      throw Error('Offline mode cannot use a call budget or --resume.')
  } else {
    if (!Number.isSafeInteger(cap) || cap <= 0)
      throw Error('Specify a positive integer --max-calls budget for API requests.')
    if (!apiKey?.trim()) throw Error('Set a personal OPENAI_API_KEY for API use, or pass --offline.')
  }

  const cache = output + '.turns'
  await mkdir(dirname(output), { recursive: true })
  if (!v.offline) {
    const manifest = join(cache, 'match.json')
    const config = JSON.stringify({ version: 1, map, opponent: rival.id, model: modelID })
    if (v.resume) {
      if (!existsSync(manifest) || (await readFile(manifest, 'utf8')) !== config)
        throw Error('Choose a previous recording with the same map, model and opponent.')
    } else {
      await mkdir(cache)
      await writeFile(manifest, config, { flag: 'wx' })
    }
  }
  let calls = 0
  async function ask(observation, options) {
    const { team, state } = observation
    const request = decisionRequest(observation, options)
    const path = join(cache, team + '-' + state.tick + '.json')
    if (v.resume && existsSync(path)) {
      const saved = JSON.parse(await readFile(path, 'utf8'))
      if (JSON.stringify(saved.request) !== JSON.stringify(request))
        throw Error('The game state or candidate plans changed since the saved turn.')
      return saved.turn
    }
    if (calls >= cap)
      throw Error('Call budget reached. Use --resume and an additional explicit budget to continue.')
    calls++
    const turn = await decide(request, options, apiKey, post)
    await writeFile(path, JSON.stringify({ request, turn }), { flag: 'wx' })
    log(
      `Round ${team + 1}, ${state.tick / 60}s · ${turn.choice} · ${turn.latencyMs} ms · ${turn.inputTokens} input tokens`,
    )
    return turn
  }

  const record = await selectorMatch(map, rival, v.offline ? undefined : ask)
  const text = JSON.stringify(record) + '\n'
  replaySalvage(text)
  await writeFile(output, text, { flag: 'wx' })
  const totals = record.teams.map((_, i) => record.rounds.reduce((n, r) => n + r.scores[i ^ r.swap], 0))
  const turns = record.rounds.flatMap((r) => r.selector.turns).filter((t) => t.source === 'api')
  const tokens = turns.reduce((n, t) => n + t.inputTokens, 0)
  log(
    `${record.teams.join(' vs ')} · ${totals.join(' – ')} · ${calls} new calls · ${turns.length} model choices · ${tokens} total input tokens · saved ${output}`,
  )
  return record
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runDecisions(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
