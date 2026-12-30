import { Simulation, validate } from '../pkg/engine.js'

const SENSORS = new Set([
  'speed',
  'energy',
  'place',
  'lap',
  'progress',
  'offset',
  'heading',
  'bend100',
  'bend250',
  'bend500',
  'curve',
  'pad',
  'gap',
  'side',
])
const POINTS = [10, 6, 4, 3, 2, 1]
const STEP_TICKS = 15
const MAX_TICKS = 180 * 60
const MISSING = 99999

function object(value, path, allowed, required = allowed) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    throw new Error(`${path} must be a JSON object`)
  }
  for (const key of Reflect.ownKeys(value)) {
    if (!allowed.includes(key)) throw new Error(`${path} contains unknown field “${String(key)}”`)
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor.enumerable || !('value' in descriptor))
      throw new Error(`${path}.${key} must be a JSON value`)
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw new Error(`${path}.${key} is required`)
  }
}

function number(value, path, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(
      `${path} must be a finite number${Number.isFinite(min) && Number.isFinite(max) ? ` from ${min} to ${max}` : ''}`,
    )
  }
  return value
}

function boolean(value, path) {
  if (typeof value !== 'boolean') throw new Error(`${path} must be true or false`)
  return value
}

function text(value, path, max) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > max) {
    throw new Error(`${path} must contain 1 to ${max} characters`)
  }
  return value.trim()
}

function settings(value, path, partial = false) {
  const keys = ['pace', 'lane', 'boost']
  object(value, path, keys, partial ? [] : keys)
  if (partial && !Object.keys(value).length) throw new Error(`${path} must change pace, lane or boost`)
  const result = {}
  if (Object.hasOwn(value, 'pace')) result.pace = number(value.pace, `${path}.pace`, 0, 1)
  if (Object.hasOwn(value, 'lane')) result.lane = number(value.lane, `${path}.lane`, -1, 1)
  if (Object.hasOwn(value, 'boost')) result.boost = boolean(value.boost, `${path}.boost`)
  return result
}

/** Validate the complete declarative format and return an independent JSON value. */
export function validatePolicy(policy) {
  object(policy, 'Policy', ['name', 'strategy', 'ships'])
  const name = text(policy.name, 'Policy.name', 24)
  if (/\p{Cc}/u.test(name)) throw new Error('Policy.name must not include control characters')
  const strategy = text(policy.strategy, 'Policy.strategy', 240)
  if (!Array.isArray(policy.ships) || policy.ships.length !== 3)
    throw new Error('Policy.ships must contain exactly three ships')
  const ships = Array.from(policy.ships, (ship, index) => {
    const path = `Policy.ships[${index}]`
    object(ship, path, ['pace', 'lane', 'boost', 'rules'])
    const defaults = settings({ pace: ship.pace, lane: ship.lane, boost: ship.boost }, path)
    if (!Array.isArray(ship.rules) || ship.rules.length > 10)
      throw new Error(`${path}.rules must contain 0 to 10 rules`)
    const rules = Array.from(ship.rules, (rule, ruleIndex) => {
      const rulePath = `${path}.rules[${ruleIndex}]`
      object(rule, rulePath, ['if', 'set'])
      if (!Array.isArray(rule.if) || rule.if.length !== 3)
        throw new Error(`${rulePath}.if must be [sensor, comparison, threshold]`)
      const [sensor, comparison, threshold] = rule.if
      if (!SENSORS.has(sensor)) throw new Error(`${rulePath}.if uses an unknown sensor`)
      if (comparison !== '<' && comparison !== '>')
        throw new Error(`${rulePath}.if comparison must be < or >`)
      return {
        if: [sensor, comparison, number(threshold, `${rulePath}.if threshold`)],
        set: settings(rule.set, `${rulePath}.set`, true),
      }
    })
    return { ...defaults, rules }
  })
  return { name, strategy, ships }
}

function decideValidated(policy, observation, team) {
  if (team !== 0 && team !== 1) throw new Error('Team must be 0 or 1')
  if (!observation || !Array.isArray(observation.ships)) throw new Error('Observation must contain ships')
  return policy.ships.map((controller, index) => {
    const ship = observation.ships.find((candidate) => candidate.team === team && candidate.index === index)
    if (!ship) throw new Error(`Observation is missing team ${team}, ship ${index}`)
    // A previous decision never becomes this ship's defaults.
    const order = { pace: controller.pace, lane: controller.lane, boost: controller.boost, reset: false }
    for (const rule of controller.rules) {
      const [sensor, comparison, threshold] = rule.if
      const value = number(ship[sensor], `Observation ${sensor}`)
      if (comparison === '<' ? value < threshold : value > threshold) Object.assign(order, rule.set)
    }
    return order
  })
}

/** Evaluate all matching rules in order, without executing submitted code. */
export function decide(policy, observation, team) {
  return decideValidated(validatePolicy(policy), observation, team)
}

function orders(value, path) {
  if (!Array.isArray(value) || value.length !== 3)
    throw new Error(`${path} must contain exactly three ship orders`)
  return Array.from(value, (order, index) => {
    const orderPath = `${path}[${index}]`
    object(order, orderPath, ['pace', 'lane', 'boost', 'reset'], ['pace', 'lane', 'boost'])
    if (Object.hasOwn(order, 'reset') && order.reset !== false)
      throw new Error(`${orderPath}.reset must be false`)
    return {
      ...settings({ pace: order.pace, lane: order.lane, boost: order.boost }, orderPath),
      reset: false,
    }
  })
}

