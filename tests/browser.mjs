/**
 * End-to-end smoke test using real browsers, WebAssembly and WebSockets.
 *
 * Once: npm ci && npx playwright install chromium
 * Build: npm run build && cargo build --locked --bin spacerace-server
 * Run:   node tests/browser.mjs
 * Or:    BASE_URL=http://127.0.0.1:5173 CHROME_CHANNEL=chrome node tests/browser.mjs
 * Other engines: PLAYWRIGHT_BROWSERS_PATH=$PWD/output/browsers BROWSER_ENGINE=webkit node tests/browser.mjs
 *
 * Without BASE_URL an existing release/debug server binary starts on an ephemeral
 * loopback port and is stopped afterward. SERVER_BINARY overrides its location.
 * CHROME_CHANNEL selects an installed Chrome channel instead of bundled Chromium.
 * BROWSER_ENGINE=webkit or firefox selects another installed Playwright engine.
 * PLAYWRIGHT_BROWSERS_PATH can select a local browser bundle directory.
 * BROWSER_SCOPE=league, game, mobile, learn, classic, arena, cup, blood, starter or finish selects a section (default: all).
 * The finish scope runs the two-browser race, rematch and host migration.
 * BROWSER_ARTIFACT_DIR optionally saves screenshots when an assertion fails.
 * This script uses fresh isolated profiles and never changes the user's browser.
 */
import assert from 'node:assert/strict'
import { access, mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { holdControl, launchBrowser, mobileOptions } from './browser-support.mjs'
import { arenaPlay } from './arena-play.mjs'
import { finishRace } from './finish.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const timeout = 20_000
const issues = []
const pages = []
const scope = process.env.BROWSER_SCOPE || 'all'
let server, browser

async function serverURL() {
  if (process.env.BASE_URL) return new URL(process.env.BASE_URL).href
  const candidates = process.env.SERVER_BINARY
    ? [resolve(process.env.SERVER_BINARY)]
    : ['target/release/spacerace-server', 'target/debug/spacerace-server'].map((path) => resolve(repo, path))
  let binary
  for (const candidate of candidates) {
    try {
      await access(candidate)
      binary = candidate
      break
    } catch {
      /* Try the next built binary. */
    }
  }
  assert.ok(binary, 'Build the server first: cargo build --locked --bin spacerace-server, or set BASE_URL.')
  server = spawn(binary, [], {
    cwd: repo,
    env: { ...process.env, BIND_ADDR: '127.0.0.1:0', WEB_ROOT: resolve(repo, 'web') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return new Promise((accept, reject) => {
    let output = ''
    const timer = setTimeout(
      () => reject(new Error(`Server did not start within 15 seconds.\n${output}`)),
      15_000,
    )
    const fail = (error) => {
      clearTimeout(timer)
      reject(error)
    }
    server.once('error', fail)
    server.once('exit', (code) => fail(new Error(`Server exited with code ${code}.\n${output}`)))
    const read = (chunk) => {
      output = (output + chunk.toString()).slice(-8000)
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/)
      if (match) {
        clearTimeout(timer)
        accept(match[0] + '/')
      }
    }
    server.stdout.on('data', read)
    server.stderr.on('data', read)
  })
}

async function waitForServer(url) {
  const deadline = Date.now() + timeout
  let lastError
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (response.ok) return
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await delay(100)
  }
  throw new Error(`Space Racers is unavailable at ${url}: ${lastError?.message}`)
}

function watch(page, name) {
  pages.push({ page, name })
  page.setDefaultTimeout(timeout)
  page.on('pageerror', (error) => issues.push(`${name}: ${error.stack || error.message}`))
  page.on('console', (event) => {
    if (event.type() === 'error') issues.push(`${name}: ${event.text()}`)
  })
  return page
}

async function boot(page, url) {
  await page.goto(url, { waitUntil: 'networkidle' })
  await screen(page, 'home')
  // Wait for the same shared initialization promise as app.js, without adding a
  // test hook or relying on arbitrary delays before selecting a race.
  await page.evaluate(async () => {
    const engine = await import(new URL('pkg/engine.js', location.href).href)
    await engine.default()
  })
  await page.getByRole('navigation', { name: 'Main menu' }).waitFor()
}

async function screen(page, name) {
  await page.waitForFunction((expected) => document.body.dataset.screen === expected, name, { timeout })
}

const action = (page, name) => page.locator(`[data-action="${name}"]`)
const menu = (page, name) =>
  page.getByRole('navigation', { name: 'Main menu' }).getByRole('button', { name, exact: true })
const pause = (page) => page.getByRole('button', { name: 'Race menu', exact: true })

async function editorReady(page) {
  await page.waitForFunction(() =>
    document.querySelector('.editor-status')?.textContent.includes('Ready to race'),
  )
}

async function replayReady(page) {
  // A hash changes before its hashchange handler finishes computing the heat.
  // Wait for the rendered picker to agree with the URL before inspecting it.
  await page.waitForFunction(
    () =>
      document.querySelector('.race-picker .heat-links a.chosen')?.hash === location.hash &&
      Boolean(document.querySelector('#replay canvas')),
  )
}

async function advanceRace(page, key = 'KeyW') {
  await page.keyboard.down(key)
  try {
    await page.waitForFunction(() => Number(document.querySelector('#speed')?.textContent) > 35)
    assert.notEqual(
      await page.locator('#elapsed').innerText(),
      '00:00.000',
      'Race clock must advance with driving',
    )
  } finally {
    await page.keyboard.up(key)
  }
}

async function noOverflow(page, label) {
  const sizes = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    view: (document.querySelector('#view') || document.querySelector('main')).scrollWidth,
    available: (document.querySelector('#view') || document.querySelector('main')).clientWidth,
  }))
  assert.ok(
    sizes.document <= sizes.viewport + 1 && sizes.view <= sizes.available + 1,
    `${label} has horizontal overflow: ${JSON.stringify(sizes)}`,
  )
}

