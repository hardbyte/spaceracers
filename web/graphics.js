import { sample } from './pkg/engine.js'
import { themes } from './circuits.js'
import { sprite } from './ships.js'
import { drawGates } from './gates.js'

const tau = Math.PI * 2
export const angleDelta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a))
export const clamp = (n, low, high) => Math.max(low, Math.min(high, n))
export const pathOf = (track) => JSON.parse(sample(JSON.stringify(track)))

export function lengthOf(points) {
  return points.reduce((sum, [x, y], i) => {
    const [a, b] = points[(i + 1) % points.length]
    return sum + Math.hypot(a - x, b - y)
  }, 0)
}

function randomSource(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

function layer(w, h) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(w)
  canvas.height = Math.ceil(h)
  return canvas.getContext('2d')
}

function bounds(points) {
  const xx = points.map((p) => p[0]),
    yy = points.map((p) => p[1])
  const x = Math.min(...xx),
    y = Math.min(...yy)
  return { x, y, w: Math.max(...xx) - x, h: Math.max(...yy) - y }
}

function loop(points) {
  const path = new Path2D()
  points.forEach(([x, y]) => path.lineTo(x, y))
  path.closePath()
  return path
}

function stroke(ctx, path, color, width, dash = []) {
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.setLineDash(dash)
  ctx.stroke(path)
}

function circle(ctx, x, y, r, color) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(x, y, r, 0, tau)
  ctx.fill()
}

function bearing(points, index) {
  const before = points[(index + points.length - 1) % points.length]
  const after = points[(index + 1) % points.length]
  return Math.atan2(after[1] - before[1], after[0] - before[0])
}

// Used both as a live mini-map and as the course preview on the race setup screen.
export function plot(canvas, track, points, ships = [], me = 0) {
  const ctx = canvas.getContext('2d')
  const w = canvas.width,
    h = canvas.height,
    small = ships.length > 0
  const { x, y, w: dx, h: dy } = bounds(points)
  const pad = small ? 18 : 42
  const scale = Math.min((w - pad * 2) / dx, (h - pad * 2) / dy)
  const color = themes[track.theme].color
  ctx.clearRect(0, 0, w, h)
  ctx.save()
  ctx.translate((w - dx * scale) / 2 - x * scale, (h - dy * scale) / 2 - y * scale)
  ctx.scale(scale, scale)
  ctx.lineJoin = 'round'
  const line = loop(points)
  const width = small ? 8 : 25
  stroke(ctx, line, '#020817bd', (width + 10) / scale)
  stroke(ctx, line, small ? '#d5e4ffb8' : color, width / scale)
  if (!small) {
    stroke(ctx, line, '#1f3654', 16 / scale)
    stroke(ctx, line, '#c8e5fe9e', 2 / scale, [8 / scale, 8 / scale])
    for (const index of track.boosts) {
      circle(ctx, ...track.points[index], 10 / scale, '#03283c')
      circle(ctx, ...track.points[index], 6 / scale, '#2ef6ff')
    }
  }
  ctx.save()
  ctx.translate(...points[0])
  ctx.rotate(bearing(points, 0))
  ctx.fillStyle = '#fff9ea'
  ctx.fillRect(-4 / scale, -width / scale, 8 / scale, (2 * width) / scale)
  ctx.restore()
  for (const [i, s] of ships.entries()) {
    if (i !== me && s.finished == null && !s.retired) circle(ctx, s.x, s.y, 5 / scale, '#9fcdff')
  }
  for (const i of track.gates || []) circle(ctx, ...track.points[i], (small ? 3.5 : 9) / scale, '#ff7145')
  if (small) {
    circle(ctx, ships[me].x, ships[me].y, 11 / scale, '#071329')
    circle(ctx, ships[me].x, ships[me].y, 8 / scale, '#ff6c25')
  } else {
    ctx.translate(...points[0])
    ctx.rotate(bearing(points, 0))
    ctx.scale(1 / scale, 1 / scale)
    ctx.fillStyle = '#fff'
    ctx.fill(new Path2D('M42 0 18 12 23 0 18-12Z'))
  }
  ctx.restore()
}

