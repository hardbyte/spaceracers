// A compact, public snapshot shared by both external model interfaces.
// Keep player names, file paths and local map titles out of this object.
export function fieldObservation(map, state, team, interval) {
  const elapsed = state.tick / 60
  const ships = (side) =>
    [0, 2, 4].map((i) => {
      const s = state.ships[i + side]
      return [
        ...[s.x, s.y, s.vx, s.vy].map(Math.round),
        s.cargo,
        Math.round(100 * s.energy),
        s.banked,
        Math.max(0, s.target + 1),
      ]
    })
  return {
    width: map.width,
    height: map.height,
    elapsed,
    remaining: map.seconds - elapsed,
    planningWindow: Math.min(interval, map.seconds - elapsed),
    home: map.bases[team],
    score: state.scores[team],
    ships: ships(team),
    rivalHome: map.bases[1 - team],
    rivalScore: state.scores[1 - team],
    rivals: ships(1 - team),
    signals: map.nodes.map(({ x, y, value }, i) => [
      i + 1,
      x,
      y,
      value,
      Math.ceil(state.cooldowns[i] / 6) / 10,
    ]),
    walls: map.walls.map(({ a, b, radius, travel, period, phase }) => [
      ...a,
      ...b,
      radius,
      ...travel,
      period,
      +phase.toFixed(4),
    ]),
  }
}
