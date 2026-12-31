const PROFILES = [
  {
    value: 'nearby',
    description: 'Favor short trips to signals that will be ready on arrival.',
    rank: ({ rate, value }) => rate * (1 + 0.18 * value),
  },
  {
    value: 'high_value',
    description: 'Prioritize higher-value cores with time to bring them home.',
    rank: ({ rate, value }) => rate * value ** 1.35,
  },
  {
    value: 'contest',
    description: 'Race rivals to contested signals your fleet can reach first.',
    rank: ({ rate, value, contest }) => rate * (1 + 0.25 * value) * contest,
  },
  {
    value: 'continue',
    description: 'Keep viable targets to avoid losing time changing course.',
    rank: ({ rate, value, retained }) => rate * (1 + 0.25 * value) * (retained ? 2 : 1),
  },
]

// Rough travel estimates rank pickups. The onboard navigator flies the route.
function approach(ship, node) {
  const dx = node.x - ship.x
  const dy = node.y - ship.y
  const distance = Math.hypot(dx, dy)
  if (distance <= 150) return 0
  const forward = (ship.vx * dx + ship.vy * dy) / (distance * 700)
  const approachDelay = 1 - Math.max(-1, Math.min(1, forward)) * 0.75
  return approachDelay + (distance - 150) / 700
}

function sharesTarget(a, b) {
  return a.target >= 0 && a.target === b.target
}

function assign(bids, homeOrders, rank) {
  // With three pilots, at most two better signals can be taken by teammates.
  const ranked = bids.map((options, index) => [
    ...options
      .map((bid) => ({ target: bid.target, boost: bid.boost, score: rank(bid) }))
      .sort((a, b) => b.score - a.score || a.target - b.target)
      .slice(0, 3),
    { ...homeOrders[index], score: 0 },
  ])
  let best = -Infinity
  let orders
  for (const first of ranked[0]) {
    for (const second of ranked[1]) {
      if (sharesTarget(first, second)) continue
      for (const third of ranked[2]) {
        if (sharesTarget(first, third) || sharesTarget(second, third)) continue
        const score = first.score + second.score + third.score
        if (score > best) {
          best = score
          orders = [first, second, third]
        }
      }
    }
  }
  return orders.map(({ target, boost }) => ({ target, boost }))
}

export function choices({ team, map, state }) {
  const slots = [team, team + 2, team + 4]
  const fleet = slots.map((slot) => state.ships[slot])
  const rivals = slots.map((slot) => state.ships[slot ^ 1]).filter((ship) => !ship.cargo)
  const [homeX, homeY] = map.bases[team]
  const remaining = map.seconds - state.tick / 60
  const homeOrders = fleet.map((ship) => ({
    target: -1,
    boost: ship.cargo > 0 && ship.energy >= 0.25 && Math.hypot(ship.x - homeX, ship.y - homeY) >= 1100,
  }))
  const signals = map.nodes.map((node, target) => {
    const cooldown = state.cooldowns[target] / 60
    const homeDistance = Math.hypot(node.x - homeX, node.y - homeY)
    const returnTime = 1.4 + Math.max(0, homeDistance - 360) / 700
    const rivalArrival = Math.max(cooldown, Math.min(...rivals.map((ship) => approach(ship, node))))
    const rivalCommitted = rivals.some((ship) => ship.target === target)
    return { node, cooldown, returnTime, rivalArrival, rivalCommitted }
  })

  const bids = fleet.map((ship) => {
    if (ship.cargo || remaining <= 0) return []
    return signals.flatMap(({ node, cooldown, returnTime, rivalArrival, rivalCommitted }, target) => {
      const arrival = approach(ship, node)
      const pickup = Math.max(arrival, cooldown)
      const bankAt = pickup + returnTime
      if (bankAt > remaining + 1) return []
      const margin = rivalArrival - pickup
      const traffic = rivalCommitted && margin < -1.25 ? 0.45 : 1
      const timeBuffer = Math.max(0.25, Math.min(1, (remaining - bankAt + 3) / 8))
      const retained = ship.target === target
      const contest = margin >= -0.65 && margin <= 4 ? (rivalCommitted ? 2.1 : 1.55) : 1
      return [
        {
          target,
          value: node.value,
          boost: ship.energy >= 0.5 && arrival >= 2.5 && cooldown <= arrival + 1,
          rate: (traffic * timeBuffer * (retained ? 1.12 : 1)) / (2 + bankAt),
          retained,
          contest,
        },
      ]
    })
  })

  const seen = new Set()
  const plans = []
  for (const { value, description, rank } of PROFILES) {
    const orders = assign(bids, homeOrders, rank)
    const key = JSON.stringify(orders)
    if (seen.has(key)) continue
    seen.add(key)
    plans.push({ value, description, orders })
  }
  return plans
}
