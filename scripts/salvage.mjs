import { writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { initEngine, resolveLocalPilot, withPilots } from './duel.mjs'
import { readEditorLayout } from './editor-layout.mjs'
import { arenas } from '../web/arena/maps.js'

const usage = `Usage: node scripts/salvage.mjs (--map 1-4 | --map-file arena.json) [--output transcript.json] [--timeout 250] SIDE_A SIDE_B

A side is astra, sol, terra, a local executable, an .mjs file, or a JSON array
with a local executable path and its arguments. Timeout is in milliseconds.`

async function resolveSide(specification, captains) {
  const captain = captains.find((entry) => entry.id === specification && typeof entry.command === 'function')
  const side = captain ?? (await resolveLocalPilot(specification))
  if (!side.name.trim() || side.name.length > 128 || /\p{Cc}/u.test(side.name)) {
    throw new Error('Salvage team names must contain 1 to 128 characters without control characters')
  }
  return side
}

async function playDuel({ Round, validateFleet }, map, sides, deadlineMs) {
  return withPilots(
    sides,
    (orders) => validateFleet(orders, map),
    async (pilots, signal) => {
      const rounds = []
      let canonicalMap
      for (const swap of [0, 1]) {
        const round = new Round(map)
        try {
          canonicalMap = round.map
          const decisions = []
          let state = round.observe()
          for (let second = 0; second < round.map.seconds; second++) {
            signal.throwIfAborted()
            const deadline = performance.now() + deadlineMs
            const orders = await Promise.all(
              [0, 1].map(async (team) => {
                const side = (team + swap) % 2
                const observation = { team, map: round.map, state }
                const pilot = pilots[side]
                if (pilot) return pilot.order(observation, deadline)
                return validateFleet(sides[side].command(structuredClone(observation)), round.map)
              }),
            )
            decisions.push(orders)
            state = round.step(orders)
          }
          if (!round.done || state.tick !== round.map.seconds * 60) {
            throw new Error('The Salvage round did not end at its map duration')
          }
          rounds.push({ swap, scores: state.scores, decisions })
        } finally {
          round.free()
        }
      }
      return { version: 1, mode: 'salvage', teams: sides.map((side) => side.name), map: canonicalMap, rounds }
    },
  )
}

async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      map: { type: 'string' },
      'map-file': { type: 'string' },
      output: { type: 'string' },
      timeout: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  if (positionals.length !== 2) throw new Error(usage)
  const mapFile = values['map-file']
  if (values.map !== undefined && mapFile !== undefined) throw new Error('Use either --map or --map-file.')
  const number = Number(values.map)
  const deadlineMs = Number(values.timeout ?? 250)
  if (mapFile === undefined && (!Number.isInteger(number) || number < 1 || number > arenas.length)) {
    throw new Error(`Map must be an integer from 1 to ${arenas.length}`)
  }
  if (!Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 10000) {
    throw new Error('Timeout must be from 1 to 10000 ms')
  }
  const { validateArena } = await initEngine()
  const map =
    mapFile === undefined ? arenas[number - 1] : await readEditorLayout(mapFile, 'arena', validateArena)
  const [competition, { captains }] = await Promise.all([
    import('../web/arena/competition.js'),
    import('../web/arena/captains.js'),
  ])
  const sides = await Promise.all(positionals.map((specification) => resolveSide(specification, captains)))
  const transcript = await playDuel(competition, map, sides, deadlineMs)
  if (values.output) await writeFile(values.output, `${JSON.stringify(transcript, null, 2)}\n`)

  const scores = [0, 0]
  for (const round of transcript.rounds) {
    for (const team of [0, 1]) scores[(team + round.swap) % 2] += round.scores[team]
  }
  const [a, b] = scores
  const summary = {
    mode: transcript.mode,
    map: transcript.map.name,
    teams: transcript.teams,
    scores,
    winner: a === b ? null : a > b ? 0 : 1,
    rounds: transcript.rounds.map(({ swap, scores }) => ({ swap, scores })),
  }
  console.log(JSON.stringify(summary, null, 2))
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