async function artifacts() {
  if (!process.env.BROWSER_ARTIFACT_DIR) return
  await mkdir(process.env.BROWSER_ARTIFACT_DIR, { recursive: true })
  await Promise.allSettled(
    pages
      .filter(({ page }) => !page.isClosed())
      .map(({ page, name }) =>
        page.screenshot({ path: resolve(process.env.BROWSER_ARTIFACT_DIR, `${name}-failure.png`) }),
      ),
  )
}

async function solo(page) {
  // Exercise the actual home keyboard navigation, rather than only clicking.
  await page.keyboard.press('ArrowDown')
  assert.match(await page.locator('.choice.active').innerText(), /multiplayer/i)
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await screen(page, 'setup')
  await page.getByRole('button', { name: 'Time trial', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Moving gates' }).check()
  await page.getByRole('button', { name: 'Fewer Laps', exact: true }).click({ clickCount: 2 })
  assert.equal(await page.locator('#laps').innerText(), '1')
  await page.getByRole('button', { name: 'Start race', exact: true }).click()
  await screen(page, 'race')
  await page.locator('#world').waitFor({ state: 'visible' })
  await advanceRace(page)
  await page.keyboard.press('KeyD')
  await page.keyboard.press('Space')
  await page.keyboard.press('Escape')
  await page.getByRole('heading', { name: 'Paused', exact: true }).waitFor()
  const pausedAt = await page.locator('#elapsed').innerText()
  await delay(300)
  assert.equal(await page.locator('#elapsed').innerText(), pausedAt, 'Solo clock must stop when paused')
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await advanceRace(page, 'ArrowUp')
  await pause(page).click()
  await page.getByRole('button', { name: 'Restart race', exact: true }).click()
  assert.equal(await page.locator('#speed').innerText(), '0', 'Restart clears velocity')
  assert.equal(await page.locator('#elapsed').innerText(), '00:00.000', 'Restart resets the timer')
  await pause(page).click()
  await page.getByRole('button', { name: 'Race setup', exact: true }).click()
  await screen(page, 'setup')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await screen(page, 'home')
  console.log('✓ Menu keyboard navigation, solo driving/HUD, pause/resume, restart and exit')
}

async function skin(page, url) {
  await menu(page, 'Ship hangar').click()
  await screen(page, 'hangar')
  await page.getByRole('button', { name: 'Pulsar', exact: true }).click()
  await page.getByRole('button', { name: 'Set color to #37b9ff', exact: true }).click()
  await page.getByRole('button', { name: 'Set accent to #ed64cf', exact: true }).click()
  await page.getByRole('button', { name: 'Chevron', exact: true }).click()
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Insignia').click()
  const grid = page.locator('.pixel-grid')
  const bounds = await grid.boundingBox()
  const painted = grid.locator('button[aria-pressed=true]')
  await page.mouse.move(bounds.x + bounds.width / 16, bounds.y + bounds.height / 16)
  await page.mouse.down()
  await page.mouse.move(bounds.x + (bounds.width * 15) / 16, bounds.y + bounds.height / 16, { steps: 2 })
  await page.mouse.up()
  assert.equal(await painted.count(), 8, 'A fast swipe fills every pixel in the line')
  await button('Undo').click()
  assert.equal(await painted.count(), 0)
  await button('Redo').click()
  assert.equal(await painted.count(), 8)
  await button('Row 1, column 1').focus()
  await page.keyboard.press('Space')
  assert.equal(await painted.count(), 7)
  await button('Heart stencil').click()
  await button('Apply design').click()
  await page.locator('.ship-preview .ship-insignia').waitFor()
  await button('Ship code').click()
  const current = await page.getByLabel('Current design').inputValue()
  assert.equal(current, 'SR1-32-37B9FF-ED64CF-0066FFFF7E3C1800')
  await button('Close').click()
  await button('Restore defaults').click()
  assert.equal(await page.locator('.ship-preview .ship-insignia').count(), 0)
  await button('Ship code').click()
  await page.getByLabel('Import another design').fill('SR1-00-invalid')
  await button('Preview design').click()
  await page.getByText(/Check the code/).waitFor()
  await page.getByLabel('Import another design').fill(current)
  await button('Preview design').click()
  await page.getByRole('button', { name: 'Equip ship', exact: true }).click()
  await boot(page, url)
  await menu(page, 'Ship hangar').click()
  assert.equal(
    await page.getByRole('button', { name: 'Pulsar', exact: true }).getAttribute('aria-pressed'),
    'true',
  )
  assert.equal(
    await page.getByRole('button', { name: 'Chevron', exact: true }).getAttribute('aria-pressed'),
    'true',
  )
  await page.locator('.ship-preview .ship-insignia').waitFor()
  assert.equal(await page.locator('#color').inputValue(), '#37b9ff')
  assert.equal(await page.locator('#accent').inputValue(), '#ed64cf')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await screen(page, 'home')
  console.log(
    '✓ Custom insignia painting, undo, keyboard, ship code validation and equipped livery survive a reload',
  )
}

async function editor(page, url) {
  await menu(page, 'Track editor').click()
  await screen(page, 'editor')
  await editorReady(page)
  await page.getByLabel('Name', { exact: true }).fill('QA Orbit')
  await page.getByLabel('Atmosphere', { exact: true }).selectOption('2')
  await page.getByLabel('Laps', { exact: true }).selectOption('1')
  const nodeX = page.getByRole('spinbutton', { name: 'Selected node X coordinate', exact: true })
  await nodeX.fill(String(Number(await nodeX.inputValue()) + 80))
  await action(page, 'add').click()
  await editorReady(page)
  await action(page, 'undo').click()
  await editorReady(page)
  await action(page, 'redo').click()
  await editorReady(page)
  await action(page, 'gate').click()
  assert.equal(await action(page, 'gate').getAttribute('aria-pressed'), 'true')
  await editorReady(page)
  await action(page, 'save').click()
  await action(page, 'back').click()
  await screen(page, 'home')
  await boot(page, url)
  await menu(page, 'Track editor').click()
  await page.getByLabel('My circuits', { exact: true }).selectOption({ label: 'QA Orbit' })
  await editorReady(page)
  assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'QA Orbit')
  assert.equal(await page.getByLabel('Atmosphere', { exact: true }).inputValue(), '2')
  assert.equal(await page.getByLabel('Laps', { exact: true }).inputValue(), '1')
  const exported = await page.evaluate(() => JSON.parse(localStorage.getItem('spaceracers.v2.tracks')))
  assert.equal(exported.find((t) => t.name === 'QA Orbit').gates.length, 1)
  await action(page, 'test').click()
  await screen(page, 'race')
  await advanceRace(page)
  await pause(page).click()
  await page.getByRole('button', { name: 'Back to editor', exact: true }).click()
  await screen(page, 'editor')
  assert.equal(
    await page.getByLabel('Name', { exact: true }).inputValue(),
    'QA Orbit',
    'Test return must preserve editor draft',
  )
  await page.getByLabel('Name', { exact: true }).fill('QA Orbit unsaved')
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Unsaved changes', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Keep editing', exact: true }).click()
  await action(page, 'undo').click()
  await action(page, 'back').click()
  await screen(page, 'home')
  console.log('✓ Track editing, undo/redo, saving/reloading, test drive and unsaved changes')
}