// The distant planet and its cloud belts are painted once at launch.
export function sky(theme, width, height) {
  const ctx = layer(width, height),
    rnd = randomSource(7893 + theme)
  const t = themes[theme]
  const bg = ctx.createLinearGradient(0, 0, width, height)
  bg.addColorStop(0, t.sky)
  bg.addColorStop(0.5, '#09152d')
  bg.addColorStop(1, '#080c22')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)
  for (let i = 0; i < 105; i++) {
    const x = rnd() * width,
      y = height * (0.8 - (x / width) * 0.64 + (rnd() - 0.5) * 0.4)
    const radius = rnd() * width * 0.19 + 5
    const mist = ctx.createRadialGradient(x, y, 0, x, y, radius)
    mist.addColorStop(0, i % 2 ? t.sky + '55' : t.sea + '33')
    mist.addColorStop(1, t.sky + '00')
    ctx.fillStyle = mist
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2)
  }
  for (let i = 0; i < 1600; i++) {
    const x = rnd() * width,
      y = rnd() * height,
      r = rnd() ** 5 * 1.7 + 0.4
    ctx.globalAlpha = 0.25 + 0.75 * rnd()
    ctx.fillStyle = i % 4 ? '#fff8e9' : '#86cfff'
    ctx.fillRect(x, y, r, r)
    if (i % 73 === 0) {
      ctx.fillRect(x - 4, y, 9, 1)
      ctx.fillRect(x, y - 4, 1, 9)
    }
  }
  ctx.globalAlpha = 1
  ctx.translate(width * 0.8, height * 0.37)
  ctx.rotate(-0.38)
  const r = Math.min(width * 0.28, height * 0.43)
  const glow = ctx.createRadialGradient(0, 0, r * 0.94, 0, 0, r * 1.25)
  glow.addColorStop(0, t.light + 'b8')
  glow.addColorStop(0.2, t.color + '44')
  glow.addColorStop(1, t.color + '00')
  circle(ctx, 0, 0, r * 1.3, glow)
  ctx.save()
  circle(ctx, 0, 0, r, t.sky)
  ctx.clip()
  for (let i = 0; i < 190; i++) {
    const y = (rnd() * 2 - 1) * r
    ctx.beginPath()
    ctx.moveTo(-r, y)
    ctx.bezierCurveTo(-r * 0.4, y + r * 0.21, r * 0.5, y + r * 0.19, r, y)
    ctx.lineWidth = rnd() ** 2 * 20 + 0.5
    ctx.strokeStyle = [t.light + '20', t.sea + '6b', '#7bc6ff26', '#0a173345'][i % 4]
    ctx.stroke()
  }
  const dark = ctx.createRadialGradient(r * 0.35, r * 0.48, r * 0.33, r * 0.18, r * 0.24, r * 1.31)
  dark.addColorStop(0, '#071027f5')
  dark.addColorStop(0.55, '#081127a9')
  dark.addColorStop(0.9, t.color + '40')
  dark.addColorStop(1, t.light)
  circle(ctx, 0, 0, r, dark)
  ctx.restore()
  for (let i = 0; i < 23; i++) {
    ctx.beginPath()
    const radius = (1.56 + rnd() * 0.62) * r
    ctx.ellipse(0, 0, radius, radius * 0.106, 0, -0.78, Math.PI + 0.74)
    ctx.strokeStyle = i % 3 ? t.light + '6c' : t.color + '4a'
    ctx.lineWidth = rnd() ** 4 * 5 + 0.55
    ctx.stroke()
  }
  return ctx.canvas
}

function chevron(ctx, x, y, w, color) {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(w, w)
  ctx.fillStyle = color
  ctx.fill(new Path2D('M-13-26 0-26 14 0 0 26 -13 26 1 0Z'))
  ctx.restore()
}

