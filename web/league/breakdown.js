import { escapeHTML as esc } from '../ui.js'

const count = (value, label, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > max)
    throw Error(`Invalid ${label} in round breakdown`)
  return value
}

/**
 * Totals in captain/team order. Frames and decisions use physical station order;
 * swap maps those stations back to the two teams shown beside the replay.
 * Delivery counts require the normal replay's 0.1-second frame sampling.
 */
export function stats(round) {
  if (
    !round ||
    ![0, 1].includes(round.swap) ||
    !Array.isArray(round.frames) ||
    !round.frames.length ||
    !Array.isArray(round.decisions) ||
    !Array.isArray(round.scores) ||
    round.scores.length !== 2
  ) {
    throw Error('Round breakdown needs a complete Salvage replay')
  }
  const sides = [0, 1].map((side) => ({
    side,
    banked: count(round.scores[side], 'score'),
    deliveries: 0,
    deliveredValue: 0,
    meanCoreValue: null,
    cargoAtEnd: 0,
    carryingShips: 0,
    signalChanges: 0,
  }))
  let previous
  for (const frame of round.frames) {
    if (!Array.isArray(frame.ships) || frame.ships.length !== 6)
      throw Error('Round breakdown needs six ships per frame')
    count(frame.tick, 'frame tick')
    if (previous && frame.tick <= previous.tick) throw Error('Round breakdown frames must be in time order')
    frame.ships.forEach((ship, slot) => {
      count(ship.banked, 'banked points')
      count(ship.cargo, 'cargo', 5)
      if (!previous) {
        if (ship.banked !== 0 || frame.tick !== 0)
          throw Error('Round breakdown frames must start before the first delivery')
        return
      }
      const amount = ship.banked - previous.ships[slot].banked
      if (amount < 0) throw Error('Banked points cannot decrease in a round breakdown')
      if (!amount) return
      // A sparse recording can merge deliveries, so do not invent a core count.
      if (frame.tick - previous.tick > 6 || amount > 5)
        throw Error('Delivery counts need the full replay frames')
      sides[slot % 2].deliveries++
      sides[slot % 2].deliveredValue += amount
    })
    previous = frame
  }
  previous.ships.forEach((ship, slot) => {
    const side = sides[slot % 2]
    side.cargoAtEnd += ship.cargo
    if (ship.cargo) side.carryingShips++
  })
  for (const side of sides) {
    if (side.deliveredValue !== side.banked)
      throw Error('Round breakdown scores differ from the recorded deliveries')
    side.meanCoreValue = side.deliveries ? side.deliveredValue / side.deliveries : null
  }
  let priorOrders
  for (const orders of round.decisions) {
    if (
      !Array.isArray(orders) ||
      orders.length !== 2 ||
      orders.some((fleet) => !Array.isArray(fleet) || fleet.length !== 3)
    ) {
      throw Error('Round breakdown needs three orders per station')
    }
    orders.forEach((fleet, side) =>
      fleet.forEach((order, ship) => {
        if (!order || !Number.isSafeInteger(order.target) || order.target < -1)
          throw Error('Invalid target in round breakdown')
        const before = priorOrders?.[side][ship].target
        if (before >= 0 && order.target >= 0 && before !== order.target) sides[side].signalChanges++
      }),
    )
    priorOrders = orders
  }
  return [0, 1].map((team) => ({ team, ...sides[team ^ round.swap] }))
}

function color(value, team) {
  return typeof value === 'string' && /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)
    ? value
    : ['#ff7435', '#45d6f5'][team]
}

/** A static comparison that can sit inside #replay or below the broadcast. */
export function breakdown(round, teams) {
  if (
    !Array.isArray(teams) ||
    teams.length !== 2 ||
    teams.some((team) => !team || typeof (team.label || team.name) !== 'string')
  ) {
    throw Error('Round breakdown needs two named teams')
  }
  const totals = stats(round)
  const row = (label, description, value) =>
    `<tr><th scope="row">${label}<span>${description}</span></th>${totals.map((total, team) => `<td style="--crew:${color(teams[team].color, team)}">${value(total)}</td>`).join('')}</tr>`
  return `<section class="salvage-breakdown" aria-label="Round breakdown">
    <header><h2>Round breakdown</h2><p>Each column covers all three ships. Only deliveries completed before the clock runs out count toward the score.</p></header>
    <table>
      <thead><tr><th scope="col">This round</th>${teams.map((team, index) => `<th scope="col" class="sb-team" style="--crew:${color(team.color, index)}">${esc(team.label || team.name)}</th>`).join('')}</tr></thead>
      <tbody>
        ${row('Core deliveries', 'Cores returned to a station', (total) => `<strong>${total.deliveries}</strong><span>${total.banked} points banked</span>`)}
        ${row('Mean core value', 'Points per delivered core', (total) => `<strong>${total.meanCoreValue === null ? '—' : esc(total.meanCoreValue.toFixed(1))}</strong><span>${total.meanCoreValue === null ? 'No deliveries' : 'points / core'}</span>`)}
        ${row('Cargo at full time', 'Value still aboard', (total) => `<strong>${total.cargoAtEnd}<small> pts</small></strong><span>${total.carryingShips} ${total.carryingShips === 1 ? 'ship' : 'ships'} carrying</span>`)}
        ${row('Signal switches', 'Direct signal-to-signal orders', (total) => `<strong>${total.signalChanges}</strong>`)}
      </tbody>
    </table>
    <p class="sb-note">A switch counts when a ship changes from one signal to another without an order to return home in between.</p>
  </section>`
}

// Find the first frame of the final uninterrupted lead (or tie). Deliveries
// in the same sampled frame share a score, so never infer their relative order.
export function turningPoint(frames) {
  const leader = ({ scores: [a, b] }) => Math.sign(a - b)
  const result = leader(frames.at(-1))
  const before = frames.findLastIndex((f) => leader(f) !== result)
  if (before < 0) return null
  const prev = frames[before],
    now = frames[before + 1]
  const side = result === 0 ? Number(leader(prev) === 1) : Number(result === -1)
  const slot = now.ships.findIndex((ship, i) => i % 2 === side && ship.banked > prev.ships[i].banked)
  return slot === -1 ? null : { tick: now.tick, slot, draw: result === 0 }
}