async function rooms(url) {
  const hostContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const guestContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  try {
    const host = watch(await hostContext.newPage(), 'host')
    const guest = watch(await guestContext.newPage(), 'guest')
    await Promise.all([boot(host, url), boot(guest, url)])
    await menu(host, 'Ship hangar').click()
    await host.getByRole('button', { name: 'Insignia', exact: true }).click()
    await host.getByRole('button', { name: 'Bolt stencil', exact: true }).click()
    await host.getByRole('button', { name: 'Apply design', exact: true }).click()
    await host.getByRole('button', { name: 'Equip ship', exact: true }).click()
    await menu(host, 'Multiplayer').click()
    await host.getByLabel('Pilot name', { exact: true }).fill('QA Host')
    await host.getByRole('button', { name: 'Create room', exact: true }).click()
    await screen(host, 'setup')
    await host.getByRole('combobox', { name: 'Circuit', exact: true }).selectOption({ label: 'Solstice Run' })
    await host.getByRole('button', { name: 'Fewer Laps', exact: true }).click({ clickCount: 2 })
    assert.equal(await host.locator('#laps').innerText(), '1')
    assert.equal(await host.locator('#bots').innerText(), '0')
    const hostSocketOpened = host.waitForEvent('websocket')
    await host.getByRole('button', { name: 'Create room', exact: true }).click()
    const hostSocket = await hostSocketOpened
    await screen(host, 'lobby')
    const code = (await host.locator('.room-code').innerText()).trim()
    assert.match(code, /^[A-Z0-9]{6}$/)
    await menu(guest, 'Multiplayer').click()
    await guest.getByLabel('Pilot name', { exact: true }).fill('QA Guest')
    await guest.getByRole('textbox', { name: 'Room code', exact: true }).fill(code)
    const socketOpened = guest.waitForEvent('websocket')
    await guest.getByRole('button', { name: 'Join', exact: true }).click()
    const guestSocket = await socketOpened
    await screen(guest, 'lobby')
    await host.locator('.grid-entry').filter({ hasText: 'QA Guest' }).waitFor()
    await guest.locator('.grid-entry').filter({ hasText: 'QA Host' }).locator('.ship-insignia').waitFor()
    await guest.locator('.grid-entry').filter({ hasText: 'QA Host' }).waitFor()
    const times = await finishRace(host, guest, hostSocket, guestSocket)
    await guest.getByText('Waiting for the host to reopen the lobby.').waitFor()
    await host.getByRole('button', { name: 'Open rematch lobby', exact: true }).click()
    await Promise.all(
      [host, guest].map(async (page) => {
        await screen(page, 'lobby')
        assert.equal((await page.locator('.room-code').innerText()).trim(), code)
        assert.equal(await page.locator('.grid-entry').count(), 2)
        const grid = await page.locator('.grid-entry').allTextContents()
        assert.match(grid[0], /QA Host/)
        assert.match(grid[1], /QA Guest/)
      }),
    )
    console.log(
      `✓ Both browsers finish ${code} (${times.join('s, ')}s), agree on standings and reopen the same lobby`,
    )

    await host.getByRole('button', { name: 'Start race', exact: true }).click()
    await Promise.all([screen(host, 'race'), screen(guest, 'race')])
    await Promise.all([advanceRace(host), advanceRace(guest)])
    const hostMigrated = guestSocket.waitForEvent('framereceived', {
      timeout,
      predicate: (event) => {
        try {
          const message = JSON.parse(event.payload)
          return (
            message.type === 'lobby' &&
            message.host === message.you &&
            message.players.some((player) => player.name === 'QA Host' && !player.connected)
          )
        } catch {
          return false
        }
      },
    })
    await hostContext.close()
    await hostMigrated
    const before = await guest.locator('#elapsed').innerText()
    await guest.waitForFunction(
      (previous) => document.querySelector('#elapsed')?.textContent !== previous,
      before,
    )
    await screen(guest, 'race')
    await pause(guest).click()
    // Let Leave room finish the socket close handshake before disposing the
    // context, so teardown cannot interrupt an otherwise valid app close.
    await Promise.all([
      guestSocket.waitForEvent('close', { timeout }),
      guest.getByRole('button', { name: 'Leave room', exact: true }).click(),
    ])
    await screen(guest, 'online')
    await guest.getByRole('heading', { name: 'Multiplayer', exact: true }).waitFor()
    console.log('✓ Rematch starts, guest takes over after host disconnect and leaves cleanly')
  } catch (error) {
    await artifacts()
    throw error
  } finally {
    await Promise.allSettled([hostContext.close(), guestContext.close()])
  }
}

