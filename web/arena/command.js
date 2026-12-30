// Command matches ask each model for a short queue of pickups for each ship.
// Signals on the chart and in the captain's briefing are numbered from one.
export function checkPlan(plan, map) {
  if (
    !plan ||
    Object.keys(plan).length !== 2 ||
    typeof plan.radio !== 'string' ||
    !plan.radio.trim() ||
    [...plan.radio].length > 160 ||
    /\p{Cc}/u.test(plan.radio) ||
    !Array.isArray(plan.ships) ||
    plan.ships.length !== 3
  )
    throw new Error('A fleet plan must contain a radio call and three flight plans.')
  for (const ship of plan.ships) {
    if (
      !ship ||
      Object.keys(ship).length !== 2 ||
      typeof ship.boost !== 'boolean' ||
      !Array.isArray(ship.route) ||
      ship.route.length !== 3 ||
      !ship.route.every((n) => Number.isInteger(n) && n >= 1 && n <= map.nodes.length)
    )
      throw new Error('Each flight plan needs three valid signal numbers and a boost permission.')
  }
  return plan
}

// The same queue logic turns both plans into orders. Empty ships hold their
// target until they collect a core, even if a rival gets there first.
export function dispatch(map, state, plans) {
  if (!Array.isArray(plans) || plans.length !== 2) throw new Error('Two fleet plans are required.')
  for (const plan of plans) checkPlan(plan, map)
  const next = Array(6).fill(0)
  const loaded = state.ships.map((s) => Boolean(s.cargo))
  return (observation) =>
    plans.map((plan, side) =>
      plan.ships.map(({ route, boost }, index) => {
        const slot = 2 * index + side
        const carrying = Boolean(observation.ships[slot].cargo)
        if (carrying && !loaded[slot]) next[slot] = (next[slot] + 1) % route.length
        loaded[slot] = carrying
        return { target: carrying ? -1 : route[next[slot]] - 1, boost }
      }),
    )
}

// Validate every derived order as well as the public score before showing a
// time-stamped radio call. Ordinary Salvage duels have no model briefings.
export function checkCommands(map, { briefings, decisions, frames }) {
  if (briefings === undefined) return
  if (!Array.isArray(briefings) || !briefings.length || briefings.length > map.seconds)
    throw new Error('Invalid command log.')
  let cursor = 0,
    readOrders
  for (let second = 0; second < map.seconds; second++) {
    const state = frames[second * 10]
    const item = briefings[cursor]
    if (item?.tick === state.tick) {
      readOrders = dispatch(map, state, item.plans)
      cursor++
    }
    if (!readOrders) throw new Error('Missing opening fleet plans.')
    const orders = readOrders(state)
    for (const [side, ships] of orders.entries())
      for (const [i, ship] of ships.entries()) {
        const flown = decisions[second][side][i]
        if (ship.target !== flown.target || ship.boost !== flown.boost)
          throw new Error('The recorded orders disagree with the fleet plans.')
      }
  }
  if (cursor !== briefings.length) throw new Error('Unexpected fleet plan time.')
}
