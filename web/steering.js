// Distances are CSS pixels. Leave a neutral patch for fingers that wobble,
// then build up gently so a small movement isn't a full-lock turn.
export function stick(x, y, reach) {
  const distance = Math.hypot(x, y)
  const dead = 6
  if (distance <= dead) return { x: 0, y: 0, power: 0 }
  const power = Math.min(1, (distance - dead) / (reach - dead))
  const scale = (power * (0.54 + 0.46 * power)) / distance
  return { x: x * scale, y: y * scale, power }
}

// Easy steer chooses a position across the road. Give short slides enough
// range to change lanes, then ease out towards the edge of the pad.
export function easyLane({ x, power }) {
  return Math.sign(x) * power * (2 - power)
}

// The camera stays north-up in Classic and Salvage. Turn towards the
// finger's compass bearing by the short arc, slowing before a sharp turn.
// In particular, don't fly straight into a wall while turning around.
export function aim(ship, stick, cruise = false) {
  if (!stick.power) return { turn: 0, throttle: 0 }
  const delta = Math.atan2(stick.y, stick.x) - ship.angle
  const error = Math.atan2(Math.sin(delta), Math.cos(delta))
  const turn = Math.max(-1, Math.min(1, error * 2.1))
  const forward = ship.vx * Math.cos(ship.angle) + ship.vy * Math.sin(ship.angle)
  const alignment = Math.max(0, Math.cos(error))
  if (cruise) {
    // On the coast a constant, even very small, thrust builds up enough
    // speed to cross a channel before the pilot can turn. Ask for a speed
    // instead, braking through bends and counting sideways drift too.
    const target = (42 + 53 * stick.power) * alignment ** 2
    const throttle = Math.max(-0.85, Math.min(1, (target - Math.hypot(ship.vx, ship.vy)) / 100))
    return { turn, throttle }
  }
  const throttle =
    Math.abs(error) > 1.08 && forward > 35
      ? -Math.min(0.85, forward / 105)
      : (0.25 + 0.75 * stick.power) * alignment ** 2
  return { turn, throttle }
}
