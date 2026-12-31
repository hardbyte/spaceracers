import { clamp, sky } from '../graphics.js'
import { sprite } from '../ships.js'

export const sides = ['#ff763c', '#48e4ff']
const tau = Math.PI * 2,
  gold = '#ffe572',
  white = '#fff7e8',
  ink = '#061329'

function disk(c, x, y, r, color, edge, stroke = 1) {
  c.beginPath()
  c.arc(x, y, r, 0, tau)
  if (color) {
    c.fillStyle = color
    c.fill()
  }
  if (edge) {
    c.strokeStyle = edge
    c.lineWidth = stroke
    c.stroke()
  }
}

function line(c, a, b, weight, color) {
  c.lineWidth = weight
  c.strokeStyle = color
  c.beginPath()
  c.moveTo(...a)
  c.lineTo(...b)
  c.stroke()
}

function text(c, label, x, y, size, color = white) {
  c.font = `700 ${size}px "Barlow Condensed",sans-serif`
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.lineJoin = 'round'
  c.lineWidth = size * 0.28
  c.strokeStyle = '#06132cec'
  c.strokeText(label, x, y)
  c.fillStyle = color
  c.fillText(label, x, y)
}

// Render a stationary, small-scale version of the same world in the HUD,
// and in the arena picker before the player commits to a loadout.
export function chartSpace(map, width, height, pad = 16) {
  const scale = Math.min((width - pad * 2) / map.width, (height - pad * 2) / map.height)
  return { scale, ox: (width - map.width * scale) / 2, oy: (height - map.height * scale) / 2 }
}
export function previewWalls(map, tick) {
  return map.walls.map((w) => {
    const shift = Math.sin(tau * (tick / 60 / w.period + w.phase))
    const pos = (p) => p.map((v, i) => v + w.travel[i] * shift)
    return { a: pos(w.a), b: pos(w.b) }
  })
}
export function plotArena(canvas, map, state = null, me = 0, palette = sides) {
  const c = canvas.getContext('2d'),
    { width: w, height: h } = canvas
  const { scale, ox, oy } = chartSpace(map, w, h, 16)
  c.clearRect(0, 0, w, h)
  c.save()
  c.translate(ox, oy)
  c.scale(scale, scale)
  const unit = 1 / scale
  c.lineWidth = 2 * unit
  c.strokeStyle = '#94b5e366'
  c.strokeRect(0, 0, map.width, map.height)
  c.fillStyle = '#03102480'
  c.fillRect(0, 0, map.width, map.height)
  const walls = state?.walls || previewWalls(map, 0)
  c.lineCap = 'round'
  for (const [i, { a, b }] of walls.entries()) {
    const wall = map.walls[i]
    const col = wall.travel.some(Boolean) ? '#fc8b70' : '#9eb1d6'
    const r = Math.max(wall.radius, 3 * unit)
    if (a[0] === b[0] && a[1] === b[1]) disk(c, ...a, r, col)
    else line(c, a, b, 2 * r, col)
  }
  for (const [i, p] of map.bases.entries())
    disk(c, ...p, Math.max(360, 10 * unit), palette[i] + '88', palette[i], 3 * unit)
  for (const [i, n] of map.nodes.entries()) {
    const live = !state?.cooldowns[i],
      r = Math.max(6 * unit, 125)
    disk(c, n.x, n.y, r, live ? gold : '#07162c', live ? '#271d30' : '#8fa3bc', 2 * unit)
    if (!state?.ships.length) text(c, n.value, n.x, n.y, 23 * unit, white)
  }
  for (const [slot, s] of (state?.ships || []).entries()) {
    disk(c, s.x, s.y, (slot === me ? 10 : 6) * unit, palette[slot % 2], slot === me ? white : ink, 3 * unit)
  }
  c.restore()
}

function station(c, x, y, color, tick, u, small) {
  const r = Math.max(360, u * 18)
  c.save()
  c.translate(x, y)
  c.scale(r, r)
  disk(c, 0, 0, 1, color + '32', color, 0.025)
  disk(c, 0, 0, 0.81, ink + '80', color + '80', 0.015)
  c.save()
  c.rotate(tick * 0.0017)
  for (let n = 0; n < 12; n++) {
    c.rotate(tau / 12)
    c.beginPath()
    c.arc(0, 0, 0.91, 0, 0.36)
    c.strokeStyle = '#0a1d39'
    c.lineWidth = 0.14
    c.stroke()
    c.strokeStyle = n % 3 ? '#859cbf' : white
    c.lineWidth = 0.08
    c.stroke()
    c.fillStyle = color
    c.fillRect(0.84, -0.02, 0.14, 0.05)
    if (!small) {
      c.fillStyle = '#395072'
      c.fillRect(0.61, 0.11, 0.22, 0.08)
      c.fillStyle = color
      c.fillRect(0.61, 0.1, 0.04, 0.11)
    }
  }
  c.restore()
  c.lineWidth = 0.025
  c.strokeStyle = color
  c.beginPath()
  c.moveTo(0, -0.56)
  c.lineTo(0.48, -0.28)
  c.lineTo(0.48, 0.28)
  c.lineTo(0, 0.56)
  c.lineTo(-0.48, 0.28)
  c.lineTo(-0.48, -0.28)
  c.closePath()
  c.stroke()
  c.restore()
}