/** A six-ship heat. Teams alternate slots and retain front-to-back ship indices. */
export class Heat {
  constructor(track, swap = 0) {
    if (swap !== 0 && swap !== 1) throw new Error('Grid swap must be 0 or 1')
    this.track = JSON.parse(validate(JSON.stringify(track)))
    this.swap = swap
    this.sim = new Simulation(JSON.stringify(this.track), 6, 0)
    if (typeof this.sim.sensors !== 'function' || typeof this.sim.advance !== 'function') {
      this.free()
      throw new Error('The racing engine needs sensors and advance support. Rebuild the WebAssembly module.')
    }
  }

  assertLive() {
    if (!this.sim) throw new Error('This heat has been freed')
  }

  observe() {
    this.assertLive()
    const ships = JSON.parse(this.sim.ships())
    const sensors = JSON.parse(this.sim.sensors())
    if (ships.length !== 6 || sensors.length !== 6)
      throw new Error('A competition heat must contain six ships')
    const observed = ships.map((ship, slot) => {
      const team = (slot + this.swap) % 2
      const geometry = sensors[slot]
      const [bend100, bend250, bend500] = geometry.bends
      let gap = MISSING,
        side = 0,
        rival = null
      for (let other = 0; other < ships.length; other++) {
        if ((other + this.swap) % 2 === team) continue
        const distance = ships[other].course_distance - ship.course_distance
        if (distance >= 0 && (rival === null || distance < gap)) {
          gap = distance
          side = sensors[other].offset
          rival = other
        }
      }
      return {
        ...ship,
        slot,
        team,
        index: Math.floor(slot / 2),
        speed: Math.hypot(ship.vx, ship.vy),
        offset: geometry.offset,
        heading: geometry.heading,
        bend100,
        bend250,
        bend500,
        curve: Math.max(Math.abs(bend100), Math.abs(bend250), Math.abs(bend500)),
        pad: geometry.next_pad === null ? MISSING : geometry.next_pad,
        gap,
        side,
        rival,
      }
    })
    return { tick: this.sim.tick, ships: observed }
  }

  step(teamOrders) {
    this.assertLive()
    if (!Array.isArray(teamOrders) || teamOrders.length !== 2) throw new Error('Provide orders for two teams')
    const canonical = Array.from(teamOrders, (value, team) => orders(value, `Team ${team} orders`))
    if (!this.done) {
      const slots = Array.from(
        { length: 6 },
        (_, slot) => canonical[(slot + this.swap) % 2][Math.floor(slot / 2)],
      )
      this.sim.advance(JSON.stringify(slots), STEP_TICKS)
    }
    return this.observe()
  }

  get done() {
    this.assertLive()
    return this.sim.tick >= MAX_TICKS || JSON.parse(this.sim.ships()).every((ship) => ship.finished !== null)
  }

  results() {
    this.assertLive()
    return JSON.parse(this.sim.ships()).map((ship, slot) => ({
      team: (slot + this.swap) % 2,
      index: Math.floor(slot / 2),
      place: ship.place,
      finished: ship.finished,
      points: ship.finished === null ? 0 : POINTS[ship.place - 1],
    }))
  }

  free() {
    if (!this.sim) return
    this.sim.free()
    this.sim = null
  }
}

/** Run a deterministic heat; collected frames include the initial and final state. */
export function runHeat(track, policies, swap = 0, collect = false) {
  if (!Array.isArray(policies) || policies.length !== 2) throw new Error('Provide exactly two policies')
  const controllers = Array.from(policies, validatePolicy)
  const heat = new Heat(track, swap)
  const frames = []
  try {
    let observation = heat.observe()
    while (!heat.done) {
      const nextOrders = controllers.map((policy, team) => decideValidated(policy, observation, team))
      if (collect) frames.push({ ...observation, orders: nextOrders })
      observation = heat.step(nextOrders)
    }
    // The finish frame shows the last accepted decision, never an unflown order.
    if (collect) frames.push({ ...observation, orders: frames.at(-1).orders })
    return { swap, results: heat.results(), tick: observation.tick, frames }
  } finally {
    heat.free()
  }
}

// Each 15-tick turn has six [pace, lane, boost] tuples, in team then ship
// order. Slot order would change between the two sides of a pairing.
export function recordedHeat({ swap, results, tick, frames }) {
  if (frames.length !== tick / STEP_TICKS + 1) throw new Error('Missing replay frames')
  const decisions = frames
    .slice(0, -1)
    .map((frame) => frame.orders.flat().map(({ pace, lane, boost }) => [pace, lane, Number(boost)]))
  return { swap, results, tick, decisions }
}

export function replaySeasonHeat(track, policies, record) {
  const replay = runHeat(track, policies, record.swap, true)
  const actual = recordedHeat(replay)
  if (
    actual.tick !== record.tick ||
    JSON.stringify(actual.results) !== JSON.stringify(record.results) ||
    JSON.stringify(actual.decisions) !== JSON.stringify(record.decisions)
  ) {
    throw new Error(
      'The replay differs from the recorded orders or finishes. Check the engine and the season files.',
    )
  }
  return replay
}
