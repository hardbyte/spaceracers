import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { time } from '../web/ui.js'

const COURSE = 'Christchurch'
// Same open-water route as the archived Christchurch engine fixture.
const WAYPOINTS = [
  [393, 282],
  [850, 174],
  [1247, 131],
]
const UPDATE_MS = 35
const TIMEOUT_MS = 20_000
const FINISH_TIMEOUT_MS = 45_000
const clock = '[data-classic="time"]'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const screen = (page, name) => page.waitForFunction((name) => document.body.dataset.screen === name, name)
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const speedOf = (ship) => Math.hypot(ship.vx, ship.vy)
const distanceBetween = (ship, start) => Math.hypot(ship.x - start.x, ship.y - start.y)

async function until(read, label, timeout = TIMEOUT_MS) {
  const deadline = performance.now() + timeout
  do {
    const value = read()
    if (value) return value
    await delay(UPDATE_MS)
  } while (performance.now() < deadline)
  assert.fail(`Timed out waiting for ${label}`)
}

async function pilot(browser, url, name, speed) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  try {
    // Feed analog flight controls into the same Gamepad API the game reads for a physical controller.
    await context.addInitScript(() => {
      const pad = {
        mapping: 'standard',
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
      }
      Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] })
      window.classicTestControls = ([turn, throttle]) => {
        pad.axes[0] = turn
        pad.buttons[6].value = Math.max(0, -throttle)
        pad.buttons[7].value = Math.max(0, throttle)
      }
    })
    const page = await context.newPage()
    page.setDefaultTimeout(TIMEOUT_MS)
    const run = { context, page, name, speed, waypoint: 0, errors: [] }
    page.on('pageerror', (error) => run.errors.push(error.message))
    page.on('websocket', (socket) => {
      if (!new URL(socket.url()).pathname.endsWith('/ws')) return
      socket.on('framereceived', ({ payload }) => {
        const event = JSON.parse(payload.toString())
        if (event.type === 'lobby') run.lobby = event
        if (event.type === 'classicState') {
          run.state = event
          if (event.tick === 0) run.grid = event
        }
        if (event.type === 'error') run.errors.push(event.message)
      })
    })
    await page.goto(url, { waitUntil: 'networkidle' })
    await page.evaluate(async () => {
      const engine = await import(new URL('pkg/engine.js', location.href).href)
      await engine.default()
    })
    await screen(page, 'home')
    await button(page, 'Multiplayer').click()
    await page.getByLabel('Pilot name', { exact: true }).fill(name)
    return run
  } catch (error) {
    await context.close()
    throw error
  }
}

function setControls(pilot, turn, throttle) {
  return pilot.page.evaluate((input) => window.classicTestControls(input), [turn, throttle])
}

function drive(pilot) {
  const index = pilot.lobby?.players.findIndex((player) => player.id === pilot.lobby.you)
  const ship = pilot.state?.ships[index]
  if (!ship || ship.finished || pilot.state.done) return setControls(pilot, 0, 0)

  let [x, y] = WAYPOINTS[pilot.waypoint]
  if (Math.hypot(x - ship.x, y - ship.y) < 25 && pilot.waypoint < WAYPOINTS.length - 1) {
    ;[x, y] = WAYPOINTS[++pilot.waypoint]
  }
  const distance = Math.max(1, Math.hypot(x - ship.x, y - ship.y))
  const pace = Math.min(pilot.speed, 18 + distance * 3)
  const forceX = (((x - ship.x) / distance) * pace - ship.vx) * 4 + ship.vx * 0.75
  const forceY = (((y - ship.y) / distance) * pace - ship.vy) * 4 + ship.vy * 0.75
  const bearing = Math.atan2(forceY, forceX) - ship.angle
  const headingError = Math.atan2(Math.sin(bearing), Math.cos(bearing))
  const throttle = (Math.hypot(forceX, forceY) * Math.cos(headingError)) / 650
  return setControls(pilot, clamp(headingError * 4, -1, 1), clamp(throttle, 0, 1))
}

async function finish(pilots) {
  const deadline = performance.now() + FINISH_TIMEOUT_MS
  try {
    while (pilots.some((pilot) => !pilot.state?.done) && performance.now() < deadline) {
      const next = performance.now() + UPDATE_MS
      await Promise.all(pilots.map(drive))
      await delay(Math.max(1, next - performance.now()))
    }
    const [host, guest] = pilots
    const status = host.state?.ships.map(({ x, y, tick, finished }) => ({ x, y, tick, finished }))
    assert.ok(host.state?.done && guest.state?.done, `Race did not finish: ${JSON.stringify(status)}`)
    assert.deepEqual(host.state, guest.state, 'Both Classic clients must receive the same final snapshot')
    assert.equal(host.state.ships.length, 2)
    assert.ok(
      host.state.ships.every((ship) => ship.finished && !ship.retired && ship.tick > 60),
      'Both pilots must cross the finish zone in the authoritative simulation',
    )
  } finally {
    await Promise.allSettled(pilots.map((pilot) => setControls(pilot, 0, 0)))
  }
}

