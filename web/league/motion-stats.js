// A pair keeps team order constant even when round two reverses the stations.
export function compareMotion(cup, frozen) {
  const blood = cup.mode === 'blood'
  const routePrefix = blood ? '#blood-motion' : '#motion'
  const version = blood ? 1 : 2
  const ordersKey = blood ? 'orders' : 'decisions'
  if (
    cup.mode !== (blood ? 'blood' : 'salvage') ||
    cup.version !== version ||
    frozen?.version !== version ||
    frozen.mode !== (blood ? 'blood' : 'frozen') ||
    frozen.matches?.length !== cup.matches.length ||
    frozen.arenas?.length !== cup.arenas.length ||
    (blood && JSON.stringify(frozen.models) !== JSON.stringify(cup.models))
  )
    throw Error('The two tournaments do not match.')
  const pairs = []
  const totals = new Map()
  for (const [index, match] of cup.matches.entries()) {
    const other = frozen.matches[index]
    if (
      other?.rounds?.length !== match.rounds.length ||
      other.teams?.length !== match.teams.length ||
      match.teams.some((id, i) => id !== other.teams[i])
    )
      throw Error('The captains differ between tournaments.')
    for (const [i, round] of match.rounds.entries()) {
      const { arena, swap } = round
      const replay = other.rounds[i]
      const map = cup.arenas[arena]
      const fixedMap = frozen.arenas[arena]
      const expectedOrders = map?.seconds * (blood ? 6 : 1)
      if (
        replay?.arena !== arena ||
        replay.swap !== swap ||
        !map ||
        !fixedMap ||
        map.name !== fixedMap.name ||
        map.seconds !== fixedMap.seconds ||
        !Array.isArray(round[ordersKey]) ||
        round[ordersKey].length !== expectedOrders ||
        !Array.isArray(replay[ordersKey]) ||
        replay[ordersKey].length !== expectedOrders
      )
        throw Error('The rounds do not use the same arena, clock and starting stations.')
      const scores = [round, replay].map((r) => [r.scores[swap], r.scores[1 - swap]])
      const [moving, fixed] = scores.map(([a, b]) => a - b)
      pairs.push({
        teams: match.teams,
        index: i,
        arena,
        swap,
        scores,
        rounds: [round, replay],
        flipped: moving * fixed < 0,
        tieChanged: (moving === 0) !== (fixed === 0),
        swing: Math.abs(moving - fixed),
        route: routePrefix + '/' + match.teams.join('/') + '/' + i,
      })
      for (const [j, id] of match.teams.entries()) {
        const points = totals.get(id) ?? [0, 0]
        points[0] += scores[0][j]
        points[1] += scores[1][j]
        totals.set(id, points)
      }
    }
  }
  const featured = pairs.toSorted((a, b) => Number(b.flipped) - Number(a.flipped) || b.swing - a.swing)[0]
  return {
    routePrefix,
    pairs,
    totals,
    featured,
    flips: pairs.filter((p) => p.flipped).length,
    ties: pairs.filter((p) => p.tieChanged).length,
  }
}

export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

export function orderDifference(rounds, slot) {
  const [a, b] = rounds
  const first = a.decisions.findIndex((decision, i) => {
    const x = decision[slot % 2][slot >> 1],
      y = b.decisions[i][slot % 2][slot >> 1]
    return x.target !== y.target || x.boost !== y.boost
  })
  let gap = 0
  let when = 0
  for (const [i, frame] of a.frames.entries()) {
    const d = distance(frame.ships[slot], b.frames[i].ships[slot])
    if (d > gap) {
      gap = d
      when = frame.tick
    }
  }
  return { first: first < 0 ? null : first * 60, gap, when }
}
