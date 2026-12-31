/**
 * Build: npm run build && cargo build --locked --bin spacerace-server
 * Run:   CHROME_CHANNEL=chrome node tests/arena-play.mjs
 * CI can omit CHROME_CHANNEL to use Playwright's Chromium.
 * BROWSER_ENGINE=webkit or firefox selects another installed Playwright engine.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { entries } from '../web/blood/entries.js'
import { holdControl, launchBrowser, mobileOptions } from './browser-support.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const timeout = 20_000
const circuit = 'Drift Harbour'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const screen = (page, name) => page.waitForFunction((value) => document.body.dataset.screen === value, name)

async function startServer() {
  const executable = `spacerace-server${process.platform === 'win32' ? '.exe' : ''}`
  const binary = process.env.SERVER_BINARY
    ? resolve(process.env.SERVER_BINARY)
    : ['release', 'debug'].map((profile) => resolve(repo, 'target', profile, executable)).find(existsSync)
  assert.ok(
    binary,
    'Build the server with cargo build --locked --bin spacerace-server, or set SERVER_BINARY.',
  )
  const child = spawn(binary, [], {
    cwd: repo,
    env: { ...process.env, BIND_ADDR: '127.0.0.1:0', WEB_ROOT: resolve(repo, 'web') },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const output = createInterface({ input: child.stdout })
  const signal = AbortSignal.timeout(10_000)
  try {
    const url = await Promise.race([
      once(output, 'line', { signal }).then(([line]) => line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]),
      once(child, 'exit', { signal }).then(([code]) => {
        throw Error(`Server exited with code ${code}.`)
      }),
    ])
    assert.ok(url, 'The server announced its loopback address.')
    return { url, stop: () => child.kill() }
  } catch (error) {
    child.kill()
    throw error
  } finally {
    output.close()
  }
}

async function until(read, label, ms = timeout) {
  const deadline = Date.now() + ms
  do {
    const found = read()
    if (found) return found
    await delay(50)
  } while (Date.now() < deadline)
  assert.fail(`Timed out waiting for ${label}.`)
}

async function load(context, url, label, issues) {
  const page = await context.newPage()
  page.setDefaultTimeout(timeout)
  page.on('pageerror', (error) => issues.push(`${label}: ${error.message}`))
  page.on('console', (event) => {
    if (event.type() === 'error') issues.push(`${label}: ${event.text()}`)
  })
  await page.goto(url)
  await screen(page, 'home')
  await page.evaluate(async () => {
    const engine = await import(new URL('pkg/engine.js', location.href).href)
    await engine.default()
  })
  return page
}

async function salvage(page) {
  await button(page, 'Salvage').click()
  await screen(page, 'salvage')
}

async function flightTarget(page, target, keyboard = false) {
  if (keyboard) await page.keyboard.press('m')
  else await button(page, 'Tactical map').click()
  const choice = page.getByRole('combobox', { name: 'Flight target' })
  await choice.waitFor()
  await choice.selectOption(String(target))
  await button(page, 'Go').click()
  await choice.waitFor({ state: 'hidden' })
}

async function solo(browser, url, issues) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  })
  try {
    const page = await load(context, url, 'solo', issues)
    await salvage(page)
    await button(page, 'Launch squad').click()
    await screen(page, 'race')
    await page.getByLabel(`${circuit} arena`, { exact: true }).waitFor()
    await flightTarget(page, 2, true)
    await page.getByText('Auto · Signal 3', { exact: true }).waitFor()
    await page.getByText('Auto · Return home', { exact: true }).waitFor({ timeout: 30_000 })
    await page.getByText(/^Core · [1-5] pts$/).waitFor()
    await page
      .getByRole('status')
      .filter({ hasText: /\+[1-5] banked/ })
      .waitFor({ timeout: 30_000 })
    assert.equal(await page.locator('#cargo').textContent(), 'Empty')
    assert.ok(
      Number(await page.locator('#score0').textContent()) > 0,
      'The allied score includes banked cargo.',
    )

    await button(page, 'Game menu').click()
    await page.getByRole('heading', { name: 'Paused', exact: true }).waitFor()
    const clock = page.locator('#arena-clock')
    const paused = await clock.textContent()
    await delay(1300)
    assert.equal(await clock.textContent(), paused, 'The solo clock stops while the menu is open.')
    await button(page, 'Resume').click()
    await page.waitForFunction((text) => document.querySelector('#arena-clock')?.textContent !== text, paused)
    await page.keyboard.press('Escape')
    await button(page, 'Restart round').click()
    assert.equal(await page.locator('#arena-clock').textContent(), '1:30')
    assert.equal(await page.locator('#score0').textContent(), '0')
    assert.equal(await page.locator('#score1').textContent(), '0')
    await button(page, 'Game menu').click()
    await button(page, 'Salvage setup').click()
    console.log('✓ Solo tactical flight picks up cargo, banks it, pauses, resumes and restarts.')

    await button(page, 'Arena editor').click()
    await screen(page, 'arena-editor')
    const name = page.getByRole('textbox', { name: 'Name', exact: true })
    const round = page.getByRole('spinbutton', { name: 'Round · seconds', exact: true })
    await name.fill('Playwright Salvage')
    await round.fill('70')
    await round.press('Tab')
    await page.getByText(/Ready for salvage/).waitFor()
    await button(page, 'Test arena').click()
    await screen(page, 'race')
    await page.getByLabel('Playwright Salvage arena', { exact: true }).waitFor()
    assert.equal(await page.locator('#arena-clock').textContent(), '1:10')
    await button(page, 'Game menu').click()
    await button(page, 'Back to editor').click()
    await screen(page, 'arena-editor')
    assert.equal(await name.inputValue(), 'Playwright Salvage')
    assert.equal(await round.inputValue(), '70')
    assert.match(await page.locator('[data-ae-dirty]').textContent(), /UNSAVED/)
    console.log('✓ Testing a draft returns to the editor with its unsaved name and round duration.')
  } finally {
    await context.close()
  }
}

export async function bloodSolo(browser, url, issues) {
  const context = await browser.newContext({ reducedMotion: 'reduce' })
  const { promise: release, resolve: unblock } = Promise.withResolvers()
  try {
    const page = await load(context, url, 'Blood solo', issues)
    await salvage(page)
    const select = page.getByRole('combobox', { name: 'Rival captain' })
    const options = await select
      .locator('optgroup[label="Blood Cup"] option')
      .evaluateAll((options) => options.map(({ value }) => value))
    assert.deepEqual(
      options,
      entries.map(({ id }) => `blood/${id}`),
    )
    assert.equal(await select.inputValue(), 'auto')

    const launch = button(page, 'Launch squad')
    await page.route('**/blood/astra.wasm', (route) => route.fulfill({ body: 'invalid Wasm' }))
    await select.selectOption('blood/astra')
    await launch.click()
    await page.getByRole('status').filter({ hasText: 'Could not load the Blood Cup captain' }).waitFor()
    assert.ok(await launch.isEnabled(), 'A failed load can be retried')
    await page.unroute('**/blood/astra.wasm')

    await page.route('**/blood/terra.wasm', async (route) => {
      await release
      await route.continue()
    })
    const request = page.waitForRequest('**/blood/terra.wasm')
    await select.selectOption('blood/terra')
    await launch.click()
    await request
    await page.getByRole('status').filter({ hasText: 'Loading Blood Cup captain' }).waitFor()
    assert.ok(await launch.isDisabled(), 'A pending launch cannot be submitted twice')
    await button(page, 'Back').click()
    const loaded = page.waitForResponse('**/blood/terra.wasm')
    unblock()
    assert.equal(await (await loaded).finished(), null)
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await page.locator('body').getAttribute('data-screen'), 'home')

    await salvage(page)
    await select.selectOption('blood/astra')
    const official = page.waitForResponse('**/blood/astra.wasm')
    await launch.click()
    assert.ok((await official).ok(), 'The game fetched the official Wasm entry')
    await screen(page, 'race')
    await page.waitForFunction(() => document.querySelector('#arena-clock')?.textContent === '1:29')
    await button(page, 'Game menu').click()
    await button(page, 'Restart round').click()
    await page.waitForFunction(() => document.querySelector('#arena-clock')?.textContent === '1:29')
    await button(page, 'Game menu').click()
    await button(page, 'Salvage setup').click()
    assert.equal(await select.inputValue(), 'blood/astra')
    await page.goto(new URL('#salvage/sol', url).href)
    await page.reload()
    await screen(page, 'salvage')
    assert.equal(await select.inputValue(), 'blood/sol')
    console.log('✓ Blood Cup opponents load on launch, recover from errors, and survive a restart.')
  } finally {
    unblock()
    await context.close()
  }
}

