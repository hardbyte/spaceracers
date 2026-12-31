/**
 * Reusable real-browser Salvage Cup regression. The caller owns the browser/server.
 *   import { cup } from './tests/cup.mjs'
 *   await cup(browser, 'http://127.0.0.1:5173/')
 * Requires built WASM, the local Salvage CLI and Playwright. Uses isolated profiles
 * and a temporary CLI recording; no repository data or season results are changed.
 */
import assert from 'node:assert/strict'
import { mobileOptions } from './browser-support.mjs'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { time } from '../web/ui.js'

const execute = promisify(execFile)
const repo = fileURLToPath(new URL('..', import.meta.url))
const numbers = (text) => (text.match(/\d+/g) || []).map(Number)
const button = (page, name) => page.getByRole('button', { name, exact: true })
const nav = (page, name) => page.locator('.bar nav').getByRole('link', { name, exact: true })

async function ready(page) {
  await page.waitForFunction(
    () =>
      document.querySelector('.race-picker .heat-links a.chosen')?.hash === location.hash &&
      Boolean(document.querySelector('#replay canvas')),
  )
}

async function pause(page) {
  const control = button(page, 'Pause')
  if (await control.count()) await control.click()
}

async function noOverflow(page, label) {
  const sizes = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    content: document.querySelector('main').scrollWidth,
    available: document.querySelector('main').clientWidth,
  }))
  assert.ok(
    sizes.document <= sizes.viewport + 1 && sizes.content <= sizes.available + 1,
    `${label}: ${JSON.stringify(sizes)}`,
  )
}

async function watch(context, label, errors) {
  const page = await context.newPage()
  page.setDefaultTimeout(25_000)
  page.on('pageerror', (error) => errors.push(`${label}: ${error.message}`))
  page.on('console', (event) => {
    if (event.type() === 'error') errors.push(`${label}: ${event.text()}`)
  })
  return page
}

function roundScores(round) {
  return [round.scores[round.swap], round.scores[1 - round.swap]]
}

async function finalScores(page, round) {
  const slider = page.getByRole('slider', { name: 'Replay position', exact: true })
  await slider.focus()
  await slider.press('End')
  await page.locator('#finish-mark').waitFor({ state: 'visible' })
  assert.deepEqual(
    await page
      .locator('.cup-live [data-bank]')
      .evaluateAll((elements) => elements.map((el) => Number(el.textContent))),
    roundScores(round),
    'Final replay scores follow the displayed captains after a base swap',
  )
  const trace = page.getByRole('slider', { name: 'Seek on score chart', exact: true })
  assert.equal(
    await trace.inputValue(),
    await slider.inputValue(),
    'Transport and score chart share a playhead',
  )
  assert.equal(await page.locator('.trace .needle').evaluate((node) => node.style.left), '100%')
  const paths = await page
    .locator('.trace-plot > svg > path')
    .evaluateAll((elements) =>
      elements.map((el) => ({ path: el.getAttribute('d'), color: el.getAttribute('stroke') })),
    )
  assert.equal(paths.length, 2, 'Each physical side has a score trace')
  const top = Math.max(10, Math.ceil(Math.max(...round.scores) / 10) * 10)
  paths.forEach(({ path }, side) => {
    const vertical = [...path.matchAll(/V(-?[\d.]+)/g)].at(-1)
    const finalY = vertical ? Number(vertical[1]) : 120
    assert.ok(
      Math.abs(finalY - 120 * (1 - round.scores[side] / top)) < 0.02,
      'Score trace ends at its recorded banked score',
    )
  })
  return paths
}

async function standings(page, data) {
  await page.getByRole('heading', { name: 'Standings', exact: true }).waitFor()
  const rows = await page.locator('.cup-table a.rank').evaluateAll((elements) =>
    elements.map((row) => ({
      id: row.hash.split('/')[1],
      points: Number(row.querySelector('strong').textContent),
      record: row.querySelector('.record').textContent,
      color: row.style.getPropertyValue('--team'),
    })),
  )
  assert.ok(rows.length >= 2)
  for (const [index, row] of rows.entries()) {
    let points = 0,
      wins = 0,
      draws = 0,
      losses = 0
    for (const match of data.matches.filter((match) => match.teams.includes(row.id))) {
      const captain = match.teams.indexOf(row.id)
      points += match.score[captain]
      for (const round of match.rounds) {
        const delta = roundScores(round)[captain] - roundScores(round)[1 - captain]
        if (delta > 0) wins++
        else if (delta < 0) losses++
        else draws++
      }
    }
    assert.equal(row.points, points, `Standings total for ${row.id}`)
    assert.deepEqual(numbers(row.record), [wins, draws, losses], `Round record for ${row.id}`)
    if (index) assert.ok(rows[index - 1].points >= row.points, 'Cup standings sort by banked points')
  }
  return rows
}

