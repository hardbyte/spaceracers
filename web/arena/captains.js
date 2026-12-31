import { roster } from '../league/roster.js'
import { loadCaptain } from '../blood/runtime.js'
import * as astra from './captains/astra.js'
import * as sol from './captains/sol.js'
import * as terra from './captains/terra.js'

// Only reviewed, checked-in modules are executable. A replay file contains
// decisions and a map, never a reference to code to import.
const modules = { astra, sol, terra }
export const captains = roster.map((model) => ({ ...model, ...modules[model.id] }))

// Keep Season 01 and Blood entries from the same model distinct.
export async function practiceCaptain(key) {
  if (key.startsWith('blood/')) return loadCaptain(key.slice(6))
  const crew = captains.find((c) => c.id === key)
  if (!crew) throw new Error('Unknown Salvage captain.')
  return crew
}