// Bake expensive joins, curbs and markings to a bounded texture. Its origin
// stays in world coordinates so a custom course need not fill the editor.
function surface(track, points) {
  const t = themes[track.theme],
    box = bounds(points)
  const w = track.width,
    margin = w / 2 + 90
  const x = box.x - margin,
    y = box.y - margin
  const scale = Math.min(1, 4096 / (Math.max(box.w, box.h) + margin * 2))
  const ctx = layer((box.w + margin * 2) * scale, (box.h + margin * 2) * scale)
  ctx.scale(scale, scale)
  ctx.translate(-x, -y)
  ctx.lineJoin = 'round'
  const path = loop(points)
  stroke(ctx, path, '#070c205c', w + 99)
  stroke(ctx, path, '#101b36', w + 73)
  stroke(ctx, path, '#405675', w + 65, [80, 10])
  stroke(ctx, path, '#0a1222', w + 51)
  stroke(ctx, path, t.color, w + 39, [49, 8])
  stroke(ctx, path, '#fff2d7', w + 39, [44, 70])
  stroke(ctx, path, '#121d34', w + 16)
  stroke(ctx, path, '#8aa2c4', w + 5)
  stroke(ctx, path, '#263752', w)
  stroke(ctx, path, '#324661', w - 8)
  stroke(ctx, path, '#192947', w - 19)
  stroke(ctx, path, '#aabdda', w - 33)
  stroke(ctx, path, '#314765', w - 37)
  stroke(ctx, path, '#263d5d', w - 50)
  stroke(ctx, path, '#233655', w * 0.69)
  stroke(ctx, path, '#253956', w * 0.68)
  stroke(ctx, path, '#344b69', w * 0.38)
  stroke(ctx, path, '#273b5b', w * 0.37)
  stroke(ctx, path, '#47618266', w - 36, [2, 175])
  stroke(ctx, path, '#d2e9ff70', 3, [25, 37])
  ctx.setLineDash([])
  for (let i = 0; i < points.length; i += 4) {
    ctx.save()
    ctx.translate(...points[i])
    ctx.rotate(bearing(points, i))
    for (const s of [-1, 1]) {
      ctx.save()
      ctx.translate(0, s * (w / 2 + 22))
      ctx.fillStyle = '#14243d'
      ctx.fillRect(-14, -7, 28, 14)
      ctx.fillStyle = t.light
      ctx.fillRect(-9, -4, 18, 8)
      if (i % 12 === 0) {
        ctx.translate(0, s * 24)
        ctx.fillStyle = '#071125'
        ctx.fillRect(-56, -18, 112, 36)
        ctx.fillStyle = t.color
        ctx.fillRect(-53, -15, 106, 30)
        for (let n = -2; n <= 2; n++) chevron(ctx, n * 19, 0, 0.45, '#0b192f')
      }
      ctx.restore()
    }
    ctx.restore()
  }
  for (const index of track.boosts) {
    ctx.save()
    ctx.translate(...track.points[index])
    ctx.rotate(bearing(points, index * 24))
    ctx.fillStyle = '#08516c'
    ctx.fillRect(-55, -w * 0.29, 110, w * 0.58)
    ctx.strokeStyle = '#33eaff'
    ctx.lineWidth = 3
    ctx.strokeRect(-55, -w * 0.29, 110, w * 0.58)
    for (let n = -1; n <= 1; n++) {
      ctx.save()
      ctx.translate(n * 32, 0)
      ctx.scale(1, w * 0.009)
      chevron(ctx, 0, 0, 1, n === 0 ? '#efffff' : '#36e6fa')
      ctx.restore()
    }
    ctx.restore()
  }
  ctx.save()
  ctx.translate(...points[0])
  ctx.rotate(bearing(points, 0))
  const cells = Math.round((w - 36) / 13),
    cell = (w - 36) / cells
  for (let i = 0; i < cells; i++)
    for (let j = 0; j < 3; j++) {
      ctx.fillStyle = (i + j) % 2 ? '#f9f5e9' : '#0e1b31'
      ctx.fillRect((j - 1.5) * cell, (i - cells / 2) * cell, cell + 0.4, cell + 0.4)
    }
  ctx.restore()
  return { image: ctx.canvas, x, y, scale }
}

function debris(theme) {
  const rnd = randomSource(580 + theme)
  return Array.from({ length: 420 }, () => {
    const x = rnd() * 7900 - 900,
      y = rnd() * 7900 - 900,
      size = 5 + rnd() ** 3 * 94
    const path = new Path2D()
    for (let i = 0; i < 8; i++) {
      const a = (i * tau) / 8,
        r = size * (0.6 + 0.4 * rnd())
      path.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r)
    }
    path.closePath()
    return { path, x, y, size }
  })
}

export class RaceView {
  constructor(canvas, track, racers, me, options) {
    this.ctx = canvas.getContext('2d', { alpha: false })
    this.track = track
    this.points = pathOf(track)
    this.theme = themes[track.theme]
    this.road = surface(track, this.points)
    this.rocks = debris(track.theme)
    this.sky = sky(track.theme, 1600, 1000)
    this.ships = racers.map((r) => ({ ...r, img: sprite(r.skin), trail: [] }))
    this.me = me
    this.options = options
    this.particles = []
    this.rotation = null
  }