function crystal(c, x, y, r) {
  c.save()
  c.translate(x, y)
  c.scale(r, r)
  c.fillStyle = '#ffb038'
  c.fill(new Path2D('M0-1 .7 0 0 1 -.7 0Z'))
  c.fillStyle = '#fffbd9'
  c.fill(new Path2D('M0-1 0 .07 -.7 0Z'))
  c.fillStyle = '#fff16f'
  c.fill(new Path2D('M0-1 0 .07 .7 0Z'))
  c.fillStyle = '#e07824'
  c.fill(new Path2D('M0 .07 .7 0 0 1Z'))
  c.restore()
}

function signal(c, n, cool, tick, u, small, focus) {
  const { x, y, value } = n,
    r = Math.max(150, u * 12)
  const bright = cool === 0
  if (focus) disk(c, x, y, r * 1.42, null, white, u * 2)
  disk(c, x, y, r, bright ? '#feb73128' : '#102342ae', bright ? gold : '#8094ac', 2 * u)
  if (bright) {
    if (!small) {
      const pulse = (tick % 105) / 105
      c.globalAlpha = 0.55 * (1 - pulse)
      disk(c, x, y, r * (1 + pulse * 0.45), null, gold, 3 * u)
      c.globalAlpha = 1
      crystal(c, x, y + r * (-0.17 + 0.075 * Math.sin(tick * 0.049)), r * 0.48)
    }
    text(c, value, x, y + (small ? 0 : r * 0.58), small ? 15 * u : clamp(r * 0.3, 16 * u, 31 * u), gold)
  } else {
    c.strokeStyle = '#ccd9ed'
    c.lineWidth = 2 * u
    c.beginPath()
    c.arc(x, y, r, -Math.PI / 2, (1 - cool / 840) * tau - Math.PI / 2)
    c.stroke()
    text(c, Math.ceil(cool / 60), x, y, small ? 11 * u : 18 * u, '#bbcee3')
  }
}

function rock(c, p, r, i, moving, u, small) {
  c.save()
  c.translate(...p)
  c.scale(r, r)
  // Irregular ridges stay close to the circular collision silhouette.
  const count = 11
  const verts = Array.from({ length: count }, (_, n) => {
    const a = (n * tau) / count + i * 2.2,
      d = 0.93 + 0.07 * Math.sin(i * 79 + n * 133)
    return [d * Math.cos(a), d * Math.sin(a)]
  })
  c.lineWidth = Math.max(0.034, (u * 1.3) / r)
  c.strokeStyle = moving ? '#ffa27a' : '#abb9db'
  c.beginPath()
  for (const p of verts) c.lineTo(...p)
  c.closePath()
  c.fillStyle = '#142641'
  c.fill()
  c.stroke()
  c.lineWidth = 0.012
  for (let n = 0; n < count; n++) {
    const a = verts[n],
      b = verts[(n + 1) % count]
    const face = Math.sin(i * 4 + n * 7) * 0.15 - (a[1] + a[0] * 0.5)
    const fill = face > 0.8 ? '#8f9cb9' : face > 0.1 ? '#546682' : face > -0.4 ? '#384960' : '#26344f'
    c.fillStyle = fill
    c.beginPath()
    c.moveTo(-0.31, -0.23)
    c.lineTo(...a)
    c.lineTo(...b)
    c.closePath()
    c.fill()
  }
  if (!small) {
    for (const [x, y, s] of [
      [0.32, -0.31, 0.23],
      [-0.34, 0.27, 0.17],
      [-0.32, -0.38, 0.1],
      [0.09, 0.51, 0.12],
    ]) {
      disk(c, x, y + 0.023, s, '#8495b2')
      disk(c, x, y, s, '#212f47')
      disk(c, x + 0.028, y + 0.035, s * 0.67, '#364664')
    }
  }
  c.restore()
}

