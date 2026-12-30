export const name = 'Periapsis'
export const strategy = 'Coordinate three distinct salvage runs by comparing value per round trip, wall detours, recharge timing and rival arrival estimates. Preserve good approaches and prioritize cargo that can reach home before time expires.'

export function command({team, map, state}) {
  const nodes = map.nodes, n = nodes.length
  const home = map.bases[team], away = map.bases[1 - team]
  const ships = [0, 2, 4].map(i => state.ships[i + team])
  const rivals = [0, 2, 4].map(i => state.ships[i + 1 - team])
  const left = map.seconds - state.tick / 60
  const hypot = Math.hypot, min = Math.min, max = Math.max
  const clamp = x => max(0, min(1, x))
  const walls = state.walls.map((w, i) => ({
    a: w.a, b: w.b, r: map.walls[i].radius + 85
  }))

  function route(x, y, X, Y) {
    const dx = X - x, dy = Y - y, d = hypot(dx, dy)
    if (d < 1) return d
    const ux = dx / d, uy = dy / d
    let extra = 0
    for (const {a, b, r} of walls) {
      const ax = a[0] - x, ay = a[1] - y, bx = b[0] - x, by = b[1] - y
      const p = ax * ux + ay * uy, q = bx * ux + by * uy
      if (max(p, q) < -r || min(p, q) > d + r) continue
      const h = ay * ux - ax * uy, k = by * ux - bx * uy
      if (min(h, k) >= r || max(h, k) <= -r) continue
      const t = h === k ? 0.5 : clamp(h / (h - k))
      const z = p + (q - p) * t
      if ((z < -r || z > d + r) && h * k <= 0) continue
      const side = h >= k ? 1 : -1
      const u = h + side * r, v = k - side * r
      const da = hypot(p, u) + hypot(d - p, u)
      const db = hypot(q, v) + hypot(d - q, v)
      extra += max(0, min(da, db) - d) * 0.85
    }
    return d + extra
  }

  function eta(s, x, y, radius) {
    const dx = x - s.x, dy = y - s.y, d = hypot(dx, dy)
    if (d <= radius) return 0
    const speed = (s.vx * dx + s.vy * dy) / d
    const cross = Math.abs(s.vx * dy - s.vy * dx) / d
    const angle = Math.acos(max(-1, min(1, (Math.cos(s.angle) * dx + Math.sin(s.angle) * dy) / d)))
    const length = route(s.x, s.y, x, y) - radius
    const cruise = 805 + 80 * s.energy
    const start = max(0, cruise - speed) ** 2 / (1300 * cruise)
    const turn = angle * 0.27 + cross / 1700
    return length / cruise + (start + turn) * min(1, Math.sqrt(length / 650))
  }

  const info = nodes.map(({x, y, value}, i) => {
    const ready = state.cooldowns[i] / 60
    const back = max(0, route(x, y, home[0], home[1]) - 360) / 810 + 1.65
    const enemyBack = max(0, route(x, y, away[0], away[1]) - 360) / 810 + 1.65
    let committed = Infinity, possible = Infinity
    for (const s of rivals) {
      if (s.cargo) continue
      const arrival = eta(s, x, y, 150)
      if (s.target === i) committed = min(committed, arrival)
      possible = min(possible, arrival)
    }
    return {x, y, value, ready, back, enemyBack, committed, possible}
  })

  function rank(s) {
    if (s.cargo) return [{id: -1, score: 0}]
    const choices = []
    for (let i = 0; i < n; i++) {
      const {x, y, value, ready, back, enemyBack, committed, possible} = info[i]
      const arrival = eta(s, x, y, 150)
      const pickup = max(arrival, ready)
      const finish = pickup + 0.45 + back
      const margin = max(ready, committed) - pickup
      let win = 1
      if (committed < Infinity) {
        win = 0.035 + 0.965 * clamp(0.51 + margin / 2.6)
        if (committed < ready && arrival < ready) win = 0.5 + 0.24 * clamp((committed - arrival) / 2)
      } else if (possible < pickup + 1.5) {
        const appeal = clamp((value / enemyBack - 0.15) * 2)
        win -= (0.12 + 0.29 * appeal) * clamp((pickup + 1.5 - possible) / 3)
      }
      const deadline = 0.005 + 0.995 * clamp((left - finish + 2) / 3)
      const urgency = clamp((20 - left) / 12)
      let score = value * win * deadline / Math.pow(finish + 0.5, 1 - 0.8 * urgency)
      if (s.target === i) score *= 1.105
      if (arrival < 1.3 && ready < 1.3) score *= 1.16
      if (committed < Infinity && margin > 0 && margin < 3) score *= 1.09
      choices.push({id: i, score})
    }
    return choices.sort((a, b) => b.score - a.score || a.id - b.id).slice(0, 3)
  }

  const lists = ships.map(rank)
  let best = -1, targets = [-1, -1, -1]
  for (const a of lists[0]) for (const b of lists[1]) for (const c of lists[2]) {
    if (a.id >= 0 && (a.id === b.id || a.id === c.id)) continue
    if (b.id >= 0 && b.id === c.id) continue
    const total = a.score + b.score + c.score
    if (total > best) {
      best = total
      targets = [a.id, b.id, c.id]
    }
  }
  return ships.map((s, i) => {
    const target = targets[i], node = info[target]
    const x = node ? node.x : home[0], y = node ? node.y : home[1]
    const d = hypot(x - s.x, y - s.y)
    const waiting = node && node.ready > d / 740 + 1.5
    const urgent = left < d / 740 + 4 || (node && node.committed < d / 740 + 2)
    const boost = !waiting && d > (node ? 480 : 650) && (urgent || s.energy > 0.14)
    return {target, boost: Boolean(boost)}
  })
}