async function circuitTrace(page) {
  await nav(page, 'Circuits').click()
  await page.getByRole('heading', { name: 'Head to head', exact: true }).waitFor()
  await page.locator('.match-list .versus').first().click()
  await ready(page)
  await pause(page)
  const chart = page.getByRole('slider', { name: 'Seek on race trace', exact: true })
  assert.equal(await page.locator('.trace svg polyline').count(), 6)
  await button(page, 'Speed').click()
  assert.equal(await button(page, 'Speed').getAttribute('aria-pressed'), 'true')
  assert.match(await page.locator('.trace-head output').textContent(), /m\/s$/)
  const box = await chart.boundingBox()
  assert.ok(box)
  await chart.click({ position: { x: box.width * 0.55, y: box.height * 0.5 } })
  const tick = Number(await chart.inputValue()),
    limit = Number(await chart.getAttribute('max'))
  assert.ok(tick > 0 && tick < limit, 'Clicking the metric chart seeks to an intermediate frame')
  assert.equal(
    await page.getByRole('slider', { name: 'Replay position', exact: true }).inputValue(),
    String(tick),
  )
  await button(page, 'Energy').click()
  assert.match(await page.locator('.trace-head output').textContent(), /%$/)
  await button(page, 'Position').click()
  assert.match(await page.locator('.trace-head output').textContent(), /P[1-6]$/)
  assert.equal(await page.locator('.trace svg polyline.selected').count(), 1)
  console.log('✓ Circuit metric chart switches position/speed/energy and pointer seeking updates the replay.')
}

