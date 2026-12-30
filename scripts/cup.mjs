import { readFileSync, writeFileSync } from 'node:fs'
import { initSync } from '../web/pkg/engine.js'
import { arenas } from '../web/arena/maps.js'
import { captains } from '../web/arena/captains.js'
import { playRound } from '../web/arena/competition.js'

initSync({ module: readFileSync(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })
const matches = []
for (const [i, a] of captains.entries())
  for (const b of captains.slice(i + 1)) {
    const teams = [a.id, b.id]
    const score = [0, 0],
      rounds = []
    for (const [arena, map] of arenas.entries())
      for (const swap of [0, 1]) {
        const r = playRound(map, [a, b], swap)
        for (const side of [0, 1]) score[(side + swap) % 2] += r.scores[side]
        rounds.push({ arena, ...r })
      }
    matches.push({ teams, score, rounds })
    console.log(teams[0], score.join(' – '), teams[1])
  }
const path = new URL('../web/arena/results.json', import.meta.url)
const json = JSON.stringify({ version: 2, mode: 'salvage', arenas, matches }) + '\n'
if (process.argv.includes('--check')) {
  if (readFileSync(path, 'utf8') !== json)
    throw new Error('Recorded Salvage Cup differs from the simulation. Run npm run season to regenerate.')
} else writeFileSync(path, json)
