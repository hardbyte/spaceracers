import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { initSync } from '../web/pkg/engine.js'
import { arenas } from '../web/arena/maps.js'
import { captains } from '../web/arena/captains.js'
import { playRound } from '../web/arena/competition.js'
import { freezeArena } from '../web/arena/frozen.js'

initSync({ module: readFileSync(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })
const checking = process.argv.includes('--check')

function recordCup(maps, mode, filename) {
  const matches = []
  for (const [i, a] of captains.entries())
    for (const b of captains.slice(i + 1)) {
      const teams = [a.id, b.id]
      const score = [0, 0],
        rounds = []
      for (const [arena, map] of maps.entries())
        for (const swap of [0, 1]) {
          const round = playRound(map, [a, b], swap)
          for (const side of [0, 1]) score[side ^ swap] += round.scores[side]
          rounds.push({ arena, ...round })
        }
      matches.push({ teams, score, rounds })
      console.log(mode, teams[0], score.join(' – '), teams[1])
    }
  const path = new URL('../web/arena/' + filename, import.meta.url)
  const json = JSON.stringify({ version: 2, mode, arenas: maps, matches }) + '\n'
  if (existsSync(path) && readFileSync(path, 'utf8') === json) return
  if (checking)
    throw new Error(`Recorded ${mode} Cup differs from the simulation. Run npm run season to regenerate.`)
  writeFileSync(path, json)
}

recordCup(arenas, 'salvage', 'results.json')
recordCup(arenas.map(freezeArena), 'frozen', 'frozen.json')
