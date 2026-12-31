import { Round } from '../arena/competition.js'
import { freezeArena } from '../arena/frozen.js'
import { arenas } from '../arena/maps.js'
import { entries } from './entries.js'
import { totals, unpack } from './event.js'

const models = entries.map(({ id, model }) => [id, model])
let frozenArenas

function hasFields(value, ...fields) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  )
}

function sameJSON(value, expected) {
  if (expected === null || typeof expected !== 'object') return value === expected
  if (!value || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(expected)) return false
  if (Array.isArray(expected) && value.length !== expected.length) return false
  const keys = Object.keys(expected)
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key) && sameJSON(value[key], expected[key]))
  )
}

function checkScores(scores, map) {
  // Each signal can provide at most one core per 14-second recharge cycle.
  const ceiling = Math.ceil(map.seconds / 14) * map.nodes.reduce((sum, { value }) => sum + value, 0)
  if (
    !Array.isArray(scores) ||
    scores.length !== 2 ||
    ![scores[0], scores[1]].every((score) => Number.isSafeInteger(score) && score >= 0) ||
    scores[0] + scores[1] > ceiling
  )
    throw new Error('Invalid Blood challenge scores.')
}

function decisionsFor(record, map) {
  try {
    const decisions = unpack(map, record.orders)
    for (const fleets of decisions) {
      for (const fleet of fleets) {
        const [a, b, c] = fleet.map(({ target }) => target)
        if ((a >= 0 && (a === b || a === c)) || (b >= 0 && b === c))
          throw new Error('Signals must be unique within a fleet.')
      }
    }
    return decisions
  } catch (error) {
    throw new Error('Invalid Blood challenge orders.', { cause: error })
  }
}

function verifySchedule(schedule, maps, label) {
  if (!hasFields(schedule, 'arenas', 'matches') || !sameJSON(schedule.arenas, maps))
    throw new Error(`The Blood challenge ${label} arenas differ from this edition.`)
  if (!Array.isArray(schedule.matches) || schedule.matches.length !== entries.length)
    throw new Error(`Incomplete Blood challenge ${label} schedule.`)
  for (const [index, { id }] of entries.entries()) {
    const match = schedule.matches[index]
    if (
      !hasFields(match, 'teams', 'rounds') ||
      !sameJSON(match.teams, [id, 'challenger']) ||
      !Array.isArray(match.rounds) ||
      match.rounds.length !== maps.length * 2
    )
      throw new Error(`Incomplete Blood challenge ${label} schedule.`)
    for (const [turn, round] of match.rounds.entries()) {
      const arena = Math.floor(turn / 2)
      if (
        !hasFields(round, 'arena', 'swap', 'scores', 'orders') ||
        round.arena !== arena ||
        round.swap !== turn % 2
      )
        throw new Error(`Invalid round in the Blood challenge ${label} schedule.`)
      checkScores(round.scores, maps[arena])
      decisionsFor(round, maps[arena])
    }
  }
}

export function verifyChallenge(data) {
  if (
    !hasFields(data, 'version', 'mode', 'models', 'moving', 'frozen') ||
    data.version !== 1 ||
    data.mode !== 'challenge'
  )
    throw new Error('Invalid Blood challenge recording.')
  if (!sameJSON(data.models, models))
    throw new Error('The Blood challenge model list differs from this edition.')
  verifySchedule(data.moving, arenas, 'moving')
  frozenArenas ??= arenas.map(freezeArena)
  verifySchedule(data.frozen, frozenArenas, 'frozen')
  return data
}

export function challengeStandings(schedule, arena = -1) {
  return schedule.matches
    .map((match) => {
      const rounds = match.rounds.filter((round) => arena === -1 || round.arena === arena)
      const [points, against] = totals(rounds)
      const row = { id: match.teams[0], match, points, against, wins: 0, draws: 0, losses: 0 }
      for (const { scores, swap } of rounds) {
        const margin = scores[swap] - scores[1 - swap]
        if (margin > 0) row.wins++
        else if (margin < 0) row.losses++
        else row.draws++
      }
      return row
    })
    .sort((a, b) => b.points - b.against - (a.points - a.against))
}

function simulate(record, teams, map, collect) {
  if (!record || (record.swap !== 0 && record.swap !== 1)) throw new Error('Invalid Blood challenge round.')
  if (
    !Array.isArray(teams) ||
    teams.length !== 2 ||
    typeof teams[0]?.command !== 'function' ||
    !teams[1] ||
    (teams[1].command !== undefined && typeof teams[1].command !== 'function')
  )
    throw new Error('A Blood challenge replay requires the official captain.')

  const { swap, scores } = record
  checkScores(scores, map)
  const decisions = decisionsFor(record, map)
  const round = new Round(map)
  try {
    let state = round.observe()
    const frames = collect ? [state] : null
    for (const fleets of decisions) {
      for (const [station, orders] of fleets.entries()) {
        const team = teams[station ^ swap]
        if (!team.command) continue
        const actual = team.command({ team: station, map: round.map, state })
        if (
          !Array.isArray(actual) ||
          actual.length !== 3 ||
          orders.some(
            ({ target, boost }, ship) => target !== actual[ship]?.target || boost !== actual[ship]?.boost,
          )
        )
          throw new Error(
            `The compiled captain disagrees with the recorded orders at second ${state.tick / 60}.`,
          )
      }
      state = round.step(fleets, frames)
    }
    if (scores.some((score, station) => score !== state.scores[station]))
      throw new Error('The score doesn’t match the replay.')
    if (collect) return { swap, scores, decisions, frames }
  } finally {
    round.free()
  }
}

export function checkChallengeRound(record, teams, map) {
  simulate(record, teams, map, false)
}

export function replayChallenge(record, teams, map) {
  return simulate(record, teams, map, true)
}