export async function classicPlay(browser, url) {
  const pilots = []
  try {
    const host = await pilot(browser, url, 'Classic Host', 186)
    pilots.push(host)
    const guest = await pilot(browser, url, 'Classic Guest', 157)
    pilots.push(guest)

    await button(host.page, 'Create room').click()
    await screen(host.page, 'setup')
    await button(host.page, 'Classic').click()
    await host.page.locator('#course').selectOption({ label: COURSE })
    await button(host.page, 'Create room').click()
    await screen(host.page, 'lobby')
    const code = (await host.page.locator('.room-code').innerText()).trim()
    assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/)
    await guest.page.getByRole('textbox', { name: 'Room code', exact: true }).fill(code)
    await button(guest.page, 'Join').click()
    await Promise.all([
      screen(guest.page, 'lobby'),
      host.page.getByText(guest.name, { exact: true }).waitFor(),
    ])
    await guest.page.getByText(host.name, { exact: true }).waitFor()
    await until(
      () => pilots.every(({ lobby }) => lobby?.players.length === 2),
      'both authoritative Classic lobbies',
    )
    for (const { lobby } of pilots) {
      assert.equal(lobby.classic, 'christchurch')
      assert.equal(lobby.public, false)
      assert.equal(lobby.code, code)
      assert.deepEqual(
        lobby.players.map(({ name }) => name),
        [host.name, guest.name],
      )
    }

    await button(host.page, 'Start race').click()
    await Promise.all(
      pilots.map(async ({ page }) => {
        await screen(page, 'classic')
        await page.locator('.classic-stage canvas').waitFor({ state: 'visible' })
        await page.waitForFunction((selector) => {
          const text = document.querySelector(selector)?.textContent?.trim()
          return Boolean(text && text !== '00:00.000')
        }, clock)
      }),
    )
    const grid = await until(() => host.grid, 'the initial Classic snapshot')
    assert.equal(grid.ships.length, 2)
    const [hostStart, guestStart] = grid.ships

    await host.page.keyboard.down('KeyW')
    let keyboardFlight
    try {
      keyboardFlight = await until(() => {
        const state = host.state
        if (state && speedOf(state.ships[0]) > 45 && distanceBetween(state.ships[0], hostStart) > 15)
          return state
      }, 'the host to fly using keyboard thrust')
    } finally {
      await host.page.keyboard.up('KeyW')
    }
    assert.ok(distanceBetween(keyboardFlight.ships[1], guestStart) < 1, 'Host thrust must not move the guest')
    await setControls(guest, 0, 0.35)
    const beforeReset = await until(() => {
      const state = host.state
      if (state && distanceBetween(state.ships[1], guestStart) > 25) return state
    }, 'the guest to fly independently before the host resets')
    const previousClocks = await Promise.all(pilots.map(({ page }) => page.locator(clock).innerText()))
    await button(host.page, 'Reset ship').click()
    await until(() => {
      const state = guest.state
      if (!state || state.tick <= beforeReset.tick) return false
      const [reset, other] = state.ships
      return (
        distanceBetween(reset, hostStart) < 1 &&
        speedOf(reset) < 1 &&
        distanceBetween(other, guestStart) > 25 &&
        reset.tick === state.tick &&
        other.tick === state.tick
      )
    }, 'the host reset to appear in the guest snapshot without resetting the guest')
    await Promise.all(
      pilots.map(({ page }, index) =>
        page.waitForFunction(
          ([selector, previous]) => (document.querySelector(selector)?.textContent?.trim() || '') > previous,
          [clock, previousClocks[index]],
        ),
      ),
    )

    await finish(pilots)
    const standings = await Promise.all(
      pilots.map(async ({ page }) => {
        const results = page.locator('.classic-results')
        await results.waitFor({ state: 'visible' })
        await page.locator('#classic-result-title').waitFor({ state: 'visible' })
        const table = page.locator('.classic-standings')
        for (const [index, { name }] of pilots.entries()) {
          const row = table.locator('.finish-row').filter({ hasText: name })
          await row.getByText(time(host.state.ships[index].tick), { exact: true }).waitFor()
        }
        assert.ok(await button(results, 'Leave room').isVisible())
        return table.innerText()
      }),
    )
    assert.equal(standings[0], standings[1], 'Both Classic clients must display the same standings')
    assert.equal(await button(guest.page, 'Rematch').count(), 0)

    await button(host.page, 'Rematch').click()
    await Promise.all(
      pilots.map(async ({ page }) => {
        await screen(page, 'lobby')
        assert.equal((await page.locator('.room-code').innerText()).trim(), code)
        assert.equal(await page.locator('.grid-entry').count(), 2)
      }),
    )
    await until(() => pilots.every(({ lobby }) => lobby?.phase === 'lobby'), 'both rematch lobbies')
    for (const { lobby } of pilots) assert.equal(lobby.classic, 'christchurch')

    await button(guest.page, 'Leave room').click()
    await screen(guest.page, 'online')
    await host.page.getByText(guest.name, { exact: true }).waitFor({ state: 'hidden' })
    await button(host.page, 'Leave room').click()
    await screen(host.page, 'online')
    assert.deepEqual(
      pilots.flatMap(({ errors }) => errors),
      [],
    )
    console.log('✓ Both Classic pilots finish Christchurch, agree on results and reopen the same lobby')
  } finally {
    await Promise.allSettled(pilots.map(({ context }) => context.close()))
  }
}
