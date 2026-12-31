const PICKUP_RADIUS = 150
const BANK_RADIUS = 360
const CRUISE = 740
const ACCELERATION = 650
const TURN_RATE = 2.4
const BOOST_FLAG = 1_000_000
const NO_RIVAL = 9999

function approach(ship, x, y, radius) {
  const dx = x - ship.x
  const dy = y - ship.y
  const distance = Math.hypot(dx, dy)
  if (distance <= radius) return { seconds: 0, distance }

  const heading = Math.atan2(dy, dx)
  const turn = heading - ship.angle
  const turnTime = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) / TURN_RATE
  const projected = (ship.vx * dx + ship.vy * dy) / distance
  const speed = Math.max(-CRUISE, Math.min(CRUISE, projected))
  const accelerationTime = (CRUISE - speed) / ACCELERATION
  const accelerationDistance = ((speed + CRUISE) * accelerationTime) / 2
  const travel = distance - radius
  const straightTime =
    travel <= accelerationDistance
      ? (Math.sqrt(speed ** 2 + 2 * ACCELERATION * travel) - speed) / ACCELERATION
      : accelerationTime + (travel - accelerationDistance) / CRUISE
  // Steering and acceleration overlap. This is a direct estimate for ranking, before any wall detours.
  return { seconds: straightTime + turnTime / 2, distance }
}

function returnTime(ship, node, distance, homeX, homeY) {
  if (distance <= PICKUP_RADIUS) return approach(ship, homeX, homeY, BANK_RADIUS).seconds

  const dx = (node.x - ship.x) / distance
  const dy = (node.y - ship.y) / distance
  // At pickup the navigator is braking toward the signal. Carry that approach momentum into the turn home.
  const pickup = {
    x: node.x - dx * PICKUP_RADIUS,
    y: node.y - dy * PICKUP_RADIUS,
    vx: dx * 315,
    vy: dy * 315,
    angle: Math.atan2(dy, dx),
  }
  return approach(pickup, homeX, homeY, BANK_RADIUS).seconds
}

function conflicts(a, b) {
  return a.target >= 0 && a.target === b.target
}

function assign(bids, homeOrders) {
  const candidates = bids.map((options, ship) => [
    // At most two better signals can be taken by other ships. Keep the best three, including tie preference.
    ...options
      .sort((a, b) => b.score - a.score || a.target - b.target)
      .slice(0, 3)
      .sort((a, b) => a.target - b.target),
    { ...homeOrders[ship], score: 0 },
  ])
  let best = -1
  let assignment
  // Across equal fleet scores, prefer the lowest signal for each ship in ship order, with home last.
  for (const first of candidates[0]) {
    for (const second of candidates[1]) {
      if (conflicts(first, second)) continue
      for (const third of candidates[2]) {
        if (conflicts(first, third) || conflicts(second, third)) continue
        const score = first.score + second.score + third.score
        if (score > best) {
          best = score
          assignment = [first, second, third]
        }
      }
    }
  }
  return assignment.map(({ target, boost }) => ({ target, boost }))
}

export function commandWithBids(bid, { team, map, state }, inspect) {
  if (typeof bid !== 'function') throw new TypeError('The captain must export a bid function.')

  const fleet = [state.ships[team], state.ships[team + 2], state.ships[team + 4]]
  const other = 1 - team
  const rivals = [state.ships[other], state.ships[other + 2], state.ships[other + 4]].filter(
    (ship) => !ship.cargo,
  )
  const [homeX, homeY] = map.bases[team]
  const remaining = Math.max(0, Math.floor((map.seconds * 60 - state.tick) / 6))
  const homeOrders = fleet.map((ship) => ({
    target: -1,
    boost: ship.cargo > 0 && ship.energy >= 0.25 && Math.hypot(ship.x - homeX, ship.y - homeY) >= 1100,
  }))
  const signals = map.nodes.map((node, target) => ({
    node,
    ready: Math.ceil(state.cooldowns[target] / 6),
    rival: Math.min(
      NO_RIVAL,
      ...rivals.map((ship) => Math.round(approach(ship, node.x, node.y, PICKUP_RADIUS).seconds * 10)),
    ),
    traffic: rivals.filter((ship) => ship.target === target).length,
  }))

  const bids = fleet.map((ship, index) => {
    if (ship.cargo) return []
    const energy = Math.round(ship.energy * 100)
    return signals.flatMap(({ node, ready, rival, traffic }, target) => {
      const { seconds, distance } = approach(ship, node.x, node.y, PICKUP_RADIUS)
      const eta = Math.round(seconds * 10)
      const back = Math.round(returnTime(ship, node, distance, homeX, homeY) * 10)
      const staying = Number(ship.target === target)
      const result = bid(
        index,
        target,
        node.value,
        eta,
        back,
        ready,
        rival,
        energy,
        remaining,
        staying,
        traffic,
      )
      if (!Number.isInteger(result) || result < 0 || result >= 2 * BOOST_FLAG)
        throw new RangeError(
          `Invalid bid for ship ${index}, signal ${target}. Expected an integer from 0 to 1999999.`,
        )
      const boost = result >= BOOST_FLAG
      const score = result % BOOST_FLAG
      inspect?.({
        ship: index,
        target,
        value: node.value,
        eta,
        back,
        ready,
        rival,
        energy,
        remaining,
        staying,
        traffic,
        score,
        boost,
      })
      return score > 0 ? [{ target, boost, score }] : []
    })
  })
  return assign(bids, homeOrders)
}
