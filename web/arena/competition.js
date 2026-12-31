import { ArenaSimulation, validateArena } from '../pkg/engine.js'
import { verifySelector } from './selector.js'
import { checkCommands } from './command.js'

export function validateFleet(orders, map) {
  if (!Array.isArray(orders) || orders.length !== 3) throw new Error('Each captain must give three orders.')
  return Array.from(orders, (o, i) => {
    if (
      !o ||
      typeof o !== 'object' ||
      Object.keys(o).length !== 2 ||
      !Number.isInteger(o.target) ||
      o.target < -1 ||
      o.target >= map.nodes.length ||
      typeof o.boost !== 'boolean'
    ) {
      throw new Error(`Invalid target or boost for ship ${i + 1}.`)
    }
    return { target: o.target, boost: o.boost }
  })
}

// Hide integrator internals and routing memory from competitors.
export function publicState(state) {
  const { tick, scores, cooldowns, walls } = state
  const ships = state.ships.map(({ x, y, vx, vy, angle, boosting, energy, cargo, banked, target }) => ({
    x,
    y,
    vx,
    vy,
    angle,
    boosting,
    energy,
    cargo,
    banked,
    target,
  }))
  return { tick, scores, ships, cooldowns, walls }
}

export class Round {
  constructor(map) {
    const json = validateArena(JSON.stringify(map))
    this.map = JSON.parse(json)
    this.sim = new ArenaSimulation(json)
  }
  observe() {
    return publicState(JSON.parse(this.sim.state()))
  }
  get done() {
    return this.sim.tick >= this.map.seconds * 60
  }
  step(orders, frames) {
    if (this.done) throw new Error('Round has finished.')
    if (!Array.isArray(orders) || orders.length !== 2) throw new Error('A round needs two fleets.')
    const sides = Array.from(orders, (o) => validateFleet(o, this.map))
    const controls = JSON.stringify(Array.from({ length: 6 }, (_, slot) => sides[slot % 2][slot >> 1]))
    if (frames) {
      // Store a frame every tenth of a second for scrubbing without rewinding
      // the physics, including exact ship positions and gate locations.
      for (let i = 0; i < 10; i++) {
        this.sim.advance(controls, 6)
        frames.push(this.observe())
      }
      return frames.at(-1)
    }
    this.sim.advance(controls, 60)
    return this.observe()
  }
  free() {
    this.sim.free()
  }
}

export function playRound(map, crews, swap, collect = false) {
  const round = new Round(map)
  const decisions = [],
    frames = []
  try {
    let state = round.observe()
    if (collect) frames.push(state)
    while (!round.done) {
      const orders = [0, 1].map((team) => {
        const crew = crews[(team + swap) % 2]
        const observation = structuredClone({ team, map: round.map, state })
        return validateFleet(crew.command(observation), round.map)
      })
      decisions.push(orders)
      state = round.step(orders, collect ? frames : null)
    }
    const result = { swap, scores: state.scores, decisions }
    if (collect) result.frames = frames
    return result
  } finally {
    round.free()
  }
}

export function replayRound(map, record, swap) {
  if (
    record?.swap !== swap ||
    !Array.isArray(record.decisions) ||
    record.decisions.length !== map.seconds ||
    !Array.isArray(record.scores) ||
    record.scores.length !== 2
  )
    throw new Error('Invalid Salvage round.')
  const round = new Round(map)
  try {
    const frames = [round.observe()]
    for (const orders of record.decisions) round.step(orders, frames)
    if (!record.scores.every((score, i) => score === frames.at(-1).scores[i]))
      throw new Error('The score doesn’t match the replay.')
    const replay = { ...record, frames }
    checkCommands(round.map, replay)
    verifySelector(round.map, replay)
    return replay
  } finally {
    round.free()
  }
}

export function replaySalvage(text) {
  if (typeof text !== 'string' || text.length > 524288 || new TextEncoder().encode(text).length > 524288)
    throw new Error('Salvage recordings are limited to 512 KiB.')
  const data = JSON.parse(text)
  if (
    data?.version !== 1 ||
    data.mode !== 'salvage' ||
    !Array.isArray(data.teams) ||
    data.teams.length !== 2 ||
    !data.teams.every((n) => typeof n === 'string' && n.trim() && n.length <= 128 && !/\p{Cc}/u.test(n)) ||
    !Array.isArray(data.rounds) ||
    data.rounds.length !== 2
  )
    throw new Error('Invalid Salvage recording.')
  if (data.rounds[0]?.selector?.model !== data.rounds[1]?.selector?.model)
    throw Error('The selector must be the same in both rounds.')
  const map = JSON.parse(validateArena(JSON.stringify(data.map)))
  return { teams: data.teams, map, rounds: data.rounds.map((r, i) => replayRound(map, r, i)) }
}
