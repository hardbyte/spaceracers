import { roster } from '../league/roster.js'
import * as astra from './captains/astra.js'
import * as sol from './captains/sol.js'
import * as terra from './captains/terra.js'

// Only reviewed, checked-in modules are executable. A replay file contains
// decisions and a map, never a reference to code to import.
const modules = { astra, sol, terra }
export const captains = roster.map((model) => ({ ...model, ...modules[model.id] }))