function obstacle(c, wall, position, idx, u, small) {
  const { a, b } = position,
    r = wall.radius
  const [dx, dy] = wall.travel,
    moving = dx !== 0 || dy !== 0
  const center = [(wall.a[0] + wall.b[0]) / 2, (wall.a[1] + wall.b[1]) / 2]
  if (moving) {
    c.setLineDash([u * 5, u * 6])
    line(c, [center[0] - dx, center[1] - dy], [center[0] + dx, center[1] + dy], 1.5 * u, '#ffa48380')
    c.setLineDash([])
  }
  if (a[0] === b[0] && a[1] === b[1]) return rock(c, a, r, idx, moving, u, small)
  const light = moving ? '#ff9666' : '#a4bddc'
  c.lineCap = 'round'
  line(c, a, b, r * 2 + u * 3, ink)
  line(c, a, b, r * 2, light)
  line(c, a, b, Math.max(r * 1.77 - u, 1), slate)
  if (!small) {
    c.save()
    c.translate(...a)
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]))
    c.clip(new Path2D(`M0 ${-r * 0.75}h${len}v${1.5 * r}H0Z`))
    c.lineCap = 'butt'
    for (let x = -r; x < len + r; x += r * 0.8) line(c, [x, -r], [x - r, r], r * 0.35, '#415371')
    line(c, [0, 0], [len, 0], 0.58 * r, ink)
    c.setLineDash([r * 0.82, r * 0.28])
    line(c, [0, 0], [len, 0], 0.21 * r, light)
    c.restore()
  }
  for (const p of [a, b]) {
    disk(c, ...p, r * 0.89, ink, light, Math.min(u * 2, r * 0.15))
    disk(c, ...p, r * 0.6, '#4b6281')
    disk(c, ...p, r * 0.28, light)
  }
  c.lineCap = 'butt'
}
const slate = '#1e3451'

function resize(canvas) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight
  const scale = Math.min(2, devicePixelRatio || 1)
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
  }
  const c = canvas.getContext('2d')
  c.setTransform(scale, 0, 0, scale, 0, 0)
  return { c, w, h }
}

export class ArenaView {
  constructor(canvas, map, players, palette = sides) {
    this.canvas = canvas
    this.map = map
    this.players = players
    this.palette = palette
    this.images = players.map((p) => sprite(p.skin))
    this.bg = sky(map.theme, 1400, 860)
    this.trails = players.map(() => [])
    this.lastTick = -1
  }

  worldAt(event) {
    const { left, top } = this.canvas.getBoundingClientRect()
    const { scale, ox, oy } = this.camera
    return [(event.clientX - left - ox) / scale, (event.clientY - top - oy) / scale]
  }

