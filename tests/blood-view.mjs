import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { entries } from '../web/blood/entries.js'
import { mobileOptions } from './browser-support.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const slider = (page) => page.getByRole('slider', { name: 'Replay position', exact: true })
const standings = (page) => page.getByRole('heading', { name: 'Standings', exact: true })

function scores(rounds, team) {
  return rounds.map(({ scores, swap }) => [scores[team ^ swap], scores[(1 - team) ^ swap]])
}

async function checkStandings(page, matches, arena) {
  const ranks = await page.locator('#blood-ranks a.rank').evaluateAll((nodes) =>
    nodes.map((row) => ({
      id: row.hash.split('/')[1],
      points: Number(row.querySelector('strong').textContent),
      record: row.querySelector('.record').textContent.trim(),
    })),
  )
  assert.deepEqual(ranks.map(({ id }) => id).sort(), entries.map(({ id }) => id).sort())
  for (const [index, { id, points, record }] of ranks.entries()) {
    const rounds = matches.flatMap((match) => {
      const team = match.teams.indexOf(id)
      return team === -1
        ? []
        : scores(
            match.rounds.filter((round) => arena === -1 || round.arena === arena),
            team,
          )
    })
    assert.equal(
      points,
      rounds.reduce((sum, [banked]) => sum + banked, 0),
      id,
    )
    const counts = [1, 0, -1].map((sign) => rounds.filter(([a, b]) => Math.sign(a - b) === sign).length)
    assert.equal(record, counts.join(' / '), id)
    if (index > 0) assert.ok(ranks[index - 1].points >= points, 'Rankings sort by banked points')
  }
  const matrix = page.getByRole('table', { name: 'Head-to-head point differences' })
  assert.equal(await matrix.locator('tbody tr').count(), ranks.length)
  assert.equal(await matrix.locator('tbody td.self').count(), ranks.length)
  assert.equal(await matrix.locator('tbody a.matrix-score').count(), ranks.length * (ranks.length - 1))
}

async function ready(page, round, name) {
  await page
    .locator('.race-picker .heat-links .chosen')
    .getByText(`Round ${round.swap + 1}`)
    .waitFor()
  await page.locator('.race-picker').getByRole('heading', { name, exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Fleet bids', exact: true }).waitFor()
}

async function checkFinal(page, round, teams) {
  await slider(page).press('End')
  await page.locator('#finish-mark').waitFor()
  await page.locator('.bid-snapshot').waitFor()
  const totals = await page
    .locator('.cup-live [data-bank]')
    .evaluateAll((nodes) => nodes.map((node) => Number(node.textContent)))
  assert.deepEqual(totals, [round.scores[round.swap], round.scores[round.swap ^ 1]])
  for (const [index, { label }] of teams.entries()) {
    const fleet = page.locator(`[data-bid-fleet="${index ^ round.swap}"]`)
    assert.ok(await fleet.getByRole('button', { name: new RegExp(label.replaceAll('.', '\\.')) }).isVisible())
  }
}

async function noOverflow(page, label) {
  const { width, scroll } = await page.evaluate(() => ({
    width: innerWidth,
    scroll: document.documentElement.scrollWidth,
  }))
  assert.ok(scroll <= width + 1, `${label} has horizontal overflow (${scroll}px at ${width}px)`)
}

async function pairedReplays(page, leagueURL, bloodMoving) {
  const fixture = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))
  const [bloodFrozen, legacyMoving, legacyFrozen] = await Promise.all([
    fixture('../web/blood/frozen.json'),
    fixture('../web/arena/results.json'),
    fixture('../web/arena/frozen.json'),
  ])
  const blood = '#blood-motion/astra/luna/3'
  const moment = `${blood}?tick=4200&ship=1&view=map`
  const legacy = '#motion/astra/sol/6'
  const viewer = page.getByRole('region', { name: 'Synchronized replays', exact: true })
  const playhead = viewer.getByRole('slider', { name: 'Both replays', exact: true })
  const focus = viewer.getByRole('combobox', { name: 'Focus ship', exact: true })

  async function open(hash, fixtures, back) {
    const [route] = hash.split('?')
    const [, a, b, index] = route.split('/')
    const rounds = fixtures.map(
      ({ matches }) => matches.find(({ teams }) => teams[0] === a && teams[1] === b).rounds[Number(index)],
    )
    await page.goto(new URL(hash, leagueURL).href)
    const selected = viewer.locator(`.heat-links a.chosen[href="${route}"]`)
    await selected.waitFor()
    assert.equal(await selected.textContent(), `Round ${rounds[0].swap + 1}`)
    assert.equal(await viewer.getByLabel('Matchup', { exact: true }).inputValue(), `${a}/${b}`)
    assert.equal(await viewer.getByLabel('Arena', { exact: true }).inputValue(), String(rounds[0].arena))
    for (const kind of ['Moving', 'Frozen']) {
      await viewer.getByLabel(`${kind} obstacle replay`, { exact: true }).waitFor()
    }
    assert.equal(await page.locator('main .back-link').getAttribute('href'), back)
    return rounds
  }

  async function finalScores(rounds) {
    await playhead.press('End')
    await button(viewer, 'Replay').waitFor()
    const displayed = await viewer
      .locator('.parallel-runs > section')
      .evaluateAll((panes) =>
        panes.map((pane) => [...pane.querySelectorAll('[data-points]')].map((n) => Number(n.textContent))),
      )
    assert.deepEqual(displayed, scores(rounds, 0))
  }

  const dataset = [bloodMoving, bloodFrozen]
  const bloodRounds = await open(moment, dataset, '#blood')
  const table = page.getByRole('table', { name: 'Points with and without motion' })
  const points = dataset.map((edition) =>
    entries.map(({ id }) =>
      edition.matches.reduce((sum, match) => {
        const team = match.teams.indexOf(id)
        return team < 0 ? sum : sum + scores(match.rounds, team).reduce((total, [bank]) => total + bank, 0)
      }, 0),
    ),
  )
  for (const [index, { label }] of entries.entries()) {
    const ranks = points.map((run) => 1 + run.filter((score) => score > run[index]).length)
    const row = table.locator('tr').filter({ hasText: label })
    assert.equal(await row.locator('.motion-ranks').textContent(), `#${ranks[0]} → #${ranks[1]}`)
  }
  assert.equal(await playhead.inputValue(), '4200')
  assert.equal(await focus.inputValue(), '1')
  assert.equal(await button(viewer, 'Map').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await viewer.locator('.parallel-runs footer b').allTextContents(), ['Astra 1', 'Astra 1'])
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await noOverflow(page, `Blood paired replays at ${width}px`)
  }
  await finalScores(bloodRounds)
  await finalScores(await open(legacy, [legacyMoving, legacyFrozen], '#cup'))
  await finalScores(await open(blood, dataset, '#blood'))
  await page.locator('main .back-link').click()
  await standings(page).waitFor()
  console.log('✓ Blood and Season 01 paired replays restore shared moments and keep their scores separate')
}

