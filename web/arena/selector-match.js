import { choices } from './choices.js'
import { Round, validateFleet } from './competition.js'
import { checkTurn, localTurn, modelID } from './selector.js'

// An independent captain on side A. The rival commands its own three ships
// before seeing the selector's decision. Neither side advances the clock.
export async function selectorMatch(map, rival, ask) {
  const model = ask ? modelID : 'offline'
  const teams = [ask ? 'Luna Decisions' : 'Offline reference', rival.label]
  const rounds = []
  let canonical
  for (const swap of [0, 1]) {
    const round = new Round(map)
    try {
      canonical = round.map
      const turns = [],
        decisions = []
      let state = round.observe()
      while (!round.done) {
        const observation = { team: swap, map: canonical, state }
        const options = choices(observation)
        const orders = []
        orders[1 - swap] = validateFleet(
          rival.command(structuredClone({ ...observation, team: 1 - swap })),
          canonical,
        )
        const raw = ask && options.length > 1 ? await ask(observation, options) : localTurn(options)
        const turn = checkTurn(options, raw, model)
        orders[swap] = validateFleet(options.find((p) => p.value === turn.choice).orders, canonical)
        turns.push(turn)
        decisions.push(orders)
        state = round.step(orders)
      }
      rounds.push({ swap, scores: state.scores, decisions, selector: { version: 1, model, turns } })
    } finally {
      round.free()
    }
  }
  return { version: 1, mode: 'salvage', teams, map: canonical, rounds }
}
