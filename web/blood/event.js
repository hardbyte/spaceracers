import { replayRound } from '../arena/competition.js'
import { arenas } from '../arena/maps.js'
import { entries } from './entries.js'

// Six integers per second, grouped by station and then by ship. Zero and
// one send the ship home. Every other pair encodes a signal and a boost bit.
export function pack(decisions) {
  return decisions.flat(2).map(({ target, boost }) => 2 * (target + 1) + Number(boost))
}

export function unpack(map, orders) {
  if (!Array.isArray(orders) || orders.length !== 6 * map.seconds)
    throw new Error('Expected six orders per second.')
  return Array.from({ length: map.seconds }, (_, second) =>
    [0, 1].map((side) =>
      [0, 1, 2].map((ship) => {
        const n = orders[second * 6 + side * 3 + ship]
        if (!Number.isInteger(n) || n < 0 || n >= 2 * (map.nodes.length + 1))
          throw new Error('Invalid Blood Cup order.')
        return { target: (n >> 1) - 1, boost: !!(n & 1) }
      }),
    ),
  )
}

function verifyHighlight({ scores: [a, b], lead, deficit }, seconds) {
  const draw = a === b
  const maximumDeficit = draw ? 0 : Math.min(a, b)
  if (!Number.isSafeInteger(deficit) || deficit < 0 || deficit > maximumDeficit)
    throw new Error('Invalid Blood Cup comeback margin.')

  if (lead === null && draw) return
  if (
    !Number.isSafeInteger(lead?.tick) ||
    lead.tick <= 0 ||
    lead.tick > seconds * 60 ||
    lead.tick % 6 !== 0 ||
    !Number.isInteger(lead.slot) ||
    lead.slot < 0 ||
    lead.slot >= 6 ||
    lead.draw !== draw ||
    (!draw && lead.slot % 2 !== Number(b > a))
  )
    throw new Error('Invalid Blood Cup deciding moment.')
}

export function verifyEvent(data, expectedArenas = arenas) {
  const pairs = entries.flatMap((t, i) => entries.slice(i + 1).map((u) => [t.id, u.id]))
  if (
    data?.version !== 1 ||
    data.mode !== 'blood' ||
    JSON.stringify(data.arenas) !== JSON.stringify(expectedArenas) ||
    JSON.stringify(data.models) !== JSON.stringify(entries.map(({ id, model }) => [id, model])) ||
    !Array.isArray(data.matches) ||
    data.matches.length !== pairs.length
  )
    throw new Error('The Blood Cup arena or model list differs from this edition.')
  for (const [i, match] of data.matches.entries()) {
    if (
      JSON.stringify(match.teams) !== JSON.stringify(pairs[i]) ||
      !Array.isArray(match.rounds) ||
      match.rounds.length !== 2 * expectedArenas.length
    )
      throw new Error('Incomplete Blood Cup schedule.')
    for (const [j, r] of match.rounds.entries()) {
      if (
        r.arena !== Math.floor(j / 2) ||
        r.swap !== j % 2 ||
        !Array.isArray(r.scores) ||
        r.scores.length !== 2 ||
        !r.scores.every((s) => Number.isSafeInteger(s) && s >= 0)
      )
        throw new Error('Invalid Blood Cup result.')
      const map = expectedArenas[r.arena]
      if (
        !Array.isArray(r.orders) ||
        r.orders.length !== 6 * map.seconds ||
        r.orders.some((n) => !Number.isInteger(n) || n < 0 || n >= 2 * (map.nodes.length + 1))
      )
        throw new Error('Invalid Blood Cup orders.')
      verifyHighlight(r, map.seconds)
    }
  }
  return data.matches
}

export function replayBids(record, teams, map = arenas[record.arena]) {
  const decisions = unpack(map, record.orders)
  const round = replayRound(map, { swap: record.swap, scores: record.scores, decisions }, record.swap)
  for (const [second, both] of decisions.entries()) {
    const state = round.frames[second * 10]
    for (const [station, orders] of both.entries()) {
      const { command } = teams[station ^ record.swap]
      const actual = command({ team: station, map, state })
      if (orders.some(({ target, boost }, i) => target !== actual[i]?.target || boost !== actual[i]?.boost))
        throw new Error('The compiled captain disagrees with the recorded orders.')
    }
  }
  return round
}

export function totals(rounds) {
  return [0, 1].map((i) => rounds.reduce((points, r) => points + r.scores[i ^ r.swap], 0))
}

export function standings(matches, arena = -1) {
  const table = entries.map((entry) => {
    const row = { ...entry, points: 0, wins: 0, draws: 0, losses: 0, versus: {} }
    for (const match of matches) {
      const team = match.teams.indexOf(entry.id)
      if (team < 0) continue
      const rounds = match.rounds.filter((r) => arena === -1 || r.arena === arena)
      const scores = totals(rounds)
      row.points += scores[team]
      row.versus[match.teams[1 - team]] = { match, for: scores[team], against: scores[1 - team] }
      for (const r of rounds) {
        const us = team ^ r.swap
        const diff = r.scores[us] - r.scores[1 - us]
        if (diff === 0) row.draws++
        else if (diff > 0) row.wins++
        else row.losses++
      }
    }
    return row
  })
  return table.sort((a, b) => b.points - a.points)
}