  impact(s) {
    if (this.options.reduced) return
    for (let i = 0; i < 18; i++) {
      const a = Math.random() * tau,
        v = Math.random() * 185
      this.particles.push({
        x: s.x,
        y: s.y,
        dx: Math.cos(a) * v,
        dy: Math.sin(a) * v,
        life: 0.14 + Math.random() * 0.29,
      })
    }
  }

  draw(ships, dt, now, ghost, gates = []) {
    const ctx = this.ctx,
      canvas = ctx.canvas,
      player = ships[this.me]
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    const dpi = Math.min(2, window.devicePixelRatio, 2100 / Math.max(w, h))
    if (canvas.width !== Math.round(w * dpi) || canvas.height !== Math.round(h * dpi)) {
      canvas.width = Math.round(w * dpi)
      canvas.height = Math.round(h * dpi)
    }
    ctx.setTransform(dpi, 0, 0, dpi, 0, 0)
    const speed = Math.hypot(player.vx, player.vy),
      ratio = Math.min(1, speed / 615)
    const bgSize = Math.max(w / 1400, h / 800)
    ctx.drawImage(
      this.sky,
      (w - 1600 * bgSize) / 2 + (3000 - player.x) * 0.025 * bgSize,
      (h - 1000 * bgSize) / 2 + (3000 - player.y) * 0.025 * bgSize,
      1600 * bgSize,
      1000 * bgSize,
    )
    const chase = this.options.camera === 'chase'
    const target = chase ? -Math.PI * 0.5 - player.angle : 0
    this.rotation ??= target
    this.rotation += angleDelta(this.rotation, target) * (1 - Math.exp(-dt * 6.6))
    const zoom = Math.min(w / 590, h / 785, 1.65) * (this.options.reduced ? 1 : 1.1 - ratio * 0.18)
    const cx = w / 2,
      cy = chase ? h * 0.64 : h * 0.5
    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(zoom, zoom)
    ctx.rotate(this.rotation)
    const x = player.x + (chase ? 0 : player.vx * 0.22),
      y = player.y + (chase ? 0 : player.vy * 0.22)
    ctx.translate(-x, -y)
    const viewport = (Math.hypot(w, h) / zoom) * 0.72 + 125
    for (const rock of this.rocks) {
      if (Math.abs(rock.x - x) > viewport || Math.abs(rock.y - y) > viewport) continue
      ctx.fillStyle = '#101931'
      ctx.fill(rock.path)
      ctx.save()
      ctx.clip(rock.path)
      ctx.fillStyle = this.theme.rock
      ctx.fillRect(rock.x - rock.size, rock.y - rock.size, rock.size * 0.74, rock.size * 1.63)
      ctx.fillStyle = this.theme.sky
      ctx.beginPath()
      ctx.moveTo(rock.x - rock.size, rock.y - rock.size * 0.7)
      ctx.lineTo(rock.x + rock.size, rock.y - rock.size)
      ctx.lineTo(rock.x + rock.size * 0.3, rock.y + rock.size * 0.2)
      ctx.fill()
      ctx.restore()
    }
    const { image, x: rx, y: ry, scale } = this.road
    ctx.drawImage(image, rx, ry, image.width / scale, image.height / scale)
    drawGates(ctx, gates)
    this.lesson?.draw(ctx, now, this.rotation, zoom, this.options.reduced)
    if (ghost) {
      ctx.globalAlpha = 0.34
      this.vehicle(ghost, this.ships[this.me], 0, now)
      ctx.globalAlpha = 1
    }
    const cars = []
    for (const [i, s] of ships.entries()) {
      const craft = this.ships[i]
      if (i !== this.me && (s.finished != null || !craft.connected)) continue
      const dx = (s.x - x) * zoom,
        dy = (s.y - y) * zoom
      cars.push({
        i,
        s,
        craft,
        left: cx + dx * Math.cos(this.rotation) - dy * Math.sin(this.rotation),
        top: cy + dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation),
      })
      const v = Math.hypot(s.vx, s.vy),
        tail = craft.trail
      if (tail.length && Math.hypot(tail[0].x - s.x, tail[0].y - s.y) > 95) tail.length = 0
      if (dt > 0 && v > 15) tail.unshift({ x: s.x, y: s.y, a: s.angle, t: now })
      while (tail.length && now - tail.at(-1).t > (s.boosting ? 330 : 190)) tail.pop()
      if (!this.options.reduced && tail.length > 1) {
        for (const side of [-1, 1]) {
          const path = new Path2D()
          for (const p of tail) path.lineTo(p.x - Math.sin(p.a) * side * 7, p.y + Math.cos(p.a) * side * 7)
          const last = tail.at(-1),
            grad = ctx.createLinearGradient(s.x, s.y, last.x, last.y)
          grad.addColorStop(0, s.boosting ? '#cafffe' : '#69bfffcc')
          grad.addColorStop(1, '#4be6ff00')
          stroke(ctx, path, grad, s.boosting ? 8 : 3.5)
        }
      }
    }
    // Render every hull over the trails, with the followed ship on top.
    for (const { i, s, craft } of cars) if (i !== this.me) this.vehicle(s, craft, Math.hypot(s.vx, s.vy), now)
    this.vehicle(player, this.ships[this.me], speed, now)
    this.particles = this.particles.filter((p) => {
      p.x += p.dx * dt
      p.y += p.dy * dt
      p.life -= dt
      ctx.fillStyle = p.life > 0.19 ? '#ffed9d' : '#ff783e'
      ctx.fillRect(p.x, p.y, 3, 3)
      return p.life > 0
    })
    ctx.restore()
    this.labels(cars, zoom, w, h)
    if (player.boosting && !this.options.reduced) {
      ctx.save()
      ctx.translate(cx, cy)
      ctx.strokeStyle = '#b0faff6a'
      ctx.lineWidth = 1.6
      ctx.beginPath()
      for (let i = 0; i < 44; i++) {
        const a = i * 2.39996,
          r = (now * 0.0018 + i * 0.123) % 1
        const dx = Math.cos(a) * w,
          dy = Math.sin(a) * h
        ctx.moveTo(dx * (0.25 + r), dy * (0.25 + r))
        ctx.lineTo(dx * (0.27 + r * 1.13), dy * (0.27 + r * 1.13))
      }
      ctx.stroke()
      ctx.restore()
    }
  }

  labels(cars, zoom, w, h) {
    const ctx = this.ctx,
      radius = 30 * zoom
    const occupied = cars.map(({ left, top }) => ({
      left: left - radius,
      top: top - radius,
      w: 2 * radius,
      h: 2 * radius,
    }))
    ctx.save()
    ctx.font = '700 13px Barlow, sans-serif'
    ctx.textAlign = 'center'
    for (const { i, craft, left, top } of cars) {
      if (i === this.me || left < 0 || left > w || top < 0 || top > h) continue
      const text = Array.from(craft.name).slice(0, 12).join('')
      const width = ctx.measureText(text).width + 14
      const side = left < w / 2 ? -1 : 1
      const positions = [
        [0, -radius - 13],
        [side * (width / 2 + radius + 4), 0],
        [-side * (width / 2 + radius + 4), 0],
      ]
      for (const [dx, dy] of positions) {
        const x = left + dx - width / 2,
          y = top + dy - 9
        if (x < 0 || x + width > w || y < 0 || y + 18 > h) continue
        if (occupied.some((b) => x + width > b.left && y + 18 > b.top && x < b.left + b.w && y < b.top + b.h))
          continue
        occupied.push({ left: x, top: y, w: width, h: 18 })
        ctx.fillStyle = '#051329dc'
        ctx.fillRect(x, y, width, 18)
        ctx.fillStyle = '#fff'
        ctx.fillText(text, x + width / 2, y + 13)
        break
      }
    }
    ctx.restore()
  }

  vehicle(s, craft, speed, now) {
    const ctx = this.ctx
    ctx.save()
    ctx.translate(s.x, s.y)
    ctx.rotate(s.angle)
    if (speed > 5) {
      for (const side of [-1, 1]) {
        const y = side * 6.9,
          end = -27 - (s.boosting ? 45 : 18) * (speed / 500) - Math.sin(now * 0.057) * 3
        const jet = ctx.createLinearGradient(-22, y, end, y)
        jet.addColorStop(0, '#fff')
        jet.addColorStop(0.32, '#63faff')
        jet.addColorStop(1, '#239cff00')
        ctx.fillStyle = jet
        ctx.fillRect(end, y - (s.boosting ? 5 : 3), -end - 22, s.boosting ? 10 : 6)
      }
    }
    if (craft.img.complete && craft.img.naturalWidth) {
      ctx.shadowColor = '#020716cf'
      ctx.shadowBlur = 7
      ctx.shadowOffsetY = 5
      ctx.drawImage(craft.img, -37.6, -28.4, 75.2, 56.8)
    }
    ctx.restore()
  }
}
