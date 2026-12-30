import { createInterface } from 'node:readline'

function command({ team, map, state }) {
  const assigned = new Set()
  return [team, team + 2, team + 4].map((slot) => {
    const ship = state.ships[slot]
    if (ship.cargo) return { target: -1, boost: ship.energy > 0.25 }

    let target = -1
    let best = Infinity
    map.nodes.forEach((node, index) => {
      if (assigned.has(index)) return
      const distance = Math.hypot(node.x - ship.x, node.y - ship.y)
      const station = map.bases[team]
      const returnLeg = Math.hypot(node.x - station[0], node.y - station[1])
      const outbound = Math.max(distance / 620, state.cooldowns[index] / 60)
      const secondsPerPoint = (outbound + returnLeg / 620) / node.value
      if (secondsPerPoint < best) {
        best = secondsPerPoint
        target = index
      }
    })
    if (target >= 0) assigned.add(target)
    return { target, boost: ship.energy > 0.4 }
  })
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  process.stdout.write(`${JSON.stringify(command(JSON.parse(line)))}\n`)
}