export async function bloodView(browser, url, watch) {
  const event = JSON.parse(await readFile(new URL('../web/blood/results.json', import.meta.url), 'utf8'))
  const match = event.matches.find(({ teams }) => teams.includes('astra') && teams.includes('opus55'))
  assert.ok(match, 'The official Astra vs Opus series is present')
  const [home, away] = match.teams.map((id) => entries.find((entry) => entry.id === id))
  const arena = 1
  const before = match.rounds.find(({ arena: index, swap }) => index === arena && swap === 0)
  const after = match.rounds.find(({ arena: index, swap }) => index === arena && swap === 1)
  const leagueURL = new URL('league/', url)
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
  })
  const phone = await browser.newContext(
    mobileOptions(browser, {
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    }),
  )
  try {
    const page = watch(await desktop.newPage(), 'blood-cup')
    await page.goto(leagueURL.href)
    await standings(page).waitFor()
    await checkStandings(page, event.matches, -1)

    const profile = entries.find(({ id }) => id === 'carbon')
    await page.locator(`#blood-ranks a[href="#blood/${profile.id}"]`).click()
    await page.getByRole('heading', { name: profile.label, exact: true }).waitFor()
    await page.getByRole('heading', { name: 'Captain source', exact: true }).waitFor()
    assert.match(await page.locator('[aria-label="Blood captain source"]').textContent(), /pub fn bid\(/)
    assert.equal(
      await page.getByRole('link', { name: 'Wasm module', exact: true }).getAttribute('href'),
      `../blood/${profile.id}.wasm`,
    )
    assert.equal(
      await page
        .getByRole('link', { name: `Play against ${profile.short}`, exact: true })
        .getAttribute('href'),
      `../#salvage/${profile.id}`,
    )
    await page.locator('main .back-link').click()
    await standings(page).waitFor()

    await page.getByRole('combobox', { name: 'Filter by arena' }).selectOption(String(arena))
    await checkStandings(page, event.matches, arena)
    const target = `#blood/${match.teams.join('/')}/${match.rounds.indexOf(before)}`
    const [first, second] = scores([before, after], 0).reduce(
      ([a, b], [forUs, against]) => [a + forUs, b + against],
      [0, 0],
    )
    const move = page.getByRole('link', {
      name: `Watch ${home.label} ${first} – ${second} ${away.label}`,
      exact: true,
    })
    assert.equal(await move.getAttribute('href'), target)
    assert.equal(Number((await move.innerText()).replace('−', '-')), first - second)
    await move.click()
    const arenaName = event.arenas[arena].name
    await ready(page, before, arenaName)

    const now = page.locator('[data-bid-time]')
    const previous = button(page, 'Previous second')
    const next = button(page, 'Next second')
    assert.equal(await now.innerText(), '00:00')
    assert.ok(await previous.isDisabled())
    await next.click()
    assert.equal(await now.innerText(), '00:01')
    assert.equal(await slider(page).inputValue(), '60')
    await previous.click()
    assert.equal(await slider(page).inputValue(), '0')
    const ship = page.locator('[data-bid-ship="2"]')
    await ship.click()
    assert.equal(await ship.getAttribute('aria-pressed'), 'true')
    const assigned = (before.orders[1] >> 1) - 1
    assert.equal(
      await page.locator('[data-bid-destination]').textContent(),
      `Ship 2 · ${assigned < 0 ? 'Return home' : `Signal ${assigned + 1}`}`,
    )
    const alternatives = page.locator('.bid-alternatives summary')
    await alternatives.click()
    const bids = await page
      .locator('[data-bid-alternative][aria-hidden="false"]')
      .evaluateAll((rows) =>
        rows.map((row) => [...row.cells].slice(0, 2).map((cell) => Number(cell.textContent))),
      )
    assert.ok(bids.length > 0 && bids.every(([signal, bid]) => signal !== assigned + 1 && bid > 0))
    assert.deepEqual(
      bids.map(([, bid]) => bid),
      bids.map(([, bid]) => bid).sort((a, b) => b - a),
    )
    await checkFinal(page, before, [home, away])
    assert.ok(await next.isDisabled())

    await page.getByRole('link', { name: 'Round 2', exact: true }).click()
    await ready(page, after, arenaName)
    await checkFinal(page, after, [home, away])
    await slider(page).press('Home')
    assert.ok(await page.locator('.bid-snapshot').isHidden())
    await button(page, 'Next second').click()
    await page.locator('.vehicle[data-slot="3"]').click()
    await button(page, 'Follow').click()
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error('Use the copy field in the test')) },
      }),
    )
    await button(page, 'Copy moment').click()
    const copy = page.getByRole('textbox', { name: 'Replay moment link' })
    await copy.waitFor()
    const moment = new URL(await copy.inputValue())
    assert.equal(
      moment.hash,
      `#blood/${match.teams.join('/')}/${match.rounds.indexOf(after)}?tick=60&ship=3&view=follow`,
    )

    const small = watch(await phone.newPage(), 'blood-cup-mobile')
    await small.goto(moment.href)
    await ready(small, after, arenaName)
    assert.equal(await slider(small).inputValue(), '60')
    assert.equal(await small.locator('.vehicle[data-slot="3"]').getAttribute('aria-pressed'), 'true')
    assert.equal(await button(small, 'Follow').getAttribute('aria-pressed'), 'true')
    await noOverflow(small, 'Blood replay at 390px')
    await small.locator('main .back-link').click()
    await standings(small).waitFor()
    for (const width of [320, 390]) {
      await small.setViewportSize({ width, height: 844 })
      await noOverflow(small, `Blood standings at ${width}px`)
    }
    await pairedReplays(small, leagueURL, event)

    await page.locator('.bar nav').getByRole('link', { name: 'Race lab', exact: true }).click()
    await page.getByRole('heading', { name: 'Play a series', exact: true }).waitFor()
    await page.getByRole('combobox', { name: 'Captain 1' }).selectOption('blood/neon')
    await page.getByRole('combobox', { name: 'Captain 2' }).selectOption('astra')
    await button(page, 'Run two rounds').click()
    await page.waitForURL('**/#scrimmage/0')
    await page.getByRole('heading', { name: 'Fleet bids', exact: true }).waitFor()
    await page
      .getByRole('heading', { name: entries.find(({ id }) => id === 'neon').label, exact: true })
      .waitFor()
    await page.locator('[data-bid-fleet="1"] .bid-fleet-button').click()
    assert.match(await page.locator('[data-bid-reason]').innerText(), /Bid scores unavailable/)
    await page.getByRole('link', { name: 'Round 2', exact: true }).click()
    await page.waitForURL('**/#scrimmage/1')
    await page.locator('.race-picker .chosen').getByText('Round 2').waitFor()
    await page.locator('[data-bid-fleet="0"] .bid-fleet-button').click()
    assert.match(await page.locator('[data-bid-reason]').innerText(), /Bid scores unavailable/)
    console.log(
      '✓ Blood Cup standings, arena filter, matrix, captain source, swapped replays, bids, shared moment and mixed Race lab',
    )
  } finally {
    await Promise.allSettled([desktop.close(), phone.close()])
  }
}