  draw(state, me, overview, goal, showOrders = false, history = null) {
    const { canvas, map, palette } = this
    const { c, w, h } = resize(canvas)
    if (!w || !h) return
    const { ships, tick } = state,
      hero = ships[me]
    const zoom = clamp(Math.min(w / 2300, h / 1580), 0.23, 0.8)
    const { scale, ox, oy } = (this.camera = overview
      ? chartSpace(map, w, h, Math.min(w * 0.055, 34))
      : { scale: zoom, ox: w * 0.5 - hero.x * zoom, oy: h * 0.52 - hero.y * zoom })
    const u = 1 / scale
    const visible = (x, y, r) =>
      x + r >= -ox * u && x - r <= (w - ox) * u && y + r >= -oy * u && y - r <= (h - oy) * u
    const extent = Math.max(w / this.bg.width, h / this.bg.height) * 1.11
    c.drawImage(
      this.bg,
      (-w * 0.09 * hero.x) / map.width,
      (-h * 0.09 * hero.y) / map.height,
      this.bg.width * extent,
      this.bg.height * extent,
    )
    c.fillStyle = overview ? '#020b20ad' : '#020b2061'
    c.fillRect(0, 0, w, h)
    c.save()
    c.translate(ox, oy)
    c.scale(scale, scale)
    c.lineWidth = u
    c.strokeStyle = overview ? '#aecaff14' : '#aecaff1c'
    const step = overview ? 1000 : 320
    c.beginPath()
    for (let x = 0; x <= map.width; x += step) {
      c.moveTo(x, 0)
      c.lineTo(x, map.height)
    }
    for (let y = 0; y <= map.height; y += step) {
      c.moveTo(0, y)
      c.lineTo(map.width, y)
    }
    c.stroke()
    c.lineWidth = 2.2 * u
    c.strokeStyle = '#87b9ed8f'
    c.strokeRect(0, 0, map.width, map.height)
    c.save()
    c.beginPath()
    c.rect(-ox * u, -oy * u, w * u, h * u)
    c.rect(0, 0, map.width, map.height)
    c.fillStyle = '#03081cad'
    c.fill('evenodd')
    c.restore()

    if (overview && history?.length) {
      c.save()
      c.lineCap = 'round'
      c.lineJoin = 'round'
      const points = [...history, hero]
      // Solid segments show recent movement. The dashed lines below are
      // current orders and can point in a very different direction.
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1],
          b = points[i]
        if (Math.hypot(a.x - b.x, a.y - b.y) > 160) continue
        const strength = i / points.length
        c.globalAlpha = 0.18 + strength * 0.62
        line(c, [a.x, a.y], [b.x, b.y], (1 + 2 * strength) * u, palette[me % 2])
      }
      c.restore()
    }
    for (const [i, wall] of map.walls.entries()) {
      const p = state.walls[i]
      const dx = p.b[0] - p.a[0],
        dy = p.b[1] - p.a[1]
      if (
        visible(
          p.a[0] + dx / 2,
          p.a[1] + dy / 2,
          wall.radius + Math.hypot(dx, dy) * 0.5 + Math.hypot(...wall.travel),
        )
      )
        obstacle(c, wall, p, i, u, overview)
    }
    for (const [team, [x, y]] of map.bases.entries()) {
      if (!visible(x, y, 500)) continue
      const color = palette[team]
      station(c, x, y, color, tick, u, overview)
      if (!overview) text(c, team === me % 2 ? 'HOME' : 'RIVAL BASE', x, y - 392, 15 * u, color)
    }
    for (const [i, n] of map.nodes.entries()) {
      if (visible(n.x, n.y, 240)) signal(c, n, state.cooldowns[i], tick, u, overview, i === goal)
    }
    const focused = [...ships.keys()].sort((a, b) => Number(a === me) - Number(b === me))
    for (const slot of focused) {
      const s = ships[slot],
        target = slot === me ? goal : s.target,
        color = palette[slot % 2]
      if ((showOrders || slot === me) && target != null && target >= -1) {
        const dest = target < 0 ? map.bases[slot % 2] : [map.nodes[target].x, map.nodes[target].y]
        c.setLineDash([u * 5, u * 6])
        line(c, [s.x, s.y], dest, u * (slot === me ? 2 : 1.5), color + (slot === me ? 'be' : '70'))
        c.setLineDash([])
      }
      const trail = this.trails[slot]
      const last = trail.at(-1)
      if (
        tick < this.lastTick ||
        tick - this.lastTick > 18 ||
        (last && Math.hypot(s.x - last[0], s.y - last[1]) > 420)
      )
        trail.length = 0
      if (tick !== this.lastTick) trail.push([s.x, s.y, tick])
      while (trail.length > 1 && trail[0][2] < tick - (overview ? 60 : 24)) trail.shift()
      c.lineCap = 'round'
      for (let n = 1; n < trail.length; n++) {
        const intensity = n / trail.length
        c.globalAlpha = intensity * 0.72
        line(
          c,
          trail[n - 1].slice(0, 2),
          trail[n].slice(0, 2),
          intensity * (s.boosting ? 10 : 4) * u,
          s.boosting ? '#9ffaff' : color,
        )
      }
      c.globalAlpha = 1
      c.lineCap = 'butt'
      if (!visible(s.x, s.y, 160)) continue
      const r = overview ? (slot === me ? 14 : 11) * u : clamp(62, 21 * u, 46 * u)
      if (overview || slot === me)
        disk(c, s.x, s.y, r * 1.07, ink + '48', slot === me ? white : color, 1.5 * u)
      const img = this.images[slot]
      c.save()
      c.translate(s.x, s.y)
      c.rotate(s.angle)
      if (s.boosting) {
        line(c, [-r * 0.65, 0], [-r * 1.8, 0], r * 0.27, '#5af6ff76')
        line(c, [-r * 0.65, 0], [-r * 1.45, 0], r * 0.11, white)
      }
      if (img.complete && img.naturalWidth) c.drawImage(img, -r, -r * 0.755, 2 * r, 1.51 * r)
      else disk(c, 0, 0, r / 2, color)
      c.restore()
      if (s.cargo) crystal(c, s.x, s.y - r - 10 * u, 9 * u)
      if (!overview && slot !== me)
        text(
          c,
          this.players[slot].name + (this.players[slot].takeover ? ' · AI' : ''),
          s.x,
          s.y + r + 12 * u,
          14 * u,
          color,
        )
    }
    c.restore()
    this.lastTick = tick
    if (!overview && goal != null && goal >= -1) {
      const [x, y] = goal < 0 ? map.bases[me % 2] : [map.nodes[goal].x, map.nodes[goal].y]
      const dx = x - hero.x,
        dy = y - hero.y,
        d = Math.hypot(dx, dy)
      if (d > 460) {
        const a = Math.atan2(dy, dx)
        const r = clamp(Math.min(w, h) * 0.23, 68, 166)
        const px = w * 0.5 + r * Math.cos(a),
          py = h * 0.52 + r * Math.sin(a)
        c.save()
        c.translate(px, py)
        c.rotate(a)
        c.fillStyle = goal < 0 ? palette[me % 2] : gold
        c.fill(new Path2D('M13 0 -8 -9 -4 0 -8 9Z'))
        c.restore()
        text(c, (d / 1000).toFixed(1) + ' km', px, py + 19, 14)
      }
    }
  }
}
