const layout = [
  // Keep the first star within the initial camera on short landscape phones.
  [0.026, 0],
  [0.21, -1],
  [0.42, 1],
  [0.65, -1],
  [0.845, 1],
]
const tau = Math.PI * 2
// Leave time to spot the cue and slide across even after a boost pad.
export const cueDistance = 1200
// The race advances up to 180 ms in one animation frame. At boost speed
// that is about 110 world units, so longer moves must not sweep through stars.
const sweepLimit = 130
const outline = Array.from({ length: 10 }, (_, i) => {
  const angle = -Math.PI / 2 + (i * tau) / 10
  const radius = i % 2 ? 0.46 : 1
  return [Math.cos(angle) * radius, Math.sin(angle) * radius]
})

export function createLesson(points, width) {
  let length = 0
  const segments = points.map(([x, y], i) => {
    const [endX, endY] = points[(i + 1) % points.length]
    const dx = endX - x
    const dy = endY - y
    const start = length
    const span = Math.hypot(dx, dy)
    length += span
    return { x, y, dx, dy, start, span }
  })
  const stars = layout.map(([fraction, lane]) => {
    const distance = fraction * length
    const { x, y, dx, dy, start, span } = segments.find((s) => distance < s.start + s.span)
    const along = (distance - start) / span
    const offset = (width * 0.26 * lane) / span
    // The race simulation uses (-dy, dx) as the right side in world coordinates.
    return {
      x: x + dx * along - dy * offset,
      y: y + dy * along + dx * offset,
      distance,
      lane,
      collected: false,
    }
  })
  const pickupRadius = width * 0.16
  let previous
  return {
    stars,
    collect(ship) {
      const { x, y } = ship
      const start = previous
      previous = { x, y }
      if (ship.reset_held) return false
      const dx = start ? x - start.x : 0
      const dy = start ? y - start.y : 0
      const travel = dx * dx + dy * dy
      const sweep = travel > 0 && travel <= sweepLimit * sweepLimit
      for (const star of stars) {
        if (star.collected) continue
        let gap = Math.hypot(star.x - x, star.y - y)
        if (sweep) {
          const along = ((star.x - start.x) * dx + (star.y - start.y) * dy) / travel
          if (along > 0 && along < 1)
            gap = Math.hypot(star.x - (start.x + dx * along), star.y - (start.y + dy * along))
        }
        if (gap > pickupRadius) continue
        star.collected = true
        return true
      }
      return false
    },
    next(ship) {
      return stars.find((star) => !star.collected && star.distance >= ship.course_distance) ?? null
    },
    draw(ctx, now, rotation, zoom, reduced) {
      const size = Math.max(26, 14 / zoom)
      for (const star of stars) {
        if (star.collected) {
          star.pickedAt ??= now
          const t = (now - star.pickedAt) / 390
          if (!reduced && t >= 0 && t < 1) sparkle(ctx, star, size, t)
        } else drawStar(ctx, star, size, rotation, reduced ? 0 : Math.sin(now / 280 + star.distance) * 0.08)
      }
    },
  }
}

function drawStar(ctx, star, size, rotation, pulse) {
  ctx.save()
  ctx.translate(star.x, star.y)
  ctx.rotate(-rotation)
  ctx.scale(size, size)
  ctx.beginPath()
  ctx.arc(0, 0, 1.35 + pulse, 0, tau)
  ctx.fillStyle = '#ffbc4128'
  ctx.fill()
  ctx.strokeStyle = '#ffd36ca0'
  ctx.lineWidth = 0.055
  ctx.stroke()
  ctx.beginPath()
  for (const [x, y] of outline) ctx.lineTo(x, y)
  ctx.closePath()
  ctx.fillStyle = '#ffc33f'
  ctx.fill()
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#45220a'
  ctx.lineWidth = 0.105
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(0, -0.78)
  ctx.lineTo(0.14, -0.22)
  ctx.lineTo(0.63, -0.23)
  ctx.lineTo(0, 0.16)
  ctx.lineTo(-0.65, -0.23)
  ctx.lineTo(-0.18, -0.26)
  ctx.closePath()
  ctx.fillStyle = '#fff2b2'
  ctx.fill()
  ctx.restore()
}

function sparkle(ctx, star, size, progress) {
  ctx.save()
  ctx.translate(star.x, star.y)
  ctx.globalAlpha = 1 - progress
  ctx.strokeStyle = '#ffc33f'
  ctx.lineWidth = size * 0.08
  ctx.beginPath()
  ctx.arc(0, 0, size * (0.6 + progress * 1.65), 0, tau)
  ctx.stroke()
  ctx.fillStyle = '#fff2b2'
  const distance = size * (0.8 + progress * 1.5)
  for (let i = 0; i < 5; i++) {
    const angle = (i * tau) / 5
    ctx.beginPath()
    ctx.arc(Math.cos(angle) * distance, Math.sin(angle) * distance, size * 0.11, 0, tau)
    ctx.fill()
  }
  ctx.restore()
}