async function mobile(url) {
  const context = await browser.newContext(
    mobileOptions(browser, {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
    }),
  )
  try {
    const page = watch(await context.newPage(), 'mobile')
    const button = (name) => page.getByRole('button', { name, exact: true })
    const steeringMode = page.locator('select[name="steering"]')
    const pad = page.locator('.steer-pad[data-steer]')
    const launchTrial = async () => {
      await menu(page, 'Quick race').click()
      await button('Time trial').click()
      await screen(page, 'setup')
      await noOverflow(page, 'Mobile setup')
      await button('Start race').click()
      await screen(page, 'race')
      await noOverflow(page, 'Mobile race')
    }
    const steer = async () => {
      const box = await pad.boundingBox()
      assert.ok(box && box.width >= 40 && box.height >= 40, 'Steering needs a usable touch target')
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, travel: box.width / 2 + 7 }
    }
    const watchRaceInput = () =>
      page.evaluate(async () => {
        const { Simulation } = await import(new URL('pkg/engine.js', location.href).href)
        const step = Simulation.prototype.step
        const laneInput = Simulation.prototype.laneInput
        Simulation.prototype.step = function (player, turn, throttle, boost, reset) {
          window.raceTestInput = { turn, throttle }
          return step.call(this, player, turn, throttle, boost, reset)
        }
        Simulation.prototype.laneInput = function (player, lane) {
          window.raceTestLane = lane
          return laneInput.call(this, player, lane)
        }
      })
    // Easy steer chooses a lane. The course controller can turn or brake
    // while following it, even when the pilot holds the pad at its centre.
    const waitForLane = (direction) =>
      page.waitForFunction(
        (direction) => (direction === 0 ? window.raceTestLane === 0 : direction * window.raceTestLane > 0.1),
        direction,
      )
    const waitForDrive = (direction, thrust) =>
      page.waitForFunction(
        ([direction, thrust]) => {
          const input = window.raceTestInput
          return (
            input &&
            (direction === 0 ? input.turn === 0 : direction * input.turn > 0.1) &&
            (thrust ? input.throttle > 0 : input.throttle === 0)
          )
        },
        [direction, thrust],
      )

    await boot(page, url)
    await noOverflow(page, 'Mobile home')
    await menu(page, 'Ship hangar').click()
    await noOverflow(page, 'Mobile hangar')
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await menu(page, 'Track editor').click()
    await editorReady(page)
    await noOverflow(page, 'Mobile editor')
    await action(page, 'save').scrollIntoViewIfNeeded()
    assert.ok(await action(page, 'save').isVisible(), 'Mobile editor save control must be reachable')
    await action(page, 'back').click()
    await watchRaceInput()
    await launchTrial()
    await pad.waitFor()
    assert.equal(await button('Turn left').count(), 0, 'Drag steering is the default')
    assert.equal(await button('Thrust').count(), 0, 'Drag steering does not need a second finger to fly')
    const { x, y, travel } = await steer()
    const touch = await holdControl(page, { x: x + 20, y })
    try {
      await waitForLane(0)
      await page.waitForFunction(() => Number(document.querySelector('#speed')?.textContent) > 35)
      await touch.move(x + travel, y)
      await waitForLane(1)
      await touch.move(x - travel / 2, y)
      await waitForLane(-1)
      assert.ok(await pad.evaluate((element) => element.classList.contains('held')))
    } finally {
      await touch.release()
    }
    await waitForDrive(0, false)
    await page.locator('.steer-pad.held').waitFor({ state: 'hidden' })

    const edge = await holdControl(page, { x: x - travel * 0.7, y })
    try {
      await waitForLane(-1)
    } finally {
      await edge.release()
    }
    await waitForDrive(0, false)

    const canvas = page.locator('#world')
    const field = await canvas.boundingBox()
    const start = { x: field.x + field.width / 2, y: field.y + field.height / 2 }
    const cancelled = await holdControl(page, start)
    try {
      await cancelled.move(start.x + travel / 2, start.y)
      await waitForLane(1)
      await cancelled.cancel()
      await waitForDrive(0, false)
    } finally {
      await cancelled.release()
    }
    await page.locator('.steer-pad.held').waitFor({ state: 'hidden' })
    await pause(page).click()
    await button('Race setup').click()
    await screen(page, 'setup')
    console.log(`✓ Mobile layouts and race steering work with a continuous ${touch.type.toLowerCase()} drag`)

    await button('Classic').click()
    await page.getByRole('combobox', { name: 'Circuit', exact: true }).selectOption({ label: 'Starmap' })
    await button('Start race').click()
    await screen(page, 'classic')
    await button('Restart trial').waitFor()
    await page.waitForFunction(() => document.querySelector('[data-classic="reset"]')?.disabled === false)
    await noOverflow(page, 'Mobile Classic')
    const classicPoint = await steer()
    const classicTouch = await holdControl(page, classicPoint)
    try {
      await classicTouch.move(classicPoint.x + 30, classicPoint.y - 30)
      await page.waitForFunction(
        () => document.querySelector('[data-classic="time"]')?.textContent !== '00:00.000',
      )
    } finally {
      await classicTouch.release()
    }
    await page.locator('.steer-pad.held').waitFor({ state: 'hidden' })
    await button('Back to Classic courses').click()
    await screen(page, 'setup')
    await button('Back').click()
    await screen(page, 'home')
    console.log('✓ Mobile Classic launches with drag steering')

    await button('Settings').click()
    assert.equal(await steeringMode.inputValue(), 'drag')
    await steeringMode.selectOption('direct')
    await button('Done').click()
    await launchTrial()
    const raw = await steer()
    const direct = await holdControl(page, { x: raw.x + 20, y: raw.y })
    try {
      await waitForDrive(1, true)
      await direct.move(raw.x - 20, raw.y)
      await waitForDrive(-1, true)
      await direct.move(raw.x, raw.y)
      await waitForDrive(0, true)
    } finally {
      await direct.release()
    }
    await waitForDrive(0, false)
    await pause(page).click()
    await button('Race setup').click()
    await screen(page, 'setup')
    await button('Back').click()
    await screen(page, 'home')
    console.log('✓ Direct drag still turns from the centre of the pad without lane assistance')

    await button('Settings').click()
    await steeringMode.selectOption('buttons')
    await button('Done').click()
    await boot(page, url)
    await watchRaceInput()
    await button('Settings').click()
    assert.equal(
      await steeringMode.inputValue(),
      'buttons',
      'Button steering persists after loading the page',
    )
    await button('Done').click()
    await launchTrial()
    assert.equal(await pad.count(), 0, 'Button steering replaces the drag pad')
    for (const [name, direction] of [
      ['Turn left', -1],
      ['Turn right', 1],
    ]) {
      const arrow = button(name)
      await arrow.waitFor()
      const { x, y, width, height } = await arrow.boundingBox()
      const held = await holdControl(page, { x: x + width / 2, y: y + height / 2 })
      try {
        await waitForDrive(direction, false)
      } finally {
        await held.release()
      }
      await waitForDrive(0, false)
    }
    const thrust = button('Thrust')
    await thrust.waitFor()
    const box = await thrust.boundingBox()
    assert.ok(box && box.width >= 40 && box.height >= 40, 'Thrust needs a usable touch target')
    const pedal = await holdControl(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
    try {
      await page.waitForFunction(() => Number(document.querySelector('#speed')?.textContent) > 35)
      assert.ok(
        await thrust.evaluate((button) => button.classList.contains('held')),
        `${pedal.type} must hold thrust`,
      )
    } finally {
      await pedal.release()
    }
    await page.waitForFunction(() => !document.querySelector('.touch-controls .held'))
    console.log('✓ Original touch steering persists after reloading and its Thrust button works')
  } finally {
    await context.close()
  }
}