function observeSocket(page) {
  const sent = [],
    received = []
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => sent.push(JSON.parse(String(payload))))
    socket.on('framereceived', ({ payload }) => received.push(JSON.parse(String(payload))))
  })
  return {
    sent,
    received,
    wait: (type, predicate = () => true) =>
      until(
        () => received.findLast((packet) => packet.type === type && predicate(packet)),
        `${type} over WebSocket`,
      ),
  }
}

async function multiplayer(browser, url, issues) {
  const hostContext = await browser.newContext({ reducedMotion: 'reduce' })
  const guestContext = await browser.newContext({ reducedMotion: 'reduce' })
  try {
    const [host, guest] = await Promise.all([
      load(hostContext, url, 'host', issues),
      load(guestContext, url, 'guest', issues),
    ])
    const hostSocket = observeSocket(host),
      guestSocket = observeSocket(guest)
    await salvage(host)
    await button(host, 'Host room').click()
    await button(host, 'Create room').click()
    const created = await hostSocket.wait('lobby')
    assert.equal(created.arena.name, circuit)
    assert.match(created.code, /^[A-Z0-9]{6}$/)

    await button(guest, 'Multiplayer').click()
    await guest.getByRole('textbox', { name: 'Pilot name' }).fill('Salvage Guest')
    await guest.getByRole('textbox', { name: 'Room code' }).fill(created.code)
    await button(guest, 'Join').click()
    const [hostLobby, guestLobby] = await Promise.all([
      hostSocket.wait('lobby', (p) => p.players.length === 2),
      guestSocket.wait('lobby', (p) => p.players.length === 2),
    ])
    assert.deepEqual(hostLobby.players, guestLobby.players)
    assert.equal(guestLobby.players[1].id, guestLobby.you)
    assert.equal(guestLobby.players[1].name, 'Salvage Guest')

    await button(host, 'Start round').click()
    await Promise.all([screen(host, 'race'), screen(guest, 'race')])
    const before = await guestSocket.wait('arenaState', ({ state }) => state.tick >= 25)
    assert.equal(before.state.ships.length, 6)
    assert.equal(before.state.ships[1].target, -2)
    await guest.bringToFront()
    await guest.keyboard.down('w')
    let manual
    try {
      manual = await hostSocket.wait('arenaState', ({ state }) => {
        const ship = state.ships[1]
        const start = before.state.ships[1]
        return (
          state.tick > before.state.tick &&
          ship.target === -2 &&
          Math.hypot(ship.x - start.x, ship.y - start.y) > 40
        )
      })
    } finally {
      await guest.keyboard.up('w')
    }
    assert.ok(guestSocket.sent.some((packet) => packet.type === 'input' && packet.throttle === 1))

    await flightTarget(guest, -1)
    const homing = await hostSocket.wait(
      'arenaState',
      ({ state }) => state.tick > manual.state.tick && state.ships[1].target === -1,
    )
    assert.ok(guestSocket.sent.some((packet) => packet.type === 'input' && packet.target === -1))
    await host.bringToFront()
    await flightTarget(host, 2)
    const commanded = await guestSocket.wait('arenaState', ({ state }) => state.ships[0].target === 2)
    assert.ok(hostSocket.sent.some((packet) => packet.type === 'input' && packet.target === 2))

    await guestContext.close()
    const disconnected = await hostSocket.wait('lobby', (packet) => packet.players[1]?.connected === false)
    assert.equal(disconnected.players[1].id, guestLobby.you)
    const takeover = await hostSocket.wait('arenaState', ({ state }) => {
      const ship = state.ships[1]
      return (
        state.tick > Math.max(homing.state.tick, commanded.state.tick) &&
        ship.target >= 0 &&
        Math.hypot(ship.vx, ship.vy) > 80
      )
    })
    assert.equal(takeover.state.ships.length, 6)
    assert.equal(takeover.done, false)
    assert.deepEqual(
      [...hostSocket.received, ...guestSocket.received].filter((packet) => packet.type === 'error'),
      [],
    )
    await button(host, 'Game menu').click()
    await button(host, 'Leave room').click()
    await screen(host, 'online')
    console.log(
      '✓ Two WebSocket pilots fly manually and tactically. A disconnected slot stays in play under its bot.',
    )
  } finally {
    await Promise.all([hostContext.close(), guestContext.close()])
  }
}

