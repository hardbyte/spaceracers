import * as engine from './pkg/engine.js'

// Replays and editor previews use exactly the same poses as the live physics.
// A running race can supply sim.gates() directly without rebuilding the track.
export function gatesAt(track, tick) {
  return track.gates?.length ? JSON.parse(engine.sampleGates(JSON.stringify(track), Math.floor(tick))) : []
}

export function drawGates(c, gates) {
  if (!gates.length) return
  c.save()
  c.lineCap = 'round'
  for (const { a, b, radius: r } of gates) {
    c.save()
    c.translate(...a)
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      length = Math.hypot(dx, dy)
    c.rotate(Math.atan2(dy, dx))
    c.beginPath()
    c.moveTo(0, 0)
    c.lineTo(length, 0)
    for (const [color, width] of [
      ['#071425', r * 2 + 6],
      ['#f84532', r * 2],
      ['#ffad33', r * 1.35],
    ]) {
      c.strokeStyle = color
      c.lineWidth = width
      c.stroke()
    }
    c.lineCap = 'butt'
    c.setLineDash([r * 0.75, r * 0.8])
    c.strokeStyle = '#462040'
    c.lineWidth = r * 1.28
    c.stroke()
    c.setLineDash([])
    c.beginPath()
    c.arc(length, 0, r, 0, Math.PI * 2)
    c.fillStyle = '#fe4935'
    c.fill()
    c.lineWidth = 2
    c.strokeStyle = '#fff3b1'
    c.stroke()
    c.fillStyle = '#fff'
    c.fillRect(length - r * 0.42, -r * 0.42, r * 0.84, r * 0.84)
    c.restore()
  }
  c.restore()
}