async function commandExhibition(page, leagueURL, { narrow = false } = {}) {
  const response = await page.request.get(new URL('../arena/command.json', leagueURL).href)
  assert.ok(response.ok(), 'The official model-directed recording is available')
  const official = await response.json()
  assert.equal(official.mode, 'salvage')
  assert.equal(official.version, 1)
  assert.deepEqual(official.teams, ['codex:gpt-6.2-sol', 'codex:gpt-6.1-terra'])
  assert.deepEqual(
    official.rounds.map((round) => round.swap),
    [0, 1],
  )
  const total = [0, 1].map((team) =>
    official.rounds.reduce((sum, round) => sum + round.scores[team ^ round.swap], 0),
  )
  assert.deepEqual(total, [98, 96], 'The official exhibition is Sol 98–96 Terra')

  for (const round of official.rounds) {
    await page.goto(new URL(`#command/${round.swap}`, leagueURL).href, { waitUntil: 'networkidle' })
    await ready(page)
    assert.deepEqual(numbers(await page.locator('.series-score strong').textContent()), total)
    assert.deepEqual(await page.locator('.series .side h1').allTextContents(), ['Sol 6.2', 'Terra 6.1'])
    assert.match(await page.locator('.series-score .eyebrow').textContent(), /exhibition/i)
    await page.getByRole('heading', { name: 'How they played', exact: true }).waitFor()
    const recordingLink = page.getByRole('link', { name: 'Recording', exact: true })
    assert.equal(new URL(await recordingLink.getAttribute('href'), page.url()).href, response.url())
    const breakdown = page.locator('.salvage-breakdown')
    await breakdown.waitFor()
    assert.deepEqual(await breakdown.locator('.sb-team').allTextContents(), ['Sol 6.2', 'Terra 6.1'])
    assert.deepEqual(
      await breakdown.locator('tbody tr').first().locator('td>span').allTextContents(),
      roundScores(round).map((score) => `${score} points banked`),
    )

    for (const seconds of [0, 30, 60]) {
      const briefing = round.briefings.find((item) => item.tick === seconds * 60)
      assert.ok(briefing, `The official recording contains the ${seconds}s briefing`)
      const jump = button(page, `Briefing at ${seconds} seconds`)
      await jump.click()
      assert.equal(await jump.getAttribute('aria-pressed'), 'true')
      assert.equal(
        await page.getByRole('slider', { name: 'Replay position', exact: true }).inputValue(),
        String(briefing.tick),
      )
      assert.equal(
        await page.getByRole('slider', { name: 'Seek on score chart', exact: true }).inputValue(),
        String(briefing.tick),
      )
      const cards = page.locator('.radio .dispatches article')
      assert.equal(await cards.count(), 2)
      for (const team of [0, 1]) {
        const plan = briefing.plans[team ^ round.swap],
          card = cards.nth(team)
        assert.equal(
          (await card.locator('blockquote').textContent()).trim(),
          plan.radio,
          'Quoted instructions stay with their model after the station swap',
        )
        for (const [ship, order] of plan.ships.entries()) {
          const route = card.locator('button').nth(ship)
          assert.equal(await route.getAttribute('data-ship'), String(ship * 2 + (team ^ round.swap)))
          assert.equal(
            (await route.locator('b').textContent()).trim(),
            order.route.map((signal) => `S${signal}`).join(' → '),
            'Displayed routes match the recorded fleet plan',
          )
          assert.equal(
            (await route.locator('small').textContent()).trim(),
            order.boost ? 'Boost on' : 'Boost off',
          )
        }
        if (seconds === 30) {
          const ship = team + 1,
            slot = ship * 2 + (team ^ round.swap)
          await card.locator('button').nth(ship).click()
          assert.equal(await button(page, 'Follow').getAttribute('aria-pressed'), 'true')
          const focused = page.locator(`.vehicle[data-slot="${slot}"]`)
          assert.equal(
            await focused.getAttribute('aria-pressed'),
            'true',
            'Clicking a planned route selects the correct ship',
          )
          const name = (await focused.locator('span').textContent()).trim()
          assert.ok(
            (await page.locator('#focus').textContent()).startsWith(name),
            'Follow telemetry belongs to the clicked route ship',
          )
        }
      }
      if (narrow) await noOverflow(page, `Model-directed round ${round.swap + 1} at ${seconds}s`)
    }
    await finalScores(page, round)
    if (narrow) await noOverflow(page, `Model-directed round ${round.swap + 1} final breakdown`)
  }
  console.log(
    `✓ ${narrow ? 'Mobile' : 'Desktop'} model-directed exhibition: official 98–96 total, both swaps, 30/60s radio seeks, quotes, routes, ship focus and round breakdown.`,
  )
}

