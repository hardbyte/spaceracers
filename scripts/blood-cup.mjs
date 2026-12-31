import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { initSync } from '../web/pkg/engine.js'
import { arenas } from '../web/arena/maps.js'
import { freezeArena } from '../web/arena/frozen.js'
import { playRound } from '../web/arena/competition.js'
import { entries } from '../web/blood/entries.js'
import { captain } from '../web/blood/runtime.js'
import { pack, standings, verifyEvent } from '../web/blood/event.js'
import { turningPoint } from '../web/league/breakdown.js'

const base = new URL('../web/blood/', import.meta.url)
const read = (name) => readFileSync(new URL(name, base))
const checking = process.argv.includes('--check')
const rebuilding = process.argv.includes('--rebuild')
if (rebuilding && !checking) throw new Error('--rebuild requires --check.')

function loadCrews() {
  if (!rebuilding) return entries.map(({ id }) => ({ ...captain(read(id + '.wasm')), id }))

  const buildScript = fileURLToPath(new URL('../blood/build.sh', import.meta.url))
  const buildDir = mkdtempSync(join(tmpdir(), 'spaceracers-blood-cup-'))
  try {
    return entries.map(({ id }) => {
      const source = fileURLToPath(new URL(id + '.blood', base))
      const output = join(buildDir, id + '.wasm')
      execFileSync(buildScript, [source, output], { stdio: 'inherit' })
      return { ...captain(readFileSync(output)), id }
    })
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
  }
}

initSync({ module: read('../pkg/engine_bg.wasm') })
const crews = loadCrews()
function schedule(maps, filename) {
  const matches = []
  for (const [i, a] of crews.entries()) {
    for (const b of crews.slice(i + 1)) {
      const rounds = []
      for (const [arena, map] of maps.entries()) {
        for (const swap of [0, 1]) {
          const round = playRound(map, [a, b], swap, true)
          const { scores, decisions, frames } = round
          const lead = turningPoint(frames)
          const deficit =
            scores[0] === scores[1]
              ? 0
              : Math.max(...frames.map(({ scores: [p, q] }) => (scores[0] > scores[1] ? q - p : p - q)))
          rounds.push({ arena, swap, scores, lead, deficit, orders: pack(decisions) })
        }
      }
      matches.push({ teams: [a.id, b.id], rounds })
    }
  }
  const event = {
    version: 1,
    mode: 'blood',
    models: entries.map(({ id, model }) => [id, model]),
    arenas: maps,
    matches,
  }
  verifyEvent(event, maps)
  const json = JSON.stringify(event) + '\n'
  if (checking) {
    if (json !== read(filename).toString())
      throw Error(
        `The Blood Cup recording ${filename} differs from the compiled captains. Regenerate with npm run blood:cup.`,
      )
  } else writeFileSync(new URL(filename, base), json)
  console.log(
    'Blood Cup ·',
    filename,
    matches.length,
    'pairings ·',
    matches.reduce((n, m) => n + m.rounds.length, 0),
    'rounds',
  )
  for (const { label, points, wins, draws, losses } of standings(matches))
    console.log(label, points, 'points', wins, 'wins', draws, 'draws', losses, 'losses')
}
schedule(arenas, 'results.json')
schedule(arenas.map(freezeArena), 'frozen.json')
