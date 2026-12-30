import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const DRIVE_INTERVAL_MS = 37
const FINISH_TIMEOUT_MS = 90_000
const STEERING_DEADBAND = 0.45
const wrapAngle = (radians) => Math.atan2(Math.sin(radians), Math.cos(radians))
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

// Use the live engine's sampled centerline and distance units. This keeps the
// pilot on the same path even if a later edition changes the track geometry.
async function centerline(page, track) {
  const points = await page.evaluate(async (track) => {
    const { sample } = await import(new URL('pkg/engine.js', location.href).href)
    return JSON.parse(sample(JSON.stringify(track)))
  }, track)
  let length = 0
  const segments = points.map(([x, y], index) => {
    const [nextX, nextY] = points[(index + 1) % points.length]
    const span = Math.hypot(nextX - x, nextY - y)
    const segment = { start: length, x, y, dx: (nextX - x) / span, dy: (nextY - y) / span }
    length += span
    return segment
  })
  return (distance) => {
    const progress = ((distance % length) + length) % length
    const { start, x, y, dx, dy } = segments.findLast((segment) => segment.start <= progress)
    return { x: x + (progress - start) * dx, y: y + (progress - start) * dy, dx, dy }
  }
}

class KeyboardPilot {
  keys = new Set()
  turnCarry = 0
  lobby = null
  state = null

  constructor(page, socket, lane) {
    this.page = page
    this.socket = socket
    this.lane = lane
    this.readFrame = ({ payload }) => {
      const event = JSON.parse(payload.toString())
      if (event.type === 'lobby') this.lobby = event
      if (event.type === 'state') this.state = event
    }
    socket.on('framereceived', this.readFrame)
  }

  async setKeys(desired) {
    for (const key of this.keys) {
      if (!desired.has(key)) await this.page.keyboard.up(key)
    }
    for (const key of desired) {
      if (!this.keys.has(key)) await this.page.keyboard.down(key)
    }
    this.keys = desired
  }

  async stop() {
    this.socket.off('framereceived', this.readFrame)
    await this.setKeys(new Set())
  }

  async drive(pathAt) {
    const index = this.lobby?.players.findIndex((player) => player.id === this.lobby.you)
    const ship = this.state?.ships[index]
    if (!ship || ship.finished !== null || this.state.done) return this.setKeys(new Set())

    const speed = Math.hypot(ship.vx, ship.vy)
    const distance = ship.course_distance
    let curvature = 0
    let tangent = pathAt(distance)
    for (const lookAhead of [65, 130, 195]) {
      const next = pathAt(distance + lookAhead)
      curvature = Math.max(curvature, Math.abs(tangent.dx * next.dy - tangent.dy * next.dx) / 65)
      tangent = next
    }
    const radius = 1 / Math.max(curvature, 0.0001)
    const lane = this.lane * clamp(radius * 0.48 - 10, 0, 42)
    const target = pathAt(distance + Math.min(190, 89 + speed * 0.195))
    const heading = Math.atan2(target.y + target.dx * lane - ship.y, target.x - target.dy * lane - ship.x)
    const error = wrapAngle(heading - ship.angle)
    const slip = speed > 110 ? wrapAngle(Math.atan2(ship.vy, ship.vx) - ship.angle) : 0
    const steering = clamp(error * 3.2 - slip * 0.29 - ship.angular_velocity * 0.19, -1, 1)

    // Carry fractional steering forward so ordinary left and right key presses
    // approximate a smooth turn. The page still sends all actual race inputs.
    const wanted = new Set()
    this.turnCarry = clamp(this.turnCarry + steering, -1, 1)
    if (this.turnCarry >= STEERING_DEADBAND) {
      wanted.add('ArrowRight')
      this.turnCarry -= 1
    } else if (this.turnCarry <= -STEERING_DEADBAND) {
      wanted.add('ArrowLeft')
      this.turnCarry += 1
    }

    // Separate the pace targets and give each pilot its own lane. Leave a
    // margin for keyboard and snapshot latency when braking for a bend.
    const cruise = this.lane < 0 ? 416 : 395
    const cornerSpeed = Math.max(180, Math.sqrt(670 * radius))
    const pace = Math.min(cruise, cornerSpeed) * (1 - Math.min(Math.abs(error), 1.3) * 0.52)
    if (speed < pace - 6) wanted.add('ArrowUp')
    if (speed > pace + 60) wanted.add('ArrowDown')
    await this.setKeys(wanted)
  }
}

/** Start the joined room through the UI and drive two clients to the finish. */
export async function finishRace(host, guest, hostSocket, guestSocket) {
  const pilots = [new KeyboardPilot(host, hostSocket, -1), new KeyboardPilot(guest, guestSocket, 1)]
  try {
    await Promise.all([
      host.getByRole('button', { name: 'Start race', exact: true }).click(),
      ...pilots.map(({ page }) => page.locator('.countdown').filter({ hasText: /[123]/ }).waitFor()),
    ])
    const track = pilots[0].lobby?.track
    assert.equal(track?.name, 'Solstice Run')
    assert.equal(track.laps, 1)
    assert.equal(pilots[0].lobby.bots, 0)
    const pathAt = await centerline(host, track)
    const deadline = performance.now() + FINISH_TIMEOUT_MS
    while (pilots.some((pilot) => !pilot.state?.done) && performance.now() < deadline) {
      const nextUpdate = performance.now() + DRIVE_INTERVAL_MS
      await Promise.all(pilots.map((pilot) => pilot.drive(pathAt)))
      await delay(Math.max(1, nextUpdate - performance.now()))
    }

    const [hostState, guestState] = pilots.map((pilot) => pilot.state)
    const progress = hostState?.ships.map((ship) => ({ progress: ship.progress, finishTick: ship.finished }))
    assert.ok(
      hostState?.done && guestState?.done,
      `Timed out waiting for both results: ${JSON.stringify(progress)}`,
    )
    assert.deepEqual(hostState, guestState, 'Both browsers must receive the same final snapshot')
    assert.equal(hostState.ships.length, 2)
    assert.ok(
      hostState.ships.every((ship) => Number.isInteger(ship.finished)),
      'Both pilots must cross the finish',
    )
    const rows = await Promise.all(
      pilots.map(async ({ page }) => {
        await page.locator('.finish-row').nth(1).waitFor()
        return page.locator('.finish-row').allTextContents()
      }),
    )
    assert.deepEqual(rows[0], rows[1], 'Both browsers must display the same standings and times')
    return hostState.ships.map((ship) => (ship.finished / 60).toFixed(3))
  } finally {
    await Promise.allSettled(pilots.map((pilot) => pilot.stop()))
  }
}