async function motionComparison(page, small, leagueURL, data) {
  const response = await page.request.get(new URL('../arena/frozen.json', leagueURL).href)
  assert.ok(response.ok(), 'The frozen Cup recordings are available')
  const frozen = await response.json()
  await page.goto(new URL('#motion', leagueURL).href)
  const viewer = page.getByRole('region', { name: 'Synchronized replays', exact: true })
  await viewer.getByLabel('Moving obstacle replay', { exact: true }).waitFor()
  await viewer.getByLabel('Frozen obstacle replay', { exact: true }).waitFor()
  const matchup = await viewer.getByRole('combobox', { name: 'Matchup', exact: true }).inputValue()
  const arenaPicker = viewer.getByRole('combobox', { name: 'Arena', exact: true })
  const arena = (Number(await arenaPicker.inputValue()) + 1) % data.arenas.length
  const movingMatch = data.matches.find(({ teams }) => teams.join('/') === matchup)
  const frozenMatch = frozen.matches.find(({ teams }) => teams.join('/') === matchup)
  assert.ok(movingMatch && frozenMatch, 'The selected matchup exists in both tournaments')
  await arenaPicker.selectOption(String(arena))

  const slider = viewer.getByRole('slider', { name: 'Both replays', exact: true })
  const panes = viewer.locator('.parallel-runs > section')
  for (const swap of [0, 1]) {
    const index = movingMatch.rounds.findIndex((round) => round.arena === arena && round.swap === swap)
    const rounds = [movingMatch.rounds[index], frozenMatch.rounds[index]]
    const hash = `#motion/${matchup}/${index}`
    const link = viewer.locator(`.heat-links a[href="${hash}"]`)
    await link.click()
    await page.waitForFunction(
      (hash) =>
        location.hash === hash &&
        document.querySelector('.motion-player .heat-links a.chosen')?.hash === hash,
      hash,
    )
    await pause(page)
    await slider.press('End')
    assert.equal(Number(await slider.inputValue()), data.arenas[arena].seconds * 60)
    assert.deepEqual(
      await panes.evaluateAll((sections) =>
        sections.map((pane) =>
          Array.from(pane.querySelectorAll('[data-points]'), (n) => Number(n.textContent)),
        ),
      ),
      rounds.map(roundScores),
      'Both pane scores follow the captains after a station swap',
    )
  }

  const round = movingMatch.rounds.findIndex((round) => round.arena === arena && round.swap === 1)
  const [moving, fixed] = [movingMatch.rounds[round], frozenMatch.rounds[round]]
  const slot = 4
  const pick = (orders) => orders[slot % 2][slot >> 1]
  const firstDifference = moving.decisions.findIndex((orders, i) => {
    const a = pick(orders),
      b = pick(fixed.decisions[i])
    return a.target !== b.target || a.boost !== b.boost
  })
  assert.ok(firstDifference > 0, 'The selected pilot has a recorded mid-round divergence')
  const focus = viewer.getByRole('combobox', { name: 'Focus ship', exact: true })
  await focus.selectOption(String(slot))
  const name = await focus.locator('option:checked').textContent()
  assert.deepEqual(await viewer.locator('.parallel-runs footer b').allTextContents(), [name, name])
  await button(viewer, 'Follow').click()
  await viewer.getByRole('button', { name: /^First different order/ }).click()
  const tick = firstDifference * 60
  assert.equal(await slider.inputValue(), String(tick))
  assert.equal(await viewer.locator('#position').textContent(), time(tick))
  assert.deepEqual(
    await viewer.locator('.parallel-runs footer span').allTextContents(),
    [moving, fixed].map((record) => {
      const { target, boost } = pick(record.decisions[firstDifference])
      return (target < 0 ? 'Home' : `Signal ${target + 1}`) + (boost ? ' · Boost' : '')
    }),
  )

  // Exercise the share fallback without writing to the system clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('Clipboard unavailable in this test')) },
    })
  })
  await button(viewer, 'Copy moment').click()
  const link = viewer.getByRole('textbox', { name: 'Replay moment link', exact: true })
  await link.waitFor({ state: 'visible' })
  const moment = new URL(await link.inputValue())
  assert.equal(
    moment.origin + moment.pathname,
    leagueURL,
    'The copied link stays on the configured league page',
  )
  const [hash, params] = moment.hash.split('?')
  assert.equal(hash, `#motion/${matchup}/${round}`)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(params)), {
    tick: String(tick),
    ship: String(slot),
    view: 'follow',
  })

  await small.setViewportSize({ width: 320, height: 568 })
  await small.goto('about:blank')
  await small.goto(moment.href)
  const mobile = small.getByRole('region', { name: 'Synchronized replays', exact: true })
  await button(mobile, 'Play').waitFor()
  assert.equal(
    await mobile.getByRole('slider', { name: 'Both replays', exact: true }).inputValue(),
    String(tick),
  )
  assert.equal(
    await mobile.getByRole('combobox', { name: 'Focus ship', exact: true }).inputValue(),
    String(slot),
  )
  assert.equal(await button(mobile, 'Follow').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await mobile.locator('.parallel-runs footer b').allTextContents(), [name, name])
  for (const mode of ['Moving', 'Frozen']) {
    assert.ok(await mobile.getByLabel(`${mode} obstacle replay`, { exact: true }).isVisible())
  }
  await noOverflow(small, 'Paired replays at 320px')
  console.log(
    '✓ Moving and frozen replays agree with both station swaps and restore a focused moment on mobile.',
  )
}