async function touch(browser, url, issues) {
  const context = await browser.newContext(
    mobileOptions(browser, {
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    }),
  )
  try {
    const page = await load(context, url, 'touch', issues)
    await salvage(page)
    await button(page, 'Launch squad').tap()
    await screen(page, 'race')
    const pad = page.locator('.steer-pad[data-steer]')
    await pad.waitFor()
    await page.waitForFunction(() => document.querySelector('#arena-clock')?.textContent !== '1:30')
    const box = await pad.boundingBox()
    assert.ok(box)
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const target = page.getByRole('combobox', { name: 'Flight target' })
    const input = await holdControl(page, { x, y })
    try {
      await input.move(x + 25, y - 25)
      await page.waitForFunction(() => Number(document.querySelector('#speed')?.textContent) > 75)
      assert.ok(
        await pad.evaluate((element) => {
          const style = getComputedStyle(element)
          return (
            element.classList.contains('held') &&
            parseFloat(style.getPropertyValue('--dx')) > 0 &&
            parseFloat(style.getPropertyValue('--dy')) < 0
          )
        }),
        `${input.type} must move both steering axes`,
      )
      await page.keyboard.press('m')
      await target.waitFor()
      await page.keyboard.press('m')
      await pad.waitFor()
      assert.ok(
        await pad.evaluate((element) => {
          const style = getComputedStyle(element)
          return (
            !element.classList.contains('held') &&
            !parseFloat(style.getPropertyValue('--dx')) &&
            !parseFloat(style.getPropertyValue('--dy'))
          )
        }),
        'Opening the tactical map clears the active drag before the pilot lifts their finger',
      )
    } finally {
      await input.release()
    }
    await button(page, 'Tactical map').tap()
    await target.waitFor()
    await button(page, 'Close map').tap()
    await pad.waitFor()
    console.log('✓ Mobile drag flies the ship and the tactical map clears steering.')
  } finally {
    await context.close()
  }
}

export async function arenaPlay(browser, url) {
  const issues = []
  await solo(browser, url, issues)
  await bloodSolo(browser, url, issues)
  await multiplayer(browser, url, issues)
  await touch(browser, url, issues)
  assert.deepEqual(issues, [], 'Browser errors during Salvage gameplay')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = await startServer()
  let browser
  try {
    browser = await launchBrowser()
    await arenaPlay(browser, server.url)
  } finally {
    await browser?.close()
    server.stop()
  }
}