async function league(url) {
  const leagueURL = new URL('league/#season', url).href
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'no-preference',
  })
  const mobileContext = await browser.newContext(
    mobileOptions(browser, {
      viewport: { width: 390, height: 844 },
      reducedMotion: 'no-preference',
    }),
  )
  try {
    const page = watch(await context.newPage(), 'league')
    await page.goto(leagueURL, { waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: 'Standings', exact: true }).waitFor()
    const ranking = await page.locator('.rank[href]').evaluateAll((rows) =>
      rows.map((row) => ({
        team: row.querySelector('.name b').textContent,
        points: Number(row.querySelector('strong').textContent),
        href: row.getAttribute('href'),
      })),
    )
    assert.ok(ranking.length >= 2, 'Season must have competing teams')
    assert.equal(
      new Set(ranking.map((team) => team.href)).size,
      ranking.length,
      'Every ranking row opens a distinct team',
    )
    ranking.forEach((team, i) => {
      assert.ok(
        Number.isInteger(team.points) && team.points >= 0,
        'Season points must be nonnegative integers',
      )
      if (i) assert.ok(ranking[i - 1].points >= team.points, 'Standings must sort by descending points')
    })
    await page.locator('.match-list .versus').first().click()
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor()
    await page.waitForFunction(
      () => document.querySelector('.transport #position')?.textContent !== '00:00.000',
    )
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    const pausedAt = await page.locator('.transport #position').innerText()
    await delay(250)
    assert.equal(
      await page.locator('.transport #position').innerText(),
      pausedAt,
      'Paused replay must stop advancing',
    )
    const slider = page.getByRole('slider', { name: 'Replay position', exact: true })
    await slider.focus()
    await slider.press('End')
    assert.equal(
      await slider.inputValue(),
      await slider.getAttribute('max'),
      'Keyboard scrubbing reaches the final frame',
    )
    await page.locator('#finish-mark').waitFor({ state: 'visible' })
    await slider.press('Home')
    assert.equal(await slider.inputValue(), '0')
    await slider.press('PageUp')
    assert.ok(Number(await slider.inputValue()) > 0, 'Keyboard scrubbing selects an intermediate frame')
    await page.getByRole('button', { name: 'Chase', exact: true }).click()
    assert.ok(
      await page.locator('[data-view="follow"]').evaluate((button) => button.classList.contains('chosen')),
    )
    const craft = page.locator('.vehicle[data-slot="3"]')
    const craftName = await craft.locator('span').innerText()
    await craft.click()
    assert.equal(await craft.getAttribute('aria-pressed'), 'true', 'Selecting a ship updates replay focus')
    assert.ok((await page.locator('#focus').innerText()).toLowerCase().includes(craftName.toLowerCase()))
    for (const id of ['pace', 'lane', 'boost', 'decision'])
      assert.ok((await page.locator(`#${id}`).innerText()).trim(), `${id} telemetry must be populated`)
    await page.getByRole('combobox', { name: 'Playback speed', exact: true }).selectOption('2')
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await page.waitForFunction(
      (previous) => document.querySelector('.transport #position')?.textContent !== previous,
      await page.locator('.transport #position').innerText(),
    )
    await page.getByRole('button', { name: 'Pause', exact: true }).click()

    const initialCourse = await page.locator('.race-picker h2').innerText()
    await page.locator('.race-picker .heat-links a').nth(1).click()
    await page.waitForURL(/#race\/[^/]+\/[^/]+\/1$/)
    await replayReady(page)
    assert.match(await page.locator('.race-picker .heat-links .chosen').innerText(), /heat 2/i)
    assert.equal(
      await page.locator('.race-picker h2').innerText(),
      initialCourse,
      'The second grid order uses the same circuit',
    )
    await page.getByRole('link', { name: 'Next heat', exact: true }).click()
    await page.waitForURL(/#race\/[^/]+\/[^/]+\/2$/)
    await replayReady(page)
    assert.notEqual(
      await page.locator('.race-picker h2').innerText(),
      initialCourse,
      'Next heat advances to the next circuit',
    )
    const finalCourse = page.locator('.course-heat').last()
    const finalCourseName = (await finalCourse.locator('b').textContent()).trim()
    await finalCourse.locator('.heat-links a').last().click()
    await page.waitForFunction(
      (expected) => document.querySelector('.race-picker h2')?.textContent.trim() === expected,
      finalCourseName,
    )
    await page.locator('.policy-pair a').first().click()
    await page.getByRole('heading', { name: 'Ship orders', exact: true }).waitFor()
    assert.equal(await page.locator('.copy-page details').count(), 3)
    assert.ok((await page.locator('.copy-page details').first().getAttribute('open')) !== null)
    await page.locator('.copy-page details').nth(1).locator('summary').click()
    assert.ok((await page.locator('.copy-page details').nth(1).getAttribute('open')) !== null)
    assert.ok(
      (await page.locator('.copy-page .lead').innerText()).length > 10,
      'Team strategy must be readable',
    )
    assert.match(
      await page.getByRole('link', { name: 'Team JSON', exact: true }).getAttribute('href'),
      /\.json$/,
    )

    await page.locator('.bar nav').getByRole('link', { name: 'Race lab', exact: true }).click()
    await page.getByRole('heading', { name: 'Run a duel', exact: true }).waitFor()
    const policy = {
      name: 'Browser QA Squad',
      strategy: 'A local file entry that holds its line and eases off for curves.',
      ships: [-0.2, 0, 0.2].map((lane) => ({
        pace: 0.85,
        lane,
        boost: false,
        rules: [{ if: ['curve', '>', 0.4], set: { pace: 0.7 } }],
      })),
    }
    await page.locator('#duel select[name="team0"]').selectOption('file')
    await page.locator('#duel input[name="file0"]').setInputFiles({
      name: 'browser-qa.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(policy)),
    })
    await page.getByRole('button', { name: 'Run two heats', exact: true }).click()
    await page.waitForURL(/#practice\/0$/)
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor()
    assert.ok(
      (await page.locator('.series').innerText()).toLowerCase().includes(policy.name.toLowerCase()),
      'Local strategy enters the practice duel',
    )
    await page.locator('.practice-note').waitFor()
    await page.locator('.race-picker .heat-links a').nth(1).click()
    await page.waitForURL(/#practice\/1$/)
    await replayReady(page)
    assert.match(await page.locator('.race-picker .heat-links .chosen').innerText(), /heat 2/i)
    await page.locator('.bar nav').getByRole('link', { name: 'Race lab', exact: true }).click()
    await page.locator('#duel select[name="team0"]').selectOption('file')
    await page
      .locator('#duel input[name="file0"]')
      .setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') })
    await page.getByRole('button', { name: 'Run two heats', exact: true }).click()
    await page.locator('#duel [role="alert"]').waitFor({ state: 'visible' })
    assert.ok(
      (await page.locator('#duel [role="alert"]').innerText()).trim(),
      'Invalid local policies show an inline error',
    )
    await page.locator('.bar nav').getByRole('link', { name: 'Circuits', exact: true }).click()
    await page.getByRole('heading', { name: 'Standings', exact: true }).waitFor()
    assert.deepEqual(
      await page
        .locator('.rank[href] strong')
        .evaluateAll((nodes) => nodes.map((node) => Number(node.textContent))),
      ranking.map((team) => team.points),
      'Practice must leave season rankings unchanged',
    )
    console.log(
      '✓ League ranking, replay/pause/scrub/Chase, telemetry, heat/circuit navigation, team strategy and local-file practice',
    )

    const small = watch(await mobileContext.newPage(), 'league-mobile')
    await small.goto(leagueURL, { waitUntil: 'networkidle' })
    await small.getByRole('heading', { name: 'Standings', exact: true }).waitFor()
    for (const width of [320, 390]) {
      await small.setViewportSize({ width, height: 844 })
      await noOverflow(small, `League standings at ${width}px`)
    }
    await small.locator('.match-list .versus').first().click()
    await small.getByRole('button', { name: 'Pause', exact: true }).click()
    await noOverflow(small, 'Mobile league replay')
    await small.getByRole('button', { name: 'Chase', exact: true }).click()
    await small.locator('.policy-pair a').first().click()
    await small.getByRole('heading', { name: 'Ship orders', exact: true }).waitFor()
    await noOverflow(small, 'Mobile team strategy')
    await small.locator('.bar nav').getByRole('link', { name: 'Race lab', exact: true }).click()
    await small.getByRole('heading', { name: 'Run a duel', exact: true }).waitFor()
    await noOverflow(small, 'Mobile race lab')
    console.log('✓ League standings, replay, team strategy and Race lab fit mobile viewports')
  } catch (error) {
    await artifacts()
    throw error
  } finally {
    await Promise.allSettled([context.close(), mobileContext.close()])
  }
}

async function firstLap(url) {
  const context = await browser.newContext(mobileOptions(browser, { viewport: { width: 390, height: 844 } }))
  try {
    const page = watch(await context.newPage(), 'first-lap')
    const pad = page.locator('.steer-pad')
    const grab = async (offset = 0) => {
      await pad.waitFor()
      const box = await pad.boundingBox()
      const x = box.x + box.width / 2 + offset,
        y = box.y + box.height / 2
      const touch = await holdControl(page, { x, y })
      return { slide: (dx, dy = 0) => touch.move(x + dx, y + dy), release: touch.release }
    }
    await page.goto(new URL('#first-lap', url).href)
    await screen(page, 'race')
    await noOverflow(page, 'First lap')
    assert.equal(await page.locator('#elapsed').textContent(), '00:00.000')
    // Start near the edge of the orange handle. The initial hold still
    // needs to fly straight, with space left for a short slide either way.
    const finger = await grab(20)
    try {
      // Respond only to the hints that a pilot can see. The finger stays
      // down while sliding either side of the starting point.
      for (const [index, hint] of ['Centre', 'Left', 'Right', 'Left', 'Right'].entries()) {
        await page.locator('#clock-note').filter({ hasText: hint }).waitFor()
        if (index) await finger.slide(hint === 'Left' ? -20 : 20)
        await page.waitForFunction(
          (count) => Number(document.querySelector('#position').textContent) === count,
          index + 1,
        )
      }
      await page.getByRole('heading', { name: 'First lap complete!' }).waitFor()
      assert.equal(await page.locator('.star-result').getAttribute('aria-label'), '5 of 5 stars')
      assert.equal(await page.locator('.steer-pad.held').count(), 0)
    } finally {
      await finger.release()
    }
    await page.locator('#exit').tap()
    await page.getByRole('button', { name: 'Try your first lap' }).tap()
    await screen(page, 'race')
    assert.equal(await page.locator('#position').textContent(), '0')
    const retry = await grab()
    try {
      await page.waitForFunction(() => Number(document.querySelector('#speed').textContent) > 50)
    } finally {
      await retry.release()
    }
    await page.getByText('Hold to keep flying', { exact: true }).waitFor()
    const stopped = await page.locator('#elapsed').textContent()
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await page.locator('#elapsed').textContent(), stopped, 'Lifting pauses practice')
    const resume = await grab()
    try {
      await page.waitForFunction((time) => document.querySelector('#elapsed').textContent !== time, stopped)
    } finally {
      await resume.release()
    }
    console.log('✓ An off-centre hold and short slides collect all five stars using the on-screen cues')

    for (const [id, name] of [
      ['sydney', 'Sydney Harbour'],
      ['swish', 'Swish'],
    ]) {
      await page.goto('about:blank')
      if (id === 'swish') await page.setViewportSize({ width: 844, height: 390 })
      await page.goto(new URL('#classic/' + id, url).href)
      await page.getByRole('heading', { name, exact: true }).waitFor()
      await page.waitForFunction(() => document.querySelector('[data-classic="reset"]')?.disabled === false)
      await noOverflow(page, name)
      const follow = page.getByRole('button', { name: 'Follow ship' })
      assert.equal(await follow.getAttribute('aria-pressed'), 'true')
      // A touch can finish without the browser generating a click. Suppress
      // that fallback for one tap and also check a normal tap and the keyboard.
      const blockClick = await follow.evaluateHandle((element) => {
        const controller = new AbortController()
        element.addEventListener('click', (event) => event.stopImmediatePropagation(), {
          capture: true,
          signal: controller.signal,
        })
        return controller
      })
      await follow.tap()
      await page.getByRole('button', { name: 'Follow ship', pressed: false }).waitFor()
      await blockClick.evaluate((controller) => controller.abort())
      await blockClick.dispose()
      await follow.tap()
      await page.getByRole('button', { name: 'Follow ship', pressed: true }).waitFor()
      await follow.press('Enter')
      assert.equal(await follow.getAttribute('aria-pressed'), 'false')
      await follow.click()
      assert.equal(await follow.getAttribute('aria-pressed'), 'true')
      const control = await grab()
      try {
        await control.slide(id === 'sydney' ? -12 : 25, -27)
        await page.waitForFunction(
          () => document.querySelector('[data-classic=time]').textContent > '00:00.100',
        )
      } finally {
        await control.release()
      }
      await page.getByRole('button', { name: 'Back to Classic courses' }).tap()
      await screen(page, 'setup')
      assert.equal(await page.locator('#course option:checked').textContent(), name)
    }
    console.log('✓ Sydney Harbour and Swish open directly, follow the ship and accept touch steering')
  } catch (error) {
    await artifacts()
    throw error
  } finally {
    await context.close()
  }
}

async function classic(page) {
  await menu(page, 'Quick race').click()
  await page.getByRole('button', { name: 'Classic', exact: true }).click()
  await page.getByRole('combobox', { name: 'Circuit', exact: true }).selectOption({ label: 'Starmap' })
  await page.getByRole('button', { name: 'Start race', exact: true }).click()
  await screen(page, 'classic')
  await page.waitForFunction(() => document.querySelector('[data-classic="reset"]')?.disabled === false)
  await page.keyboard.down('KeyW')
  try {
    await page.waitForFunction(
      () => document.querySelector('[data-classic="time"]')?.textContent !== '00:00.000',
    )
  } finally {
    await page.keyboard.up('KeyW')
  }
  await page.getByRole('button', { name: 'Restart trial', exact: true }).click()
  assert.equal(await page.locator('[data-classic="time"]').innerText(), '00:00.000')
  await page.keyboard.press('Escape')
  await screen(page, 'setup')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await screen(page, 'home')
  console.log('✓ Classic Starmap loads, responds to thrust, restarts and returns to setup')
}

try {
  assert.ok(
    [
      'all',
      'game',
      'mobile',
      'learn',
      'league',
      'finish',
      'arena',
      'cup',
      'blood',
      'starter',
      'classic',
    ].includes(scope),
    'BROWSER_SCOPE must be all, game, mobile, learn, league, finish, arena, cup, blood, starter or classic',
  )
  const url = await serverURL()
  await waitForServer(url)
  browser = await launchBrowser()
  if (scope === 'all' || scope === 'game') {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    const page = watch(await context.newPage(), 'solo')
    await boot(page, url)
    await solo(page)
    await skin(page, url)
    await editor(page, url)
    await classic(page)
    await context.close()
    await rooms(url)
  }
  if (['all', 'game', 'mobile'].includes(scope)) await mobile(url)
  if (scope === 'finish') await rooms(url)
  if (['all', 'learn', 'mobile'].includes(scope)) await firstLap(url)
  if (scope === 'all' || scope === 'classic') {
    const { classicPlay } = await import('./classic-play.mjs')
    await classicPlay(browser, url)
  }
  if (scope === 'all' || scope === 'arena') await arenaPlay(browser, url)
  if (scope === 'all' || scope === 'league') await league(url)
  if (scope === 'all' || scope === 'cup') {
    const { cup } = await import('./cup.mjs')
    await cup(browser, url)
  }
  if (scope === 'all' || scope === 'blood') {
    const { bloodView } = await import('./blood-view.mjs')
    await bloodView(browser, url, watch)
  }
  if (scope === 'all' || scope === 'starter') {
    const { starterView } = await import('./starter-view.mjs')
    await starterView(browser, url, watch)
  }
  assert.deepEqual(issues, [], 'Browser console/page errors')
  console.log('All game browser smoke tests passed.')
} catch (error) {
  await artifacts()
  if (issues.length) console.error(issues.join('\n'))
  console.error(error)
  process.exitCode = 1
} finally {
  await browser?.close()
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM')
    await Promise.race([new Promise((accept) => server.once('exit', accept)), delay(3000)])
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL')
  }
}