async function fleetChoices(page, small, leagueURL) {
  await small.goto(new URL('#choices', leagueURL).href)
  await small.getByRole('heading', { name: 'Fleet choices', exact: true }).waitFor()
  await noOverflow(small, 'Fleet choices setup at 320px')
  await button(small, 'Run offline demo').click()
  await ready(small)
  const panel = small.locator('.choice-panel')
  await panel.waitFor()
  await pause(small)
  await panel.locator('input').press('Home')
  assert.match(await panel.locator('[data-choice-source]').innerText(), /Offline reference pilot/)
  assert.equal(await panel.locator('.choice-odds').count(), 0)
  await panel.locator('summary').click()
  assert.equal(await panel.locator('.choice-current li').count(), 3)
  assert.ok((await panel.locator('.choice-list > li').count()) > 0)
  await button(panel, 'Next decision').click()
  assert.equal(await small.locator('.transport input').inputValue(), '60')
  assert.equal(await panel.locator('[data-choice-time]').innerText(), '00:01')
  await noOverflow(small, 'Inspecting alternative fleet plans at 320px')

  // Build an ephemeral example with an injected, deterministic choice callback.
  // The browser only opens the recording. No provider request or key is involved.
  const { initEngine } = await import('../scripts/duel.mjs')
  await initEngine()
  const { selectorMatch } = await import('../web/arena/selector-match.js')
  const { captains } = await import('../web/arena/captains.js')
  const { arenas } = await import('../web/arena/maps.js')
  const sample = await selectorMatch(arenas[0], captains[0], async (_state, options) => ({
    source: 'api',
    choice: options[0].value,
    confidence: 0.81,
    inputTokens: 1248,
    latencyMs: 67,
    probabilities: options.map(({ value }, i) => ({
      value,
      probability: i === 0 ? 0.75 : 0.25 / (options.length - 1),
    })),
  }))
  sample.teams[0] = 'QA fixture'
  await page.goto(new URL('#arena-lab', leagueURL).href)
  await page.locator('#load-field input').setInputFiles({
    name: 'choices-fixture.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(sample)),
  })
  await button(page, 'Load recording').click()
  await ready(page)
  for (const round of sample.rounds) {
    if (round.swap) {
      await page.locator('.race-picker .heat-links a').nth(1).click()
      await ready(page)
    }
    await pause(page)
    const decision = page.locator('.choice-panel')
    await decision.locator('input').press('Home')
    assert.match(await decision.locator('[data-choice-source]').innerText(), /GPT-6 Luna.*81%.*67 ms/)
    assert.match(await decision.locator('.choice-current .choice-odds').innerText(), /75%/)
    assert.deepEqual(
      await decision
        .locator('.choice-current li')
        .evaluateAll((rows) => rows.map((row) => Number(row.dataset.choiceSlot))),
      [0, 2, 4].map((n) => n + round.swap),
    )
    await decision.locator('input').press('End')
    assert.match(await decision.locator('[data-choice-source]').innerText(), /One distinct plan/)
    assert.equal(await decision.locator('.choice-odds').count(), 0)
    await finalScores(page, round)
  }
  console.log(
    '✓ Offline fleet practice, keyboard decisions, alternatives and a locally generated selection fixture on both stations.',
  )
}

