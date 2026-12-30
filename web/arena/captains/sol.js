export const name = 'Return Vector'
export const strategy = 'Assign three distinct pickups by bankable value, travel time, recharge and rival pressure. Loaded ships head home immediately, and boost goes to runs where it can save time.'

export function command({team, map, state}) {
  const {nodes, bases, walls} = map
  const home = bases[team], away = bases[1 - team]
  const left = map.seconds - state.tick / 60
  const fleet = [0, 2, 4].map(i => state.ships[i + team])
  const rivals = [0, 2, 4].map(i => state.ships[i + 1 - team])
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
  const time = (d, v, top) => {
    const a = 680
    const ramp = (top * top - v * v) / (2 * a)
    return d > ramp ? (top - v) / a + (d - ramp) / top : (Math.sqrt(v * v + 2 * a * d) - v) / a
  }
  const headings = new Map([...fleet, ...rivals].map(s => [s, [Math.cos(s.angle), Math.sin(s.angle)]]))

  function flight(s, x, y, radius) {
    const dx = x - s.x, dy = y - s.y, d = Math.hypot(dx, dy)
    if (d <= radius) return 0
    const ux = dx / d, uy = dy / d
    const [hx, hy] = headings.get(s)
    const v = clamp(s.vx * ux + s.vy * uy, -850, 960)
    const turn = Math.acos(clamp(hx * ux + hy * uy, -1, 1))
    return time(d - radius, v, Math.max(v, 750 + 135 * s.energy)) + 0.20 * turn
  }

  function wallDelay(x, y, tx, ty, radius) {
    const d = Math.hypot(tx - x, ty - y)
    if (d <= radius) return 0
    const ux = (tx - x) / d, uy = (ty - y) / d
    let delay = 0
    for (let i = 0; i < walls.length; i++) {
      const {a, b} = state.walls[i]
      const r = walls[i].radius + 130
      const ax = (a[0] - x) * ux + (a[1] - y) * uy
      const bx = (b[0] - x) * ux + (b[1] - y) * uy
      if (Math.max(ax, bx) < -r || Math.min(ax, bx) > d - radius + r) continue
      const ay = (a[1] - y) * ux - (a[0] - x) * uy
      const by = (b[1] - y) * ux - (b[0] - x) * uy
      const p = ax === bx ? 0 : (-r - ax) / (bx - ax)
      const q = ax === bx ? 1 : (d - radius + r - ax) / (bx - ax)
      const t = clamp(ay === by ? 0 : ay / (ay - by), Math.max(0, Math.min(p, q)), Math.min(1, Math.max(p, q)))
      const clearance = Math.abs(ay + t * (by - ay))
      delay += clamp(1 - clearance / r, 0, 1) * Math.min(2.4, 0.60 + r / 420)
    }
    return delay
  }

  const sites = nodes.map(({x, y, value}, i) => {
    const back = time(Math.max(0, Math.hypot(x - home[0], y - home[1]) - 360), 0, 830)
    const ready = state.cooldowns[i] / 60
    return {x, y, value, ready, back: back + wallDelay(x, y, ...home, 360), enemy: []}
  })
  for (const s of rivals) {
    if (s.cargo) continue
    const arrivals = sites.map(n => flight(s, n.x, n.y, 150))
    const appeal = sites.map((n, i) => n.value / (3 + Math.max(n.ready, arrivals[i]) +
      Math.hypot(n.x - away[0], n.y - away[1]) / 800))
    const best = Math.max(...appeal)
    sites.forEach((n, i) => {
      const eta = Math.max(n.ready, arrivals[i])
      const intent = s.target === i ? 0.94 : 0.13 + 0.55 * (appeal[i] / best) ** 3
      n.enemy.push({eta, intent})
    })
  }

  const choices = fleet.map(s => {
    if (s.cargo) return [{target: -1, score: 0}]
    const ranked = sites.map((n, i) => {
      const travel = flight(s, n.x, n.y, 150) + wallDelay(s.x, s.y, n.x, n.y, 150)
      const eta = Math.max(n.ready, travel)
      const wait = eta - travel
      const homeward = (n.x - s.x) * (home[0] - n.x) + (n.y - s.y) * (home[1] - n.y)
      const finish = eta + n.back + (homeward < 0 && wait < 0.5 ? 1.03 : 0.65)
      let risk = 0
      for (const e of n.enemy) {
        if (eta - e.eta >= 14) continue
        risk = Math.max(risk, e.intent * clamp(0.52 + (eta - e.eta) * 0.37, 0, 1))
      }
      const margin = clamp((left - finish + 1.15) / 2.25, 0, 1)
      const cost = 2.8 + finish * clamp(left / 22, 0.38, 1) + 0.30 * wait
      const score = n.value * margin * (1 - 0.90 * risk) / cost
      return {target: i, score: score * (s.target === i ? 1.08 : 1), wait, finish}
    })
    ranked.sort((a, b) => b.score - a.score || a.target - b.target)
    return [...ranked.slice(0, 4).filter(o => o.score > 0), {target: -1, score: 0}]
  })

  let best = -1, assignment
  for (const a of choices[0]) for (const b of choices[1]) for (const c of choices[2]) {
    if ((a.target >= 0 && (a.target === b.target || a.target === c.target)) ||
        (b.target >= 0 && b.target === c.target)) continue
    const score = a.score + b.score + c.score
    if (score > best) { best = score; assignment = [a, b, c] }
  }

  return assignment.map(({target, wait, finish}, i) => {
    const s = fleet[i], n = sites[target]
    const dx = (n ? n.x : home[0]) - s.x, dy = (n ? n.y : home[1]) - s.y
    const d = Math.hypot(dx, dy)
    const [hx, hy] = headings.get(s)
    const forward = (s.vx * dx + s.vy * dy) / Math.max(1, d)
    const urgent = s.cargo ? left < flight(s, ...home, 360) + 2 : left - finish < 2
    const boost = Boolean((s.cargo || n) && !(wait > 0.65) &&
      s.energy > (urgent ? 0.07 : 0.23) && hx * dx + hy * dy > 0.38 * d &&
      d - (n ? 150 : 360) > (urgent ? 220 : 420) + 0.57 * Math.max(0, forward))
    return {target, boost}
  })
}