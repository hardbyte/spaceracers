// Offline replay generation. No model calls or provider tokens are needed.
import { readFileSync, writeFileSync } from 'node:fs'
import { initSync } from '../web/pkg/engine.js'
import { circuits } from '../web/circuits.js'
import { runHeat, recordedHeat, validatePolicy } from '../web/league/competition.js'
import { roster } from '../web/league/roster.js'

const file = (name) => new URL('../web/' + name, import.meta.url)
initSync({ module: readFileSync(file('pkg/engine_bg.wasm')) })
const policies = roster.map(({ id }) =>
  validatePolicy(JSON.parse(readFileSync(file('league/teams/' + id + '.json')))),
)
const matches = []
for (let a = 0; a < roster.length; a++)
  for (let b = a + 1; b < roster.length; b++) {
    const score = [0, 0],
      heats = []
    for (const [course, track] of circuits.entries())
      for (const swap of [0, 1]) {
        const heat = recordedHeat(runHeat({ ...track, laps: 1 }, [policies[a], policies[b]], swap, true))
        for (const ship of heat.results) score[ship.team] += ship.points
        heats.push({ course, ...heat })
      }
    const teams = [roster[a].id, roster[b].id]
    matches.push({ teams, score, heats })
    console.log(teams[0], score.join(' – '), teams[1])
  }
const json = JSON.stringify({ version: 2, mode: 'circuit', circuits, policies, matches }) + '\n'
const path = file('league/results.json')
if (process.argv.includes('--check')) {
  if (readFileSync(path, 'utf8') !== json)
    throw new Error('Recorded season differs from simulation. Run npm run season to regenerate.')
} else writeFileSync(path, json)