export async function cup(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'no-preference',
  })
  const mobileContext = await browser.newContext(
    mobileOptions(browser, {
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    }),
  )
  const directory = await mkdtemp(join(tmpdir(), 'spaceracers-cup-browser-'))
  const errors = []
  try {
    const page = await watch(context, 'cup', errors)
    const leagueURL = new URL('league/', url).href
    const cupURL = new URL('#cup', leagueURL).href
    await page.goto(cupURL, { waitUntil: 'networkidle' })
    const response = await page.request.get(new URL('arena/results.json', url).href)
    assert.ok(response.ok(), 'The recorded cup results are available')
    const data = await response.json()
    const rows = await standings(page, data)
    const maps = await page.evaluate(async () => {
      const { arenas } = await import(new URL('../arena/maps.js', location.href).href)
      return arenas.map(({ name, seconds }) => ({ name, seconds }))
    })
    const matchLink = page.locator('.match-list .versus').first()
    const href = await matchLink.getAttribute('href')
    const [, a, b] = href.split('/')
    const match = data.matches.find((match) => match.teams[0] === a && match.teams[1] === b)
    assert.ok(match)
    await matchLink.click()
    await ready(page)
    assert.deepEqual(numbers(await page.locator('.series-score strong').textContent()), match.score)
    for (const round of match.rounds.slice(0, 2)) {
      if (round.swap) {
        await page.locator('.race-picker .heat-links a').nth(1).click()
        await ready(page)
      }
      await pause(page)
      const paths = await finalScores(page, round)
      assert.deepEqual(
        paths.map((path) => path.color.toLowerCase()),
        [
          rows.find((row) => row.id === match.teams[round.swap]).color,
          rows.find((row) => row.id === match.teams[1 - round.swap]).color,
        ].map((color) => color.toLowerCase()),
        'Chart colors follow physical sides in both starting orders',
      )
      assert.equal((await page.locator('.race-picker h2').textContent()).trim(), maps[round.arena].name)
    }
    for (let arena = 0; arena < maps.length; arena++) {
      const pair = match.rounds.filter((round) => round.arena === arena)
      const expected = [0, 1].map((team) => pair.reduce((sum, round) => sum + roundScores(round)[team], 0))
      const row = page.locator('.course-heat').nth(arena)
      assert.deepEqual(
        await row
          .locator('.score-bars>span')
          .evaluateAll((elements) => elements.map((el) => Number(el.textContent))),
        expected,
      )
      for (const round of pair)
        assert.deepEqual(
          numbers(await row.locator('.heat-links a').nth(round.swap).textContent()),
          roundScores(round),
        )
    }
    const chart = page.getByRole('slider', { name: 'Seek on score chart', exact: true })
    await chart.focus()
    await chart.press('Home')
    await chart.press('PageUp')
    assert.ok(Number(await chart.inputValue()) > 0)
    await page.locator('.scoring-log summary').click()
    const delivery = page.locator('.scoring-log [data-event]').first()
    await delivery.waitFor()
    const scorer = (await delivery.locator('b').textContent()).trim()
    await delivery.click()
    assert.equal(await button(page, 'Follow').getAttribute('aria-pressed'), 'true')
    assert.ok(
      (await page.locator('#focus').textContent()).includes(scorer),
      'Delivery highlight follows the scoring ship',
    )
    assert.equal(await page.getByRole('combobox', { name: 'Playback speed', exact: true }).inputValue(), '1')
    await button(page, 'Pause').click()
    const paused = await page.locator('.transport #position').textContent()
    await delay(160)
    assert.equal(await page.locator('.transport #position').textContent(), paused)
    await page.getByRole('link', { name: 'Next round', exact: true }).click()
    await ready(page)
    assert.equal(
      (await page.locator('.race-picker h2').textContent()).trim(),
      maps[match.rounds[2].arena].name,
    )
    await page.locator('.course-heat').last().locator('.heat-links a').first().click()
    await ready(page)
    assert.equal((await page.locator('.race-picker h2').textContent()).trim(), maps.at(-1).name)
    await page.locator('.policy-pair a').first().click()
    await page.getByRole('link', { name: 'Controller source', exact: true }).waitFor()
    const sourceURL = await page
      .getByRole('link', { name: 'Controller source', exact: true })
      .getAttribute('href')
    const source = await page.request.get(new URL(sourceURL, page.url()).href)
    assert.ok(source.ok(), 'The captain controller source link resolves')
    assert.match(await source.text(), /export\s+(?:function|const)\s+command/)
    assert.ok((await page.locator('.copy-page .lead').textContent()).trim())
    assert.equal(await page.locator('.cup-results>div').count(), maps.length)
    await page.getByRole('link', { name: 'Circuit strategy', exact: true }).click()
    await page.getByRole('heading', { name: 'Ship orders', exact: true }).waitFor()
    console.log(
      '✓ Cup standings, both swapped replay scores, score traces, deliveries, round/arena navigation and controller links.',
    )

    await nav(page, 'Salvage').click()
    await page.locator('a[href="#arena-lab"]').filter({ hasText: 'Try a matchup' }).click()
    await page.getByRole('heading', { name: 'Play a series', exact: true }).waitFor()
    await page.locator('#field-duel select[name="side1"]').selectOption(match.teams[0])
    await button(page, 'Run two rounds').click()
    await page.locator('#field-duel [role="alert"]').waitFor()
    await page.locator('#field-duel select[name="side0"]').selectOption(match.teams[0])
    await page.locator('#field-duel select[name="side1"]').selectOption(match.teams[1])
    await button(page, 'Run two rounds').click()
    await ready(page)
    assert.match(page.url(), /#scrimmage\/0$/)
    await page.locator('.practice-note').waitFor()
    await page.locator('.race-picker .heat-links a').nth(1).click()
    await ready(page)
    assert.match(page.url(), /#scrimmage\/1$/)

    const path = join(directory, 'salvage.json')
    const { stdout } = await execute(
      process.execPath,
      [
        'scripts/salvage.mjs',
        '--map',
        '1',
        '--timeout',
        '1500',
        '--output',
        path,
        '["./examples/salvage-coach.mjs"]',
        'astra',
      ],
      { cwd: repo, timeout: 30_000, maxBuffer: 1024 * 1024 },
    )
    const summary = JSON.parse(stdout)
    const recording = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(recording.mode, 'salvage')
    await nav(page, 'Race lab').click()
    await page.locator('#load-field input[type=file]').setInputFiles(path)
    await button(page, 'Load recording').click()
    await ready(page)
    assert.match(page.url(), /#scrimmage\/0$/)
    assert.deepEqual(numbers(await page.locator('.series-score strong').textContent()), summary.scores)
    for (const round of recording.rounds) {
      if (round.swap) {
        await page.locator('.race-picker .heat-links a').nth(1).click()
        await ready(page)
      }
      await finalScores(page, round)
    }
    for (const payload of [
      '{',
      JSON.stringify({
        ...recording,
        rounds: recording.rounds.map((round, index) =>
          index ? round : { ...round, scores: [round.scores[0] + 1, round.scores[1]] },
        ),
      }),
    ]) {
      await nav(page, 'Race lab').click()
      await page
        .locator('#load-field input[type=file]')
        .setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from(payload) })
      await button(page, 'Load recording').click()
      await page.locator('#load-field [role="alert"]').waitFor()
      assert.ok(
        (await page.locator('#load-field [role="alert"]').textContent()).trim(),
        'Invalid or tampered recordings show an inline error',
      )
      assert.ok(await button(page, 'Load recording').isEnabled(), 'A failed import can be retried')
    }
    await nav(page, 'Salvage').click()
    assert.deepEqual(await standings(page, data), rows, 'Local series never change the cup standings')
    console.log(
      '✓ Local Cup practice, actual local-pilot CLI recording imports, swapped scores, and invalid/tampered transcript errors.',
    )
    await commandExhibition(page, leagueURL)
    await circuitTrace(page)

    const small = await watch(mobileContext, 'cup-mobile', errors)
    await small.goto(cupURL, { waitUntil: 'networkidle' })
    await small.getByRole('heading', { name: 'Standings', exact: true }).waitFor()
    for (const width of [320, 390]) {
      await small.setViewportSize({ width, height: 844 })
      await noOverflow(small, `Cup standings at ${width}px`)
    }
    await small.locator('.match-list .versus').first().click()
    await ready(small)
    await finalScores(small, match.rounds[0])
    await noOverflow(small, 'Mobile Cup replay')
    await small.locator('.scoring-log summary').click()
    await noOverflow(small, 'Mobile deliveries')
    await small.locator('.policy-pair a').first().click()
    await small.getByRole('link', { name: 'Controller source', exact: true }).waitFor()
    await noOverflow(small, 'Mobile captain')
    await nav(small, 'Race lab').click()
    await small.getByRole('heading', { name: 'Play a series', exact: true }).waitFor()
    await noOverflow(small, 'Mobile Salvage lab')
    await small.locator('#load-field input[type=file]').setInputFiles(path)
    await noOverflow(small, 'Mobile recording file input')
    for (const width of [320, 390]) {
      await small.setViewportSize({ width, height: 844 })
      await commandExhibition(small, leagueURL, { narrow: true })
    }
    await motionComparison(page, small, leagueURL, data)
    await fleetChoices(page, small, leagueURL)
    assert.deepEqual(errors, [], 'Browser errors while watching or practicing Salvage Cup')
    console.log(
      '✓ Cup standings, replays, deliveries, captains and recording imports fit narrow mobile layouts.',
    )
  } finally {
    await Promise.allSettled([context.close(), mobileContext.close()])
    await rm(directory, { recursive: true, force: true })
  }
}
