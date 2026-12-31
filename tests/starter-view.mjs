import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { mobileOptions } from './browser-support.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name, exact: true, level: 1 })
const filter = (page) => page.getByRole('combobox', { name: 'Filter by arena', exact: true })
const slider = (page) => page.getByRole('slider', { name: 'Replay position', exact: true })
const back = (page) => page.locator('main .back-link')
const row = (table, id) => table.locator(`tr[data-challenge-id="${id}"]`)

async function checkMargins(table, { matches }, arena = -1) {
  await table.waitFor()
  assert.equal(await table.locator('tr[data-challenge-id]').count(), matches.length)
  for (const {
    teams: [id],
    rounds,
  } of matches) {
    const margin = rounds
      .filter((round) => arena === -1 || round.arena === arena)
      .reduce((total, { swap, scores }) => total + scores[swap] - scores[swap ^ 1], 0)
    const displayed = (await row(table, id).locator('[data-margin]').innerText()).trim()
    assert.equal(Number(displayed.replace('−', '-')), margin, `${id} at arena ${arena}`)
    if (margin > 0) assert.ok(displayed.startsWith('+'), `${id} has a positive margin`)
  }
}

async function replayReady(page, route, arena, swap) {
  const picker = page.locator('.race-picker')
  const chosen = picker.locator(`.heat-links a.chosen[href="${route}"]`)
  await chosen.waitFor()
  assert.equal((await chosen.textContent()).trim(), `Round ${swap + 1}`)
  await picker.getByRole('heading', { name: arena.name, exact: true }).waitFor()
  assert.equal(await picker.locator('.heat-links a').count(), 2)
  await slider(page).waitFor()
}

async function noOverflow(page, view) {
  const { width, scroll } = await page.evaluate(() => ({
    width: innerWidth,
    scroll: document.documentElement.scrollWidth,
  }))
  assert.equal(width, 320, `${view} uses the mobile viewport`)
  assert.ok(scroll <= width + 1, `${view} has horizontal overflow (${scroll}px at ${width}px)`)
}

export async function starterView(browser, url, watch) {
  const recording = await readFile(new URL('../web/blood/starter.json', import.meta.url))
  const { moving, frozen } = JSON.parse(recording)
  const carbon = frozen.matches.find(({ teams }) => teams[0] === 'carbon')
  const league = new URL('league/', url)
  const desktop = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
  })
  const phone = await browser.newContext(
    mobileOptions(browser, {
      viewport: { width: 320, height: 844 },
      reducedMotion: 'reduce',
    }),
  )
  try {
    const page = watch(await desktop.newPage(), 'starter-challenge')
    await page.goto(new URL('#starter', league).href)
    await heading(page, 'Starter challenge').waitFor()
    const table = page.getByRole('table', { name: 'Points against the starter', exact: true })
    assert.equal(await button(page, 'Moving').getAttribute('aria-pressed'), 'true')
    assert.equal(await button(page, 'Frozen').getAttribute('aria-pressed'), 'false')
    await checkMargins(table, moving)
    assert.deepEqual(
      await filter(page)
        .locator('option')
        .evaluateAll((nodes) => nodes.map((o) => o.value)),
      ['-1', '0', '1', '2', '3'],
    )
    const movingFirst = '#starter/moving/carbon/0'
    await row(table, 'carbon').locator(`a[href="${movingFirst}"]`).waitFor()

    const chosenFile = page.getByLabel('Choose a challenge recording', { exact: true })
    await chosenFile.setInputFiles({
      name: 'my-results.json',
      mimeType: 'application/json',
      buffer: recording,
    })
    await button(page, 'Frozen').click()
    await page.waitForURL('**/#starter/frozen')
    assert.equal(await chosenFile.evaluate((input) => input.files[0]?.name), 'my-results.json')
    await filter(page).selectOption('1')
    assert.equal(await button(page, 'Frozen').getAttribute('aria-pressed'), 'true')
    assert.equal(await button(page, 'Moving').getAttribute('aria-pressed'), 'false')
    await checkMargins(table, frozen, 1)
    const first = '#starter/frozen/carbon/2'
    const second = '#starter/frozen/carbon/3'
    await row(table, 'carbon').locator(`a[href="${first}"]`).click()
    await replayReady(page, first, frozen.arenas[1], 0)
    assert.equal(await back(page).getAttribute('href'), '#starter/frozen')
    await page.getByRole('link', { name: /^Round 2$/i }).click()
    await replayReady(page, second, frozen.arenas[1], 1)
    await slider(page).press('End')
    await page.locator('#finish-mark').waitFor()
    const { scores, swap } = carbon.rounds[3]
    const totals = await page.locator('.cup-live [data-bank]').allTextContents()
    assert.deepEqual(totals.map(Number), [scores[swap], scores[swap ^ 1]])
    await back(page).click()
    await heading(page, 'Starter challenge').waitFor()

    const small = watch(await phone.newPage(), 'starter-challenge-mobile')
    const shared = '#starter/moving/carbon/1'
    await small.goto(new URL(`${shared}?tick=4800&ship=1&view=map`, league).href)
    await replayReady(small, shared, moving.arenas[0], 1)
    await small.getByRole('heading', { name: 'Fleet bids', exact: true }).waitFor()
    await button(small, 'Play').waitFor()
    assert.equal(await slider(small).inputValue(), '4800')
    assert.equal(await small.locator('.vehicle[data-slot="1"]').getAttribute('aria-pressed'), 'true')
    assert.equal(await button(small, 'Map').getAttribute('aria-pressed'), 'true')
    assert.ok(await button(small, 'Copy moment').isVisible())
    await noOverflow(small, 'Starter replay')
    assert.equal(await back(small).getAttribute('href'), '#starter')
    await back(small).click()
    await heading(small, 'Starter challenge').waitFor()
    await noOverflow(small, 'Starter standings')

    const upload = small.getByLabel('Choose a challenge recording', { exact: true })
    await upload.setInputFiles({
      name: 'invalid.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{}'),
    })
    await button(small, 'Load challenge').click()
    const alert = small.getByRole('alert')
    await alert.waitFor()
    assert.ok((await alert.innerText()).trim().length > 0)
    await upload.setInputFiles({ name: 'starter.json', mimeType: 'application/json', buffer: recording })
    await button(small, 'Load challenge').click()
    await small.waitForURL('**/#challenge')
    await heading(small, 'Local challenge').waitFor()
    const local = small.getByRole('table', { name: 'Points against your captain', exact: true })
    await checkMargins(local, moving)
    await noOverflow(small, 'Local challenge standings')
    const localFirst = '#challenge/moving/carbon/0'
    await row(local, 'carbon').locator(`a[href="${localFirst}"]`).click()
    await replayReady(small, localFirst, moving.arenas[0], 0)
    assert.equal(await button(small, 'Copy moment').count(), 0)
    await back(small).click()
    await heading(small, 'Local challenge').waitFor()
    const starter = small.getByRole('link', { name: 'Back to starter', exact: true })
    assert.equal(await starter.getAttribute('href'), '#starter')
    await starter.click()
    await heading(small, 'Starter challenge').waitFor()
    console.log(
      '✓ Blood starter standings, arena filters, replays, shared moments, and local recording import',
    )
  } finally {
    await Promise.allSettled([desktop.close(), phone.close()])
  }
}
