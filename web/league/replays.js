import { validate } from '../pkg/engine.js'
import { Heat, runHeat, validatePolicy } from './competition.js'

export const MAX_REPLAY_BYTES = 2 * 1024 * 1024
const STEP_TICKS = 15
const MAX_TICKS = 180 * 60
const TRACK_FIELDS = ['name', 'theme', 'width', 'laps', 'points', 'boosts']

function hasFields(value, fields) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  )
}

function validName(name) {
  return (
    typeof name === 'string' &&
    name.length <= 128 &&
    name.trim().length > 0 &&
    [...name].length <= 64 &&
    !/\p{Cc}/u.test(name)
  )
}

function canonicalTrack(track) {
  if (
    !hasFields(track, track?.gates === undefined ? TRACK_FIELDS : [...TRACK_FIELDS, 'gates']) ||
    !validName(track.name) ||
    track.laps !== 1 ||
    !Number.isFinite(track.width) ||
    !Number.isInteger(track.theme) ||
    !Array.isArray(track.points) ||
    track.points.length < 5 ||
    track.points.length > 40 ||
    !track.points.every(
      (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite),
    ) ||
    !Array.isArray(track.boosts) ||
    track.boosts.length > track.points.length ||
    !track.boosts.every(Number.isInteger)
  ) {
    throw new Error('Invalid single-lap circuit')
  }
  return JSON.parse(validate(JSON.stringify(track)))
}

function score(names, heats) {
  const teams = names.map((name) => ({ name, points: 0 }))
  for (const { results } of heats) {
    for (const racer of results) teams[racer.team].points += racer.points
  }
  return teams
}

function replayHeat(track, recorded, swap) {
  if (
    !hasFields(recorded, ['swap', 'finishTick', 'results', 'decisions']) ||
    recorded.swap !== swap ||
    !Number.isInteger(recorded.finishTick) ||
    recorded.finishTick < STEP_TICKS ||
    recorded.finishTick > MAX_TICKS ||
    recorded.finishTick % STEP_TICKS !== 0 ||
    !Array.isArray(recorded.decisions) ||
    recorded.decisions.length !== recorded.finishTick / STEP_TICKS ||
    !Array.isArray(recorded.results) ||
    recorded.results.length !== 6
  ) {
    throw new Error(`Invalid heat ${swap + 1} header or decision count`)
  }

  const heat = new Heat(track, swap)
  try {
    const frames = []
    let observation = heat.observe()
    for (const decision of recorded.decisions) {
      if (heat.done || !hasFields(decision, ['tick', 'orders']) || decision.tick !== observation.tick) {
        throw new Error(`Unexpected decision at tick ${observation.tick} in heat ${swap + 1}`)
      }
      const { orders } = decision
      if (
        !Array.isArray(orders) ||
        orders.length !== 2 ||
        orders.some(
          (team) => !Array.isArray(team) || team.length !== 3 || team.some((order) => order?.reset !== false),
        )
      ) {
        throw new Error(`Invalid orders at tick ${observation.tick} in heat ${swap + 1}`)
      }
      frames.push({ ...observation, orders })
      observation = heat.step(orders)
    }
    if (!heat.done || recorded.finishTick !== observation.tick) {
      throw new Error(`Heat ${swap + 1} did not finish at its recorded tick`)
    }
    const results = heat.results()
    if (
      !results.every((result, index) => {
        const claimed = recorded.results[index]
        return (
          hasFields(claimed, Object.keys(result)) &&
          Object.entries(result).every(([key, value]) => claimed[key] === value)
        )
      })
    ) {
      throw new Error(`Results do not match the replayed heat ${swap + 1}`)
    }
    frames.push({ ...observation, orders: frames.at(-1).orders })
    return { swap, results, tick: observation.tick, frames }
  } finally {
    heat.free()
  }
}

export function replayDuel(text) {
  if (typeof text !== 'string') throw new Error('Provide a JSON transcript')
  if (text.length > MAX_REPLAY_BYTES || new TextEncoder().encode(text).length > MAX_REPLAY_BYTES) {
    throw new Error('Replay transcripts are limited to 2 MiB')
  }
  let transcript
  try {
    transcript = JSON.parse(text)
  } catch {
    throw new Error('The replay transcript is not valid JSON')
  }
  if (
    !hasFields(transcript, ['version', 'track', 'heats', 'teams', 'winner']) ||
    transcript.version !== 1 ||
    !Array.isArray(transcript.heats) ||
    transcript.heats.length !== 2 ||
    !Array.isArray(transcript.teams) ||
    transcript.teams.length !== 2 ||
    !transcript.teams.every(
      (team) =>
        hasFields(team, ['name', 'points']) &&
        validName(team.name) &&
        Number.isInteger(team.points) &&
        team.points >= 0 &&
        team.points <= 40,
    ) ||
    ![null, 0, 1].includes(transcript.winner)
  ) {
    throw new Error('Invalid duel transcript header')
  }
  const track = canonicalTrack(transcript.track)
  const heats = transcript.heats.map((recorded, swap) => replayHeat(track, recorded, swap))
  const teams = score(
    transcript.teams.map((team) => team.name),
    heats,
  )
  const [first, second] = teams.map((team) => team.points)
  const winner = first === second ? null : first > second ? 0 : 1
  if (
    winner !== transcript.winner ||
    !teams.every((team, index) => team.points === transcript.teams[index].points)
  ) {
    throw new Error('Overall result does not match the replayed heats')
  }
  return { track, teams, heats }
}

export function practiceDuel(track, policies) {
  if (!Array.isArray(policies) || policies.length !== 2) throw new Error('Provide exactly two policies')
  const controllers = Array.from(policies, validatePolicy)
  const circuit = canonicalTrack({ ...track, laps: 1 })
  const heats = [0, 1].map((swap) => runHeat(circuit, controllers, swap, true))
  return {
    track: circuit,
    teams: score(
      controllers.map((policy) => policy.name),
      heats,
    ),
    heats,
  }
}
