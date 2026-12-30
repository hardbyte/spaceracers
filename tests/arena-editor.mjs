/**
 * Focused arena editor QA against the real WASM validator in isolated Chromium.
 * Build WASM first: npm run build
 * Run: node tests/arena-editor.mjs
 * Installed Chrome: CHROME_CHANNEL=chrome node tests/arena-editor.mjs
 * Starts and stops its own ephemeral localhost fixture; no game server required.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, extname, sep } from 'node:path'
import { chromium } from 'playwright'
import { setTimeout as delay } from 'node:timers/promises'

const web = fileURLToPath(new URL('../web/', import.meta.url))
const fixture = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/art/mark.svg"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/arena/editor.css"></head><body><main id="view"></main><div id="toast"></div><script type="module">
import init from '/pkg/engine.js'; import {openArenaEditor,wallAt} from '/arena/editor.js';import {arenas} from '/arena/maps.js';
await init();window.saved=[];window.exited=false;window.hostEscapes=0;document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented)window.hostEscapes++});window.wallAt=wallAt;window.cleanup=openArenaEditor({root:document.querySelector('#view'),maps:[],presets:arenas,save:maps=>{if(window.failSave)return false;window.saved=structuredClone(maps);return true},exit:()=>window.exited=true,test:(map,resume)=>{window.tested=map;document.querySelector('#view').innerHTML='<button id="return-editor">Return to editor</button>';document.querySelector('#return-editor').onclick=resume}});window.ready=true;
</script></body></html>`
const server = http.createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname
    if (pathname === '/check') {
      response.setHeader('Content-Type', 'text/html')
      response.end(fixture)
      return
    }
    const path = resolve(web, '.' + decodeURIComponent(pathname))
    if (!path.startsWith(web.endsWith(sep) ? web : web + sep)) {
      response.writeHead(403).end()
      return
    }
    response.setHeader(
      'Content-Type',
      {
        '.js': 'text/javascript',
        '.wasm': 'application/wasm',
        '.css': 'text/css',
        '.woff2': 'font/woff2',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
      }[extname(path)] || 'application/octet-stream',
    )
    response.end(await readFile(path))
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((accept) => server.listen(0, '127.0.0.1', accept))
const url = `http://127.0.0.1:${server.address().port}/check`
let browser
const errors = []

async function invalidDrafts(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', (error) => errors.push(error.message))
  const field = (key) => page.locator(`[data-ae-field="${key}"]`)
  const ready = () =>
    page.waitForFunction(() =>
      document.querySelector('[data-ae-status]')?.textContent.includes('Ready for salvage'),
    )
  try {
    await page.goto(url)
    await page.waitForFunction(() => window.ready)
    await ready()
    await page.locator('[data-ae-action="wall"]').click()
    await ready()
    for (const [key, raw] of [
      ['width', '1e308'],
      ['height', '1e308'],
      ['width', '-700'],
      ['height', '0'],
      ['seconds', '1e308'],
      ['radius', '1e308'],
      ['period', '1e-308'],
      ['phase', '1e308'],
      ['travel.0', '1e308'],
      ['a.0', '-1e308'],
      ['period', ''],
      ['height', '1e309'],
    ]) {
      const before = await field(key).inputValue()
      const measured = await page.evaluate(
        ({ key, raw }) => {
          const prototype = CanvasRenderingContext2D.prototype,
            originals = new Map()
          let commands = 0
          for (const method of ['moveTo', 'lineTo', 'arc', 'fillRect', 'strokeRect', 'translate', 'rotate']) {
            const original = prototype[method]
            originals.set(method, original)
            prototype[method] = function (...args) {
              if (
                args.some(
                  (value) => typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > 1e8),
                )
              )
                throw Error(`Unbounded canvas ${method}`)
              if (++commands > 2000) throw Error('Preview exceeds its bounded drawing budget')
              return original.apply(this, args)
            }
          }
          const started = performance.now()
          try {
            const input = document.querySelector(`[data-ae-field="${key}"]`)
            input.focus()
            input.value = raw
            input.dispatchEvent(new Event('input', { bubbles: true }))
            input.dispatchEvent(new Event('change', { bubbles: true }))
            return { commands, elapsed: performance.now() - started }
          } finally {
            for (const [method, original] of originals) prototype[method] = original
          }
        },
        { key, raw },
      )
      assert.ok(
        measured.commands < 2000 && measured.elapsed < 1000,
        `${key}=${raw} leaves the editor responsive`,
      )
      await page.locator('[data-ae-status].invalid').waitFor()
      assert.ok(await page.locator('[data-ae-action="save"]').isDisabled())
      assert.ok(await page.locator('[data-ae-action="test"]').isDisabled())
      assert.ok(Number(await page.locator('[data-ae-time]').getAttribute('max')) <= 180)
      await page.evaluate(() => new Promise((accept) => requestAnimationFrame(accept)))
      assert.doesNotMatch(await page.locator('[data-ae-clock]').textContent(), /NaN|Infinity/)
      if (Number.isFinite(Number(raw)) && raw !== '')
        assert.equal(
          Number(await field(key).inputValue()),
          Number(raw),
          'Out-of-range numbers remain visible for correction',
        )
      await field(key).fill(before)
      await field(key).press('Tab')
      await ready()
    }
    await page.locator('[data-ae-action="save"]').click()
    const saved = await page.evaluate(() => window.saved[0])
    const invalidImports = [
      '{',
      ...[
        null,
        [],
        { arena: null },
        { ...saved, width: 1e308 },
        { ...saved, nodes: saved.nodes.map((node, i) => (i ? node : { ...node, x: 1e308 })) },
        { ...saved, walls: saved.walls.map((wall) => ({ ...wall, period: null })) },
      ].map((value) => JSON.stringify(value)),
    ]
    for (const text of invalidImports) {
      await page.locator('#toast').evaluate((element) => {
        element.textContent = ''
      })
      await page
        .locator('[data-ae-import]')
        .setInputFiles({ name: 'unsafe.json', mimeType: 'application/json', buffer: Buffer.from(text) })
      await page.waitForFunction(() =>
        /not an arena definition|not valid arena JSON/.test(document.querySelector('#toast').textContent),
      )
      assert.equal(
        await field('name').inputValue(),
        saved.name,
        'Unsafe import never replaces the working draft',
      )
      await ready()
    }
    const repair = { ...saved, name: 'Imported repair', bases: [[10, 10], saved.bases[1]] }
    await page.locator('[data-ae-import]').setInputFiles({
      name: 'repair.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(repair)),
    })
    await page.waitForFunction(
      () => document.querySelector('[data-ae-field="name"]').value === 'Imported repair',
    )
    await page.locator('[data-ae-status].invalid').waitFor()
    await page.locator('[data-ae-object]').selectOption('base:0')
    await field('x').fill('800')
    await field('y').fill('3000')
    await ready()
    await page.evaluate(() => window.cleanup())
    console.log(
      'Arena editor: extreme/empty/overflow numeric edits have bounded canvas work; unsafe imports preserve the draft and geometry errors remain repairable.',
    )
  } finally {
    await page.close({ runBeforeUnload: false })
  }
}

try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {}),
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (event) => {
    if (event.type() === 'error') errors.push(event.text())
  })
  await page.goto(url)
  await page.waitForFunction(() => window.ready)
  const action = (name) => page.locator(`[data-ae-action="${name}"]`)
  const field = (name) => page.locator(`[data-ae-field="${name}"]`)
  const ready = () =>
    page.waitForFunction(() =>
      document.querySelector('[data-ae-status]')?.textContent.includes('Ready for salvage'),
    )
  await ready()
  const wave = await page.evaluate(() => {
    const w = { a: [1000, 2000], b: [2000, 2000], travel: [300, 600], period: 8, phase: 0.25 }
    return [wallAt(w, 0), wallAt(w, 120), wallAt(w, 240)]
  })
  assert.deepEqual(wave[0].a, [1300, 2600])
  assert.ok(Math.abs(wave[1].a[0] - 1000) < 1e-9)
  assert.deepEqual(wave[2].a, [700, 1400])
  await field('name').fill('QA Salvage')
  await field('seconds').fill('90')
  await field('theme').selectOption('2')
  await action('node').click()
  await ready()
  await field('value').fill('4')
  await ready()
  await action('wall').click()
  await ready()
  await field('travel.0').fill('300')
  await field('period').fill('12')
  await field('phase').fill('0.25')
  await ready()
  await action('save').click()
  assert.equal(await page.evaluate(() => window.saved.length), 1)
  assert.equal(await page.evaluate(() => window.saved[0].walls[0].travel[0]), 300)
  assert.equal(await page.evaluate(() => window.saved[0].nodes.length), 4)
  await action('test').click()
  assert.equal(await page.evaluate(() => window.tested.name), 'QA Salvage')
  await page.locator('#return-editor').click()
  await ready()
  assert.equal(await field('name').inputValue(), 'QA Salvage')
  await field('phase').fill('0.5')
  await ready()
  await action('undo').click()
  await ready()
  assert.equal(await field('phase').inputValue(), '0.25')
  await action('redo').click()
  await ready()
  assert.equal(await field('phase').inputValue(), '0.5')
  await page.evaluate(() => (window.failSave = true))
  await action('save').click()
  assert.equal(
    await page.evaluate(() => window.saved[0].walls[0].phase),
    0.25,
    'Persistence failure retains the previous collection',
  )
  await page.evaluate(() => (window.failSave = false))
  await action('save').click()
  await field('radius').fill('450')
  await field('a.0').fill('10')
  await field('b.0').fill('10')
  await field('name').focus()
  await page.waitForFunction(() => document.querySelector('[data-ae-status]').classList.contains('invalid'))
  assert.ok(await action('save').isDisabled(), 'Invalid wall sweep cannot be saved')
  await action('undo').click()
  await action('undo').click()
  await action('undo').click()
  await ready()
  await action('copy').click()
  assert.equal(await page.evaluate(() => window.saved.length), 2)
  await action('delete-map').click()
  await action('confirm').click()
  assert.equal(await page.evaluate(() => window.saved.length), 1)
  await page.locator('[data-ae-library]').selectOption('0')
  await ready()
  await page.locator('[data-ae-object]').selectOption('wall:0')
  const timeline = page.getByRole('slider', { name: 'Motion preview time', exact: true })
  await timeline.focus()
  await timeline.press('Home')
  const wall = await page.evaluate(() => window.saved[0].walls[0])
  const coordinates = async (point) =>
    page.locator('canvas').evaluate((canvas, point) => {
      const r = canvas.getBoundingClientRect(),
        scale = Math.min(r.width / 10700, r.height / 6700)
      return {
        x: r.x + r.width / 2 + (point[0] - 5000) * scale,
        y: r.y + r.height / 2 + (point[1] - 3000) * scale,
        scale,
      }
    }, point)
  const move = async (p, dx, dy) => {
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(p.x + dx, p.y + dy, { steps: 5 })
    await page.mouse.up()
  }
  const a = await coordinates(wall.a)
  await move(a, 15, 0)
  assert.ok(Number(await field('a.0').inputValue()) > wall.a[0], 'Wall endpoint A is draggable')
  await action('undo').click()
  await ready()
  const center = wall.a.map((n, i) => (n + wall.b[i]) / 2)
  const travel = await coordinates(center.map((n, i) => n + wall.travel[i]))
  await move({ x: travel.x + 28, y: travel.y - 24 }, 0, 15)
  assert.ok(
    Number(await field('travel.1').inputValue()) > wall.travel[1],
    'Travel handle changes the motion vector',
  )
  await action('undo').click()
  await ready()
  await move(await coordinates(center), 10, 0)
  assert.ok(
    Number(await field('a.0').inputValue()) > wall.a[0] &&
      Number(await field('b.0').inputValue()) > wall.b[0],
    'Dragging a wall body moves both ends',
  )
  await action('undo').click()
  await ready()
  if (process.env.EDITOR_ARTIFACT_DIR) {
    await mkdir(process.env.EDITOR_ARTIFACT_DIR, { recursive: true })
    await page.screenshot({ path: resolve(process.env.EDITOR_ARTIFACT_DIR, 'arena-editor-desktop.png') })
  }
  await page.locator('[data-ae-object]').selectOption('base:0')
  await move(await coordinates([800, 3000]), 10, 0)
  assert.ok(Number(await field('x').inputValue()) > 800, 'Stations are draggable')
  await action('undo').click()
  await ready()
  await page.locator('[data-ae-object]').selectOption('node:0')
  const originalX = Number(await field('x').inputValue())
  const geometry = await page.locator('canvas').evaluate((canvas) => {
    const r = canvas.getBoundingClientRect(),
      scale = Math.min(r.width / 10700, r.height / 6700)
    return { x: r.x + r.width / 2 + (3500 - 5000) * scale, y: r.y + r.height / 2 + (1800 - 3000) * scale }
  })
  await page.mouse.move(geometry.x, geometry.y)
  await page.mouse.down()
  await page.mouse.move(geometry.x + 24, geometry.y, { steps: 5 })
  await page.mouse.up()
  await ready()
  assert.ok(Number(await field('x').inputValue()) > originalX, 'Signal dragging changes its coordinate')
  await action('undo').click()
  await ready()
  assert.equal(Number(await field('x').inputValue()), originalX, 'Dragging is one undo operation')
  await field('x').fill('20')
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Unsaved changes', exact: true }).waitFor()
  assert.equal(
    await page.evaluate(() => window.hostEscapes),
    0,
    'Editor handles Escape before the host navigation listener',
  )
  await action('cancel').click()
  await action('undo').click()
  await ready()
  const exported = page.waitForEvent('download')
  await action('export').click()
  assert.match((await exported).suggestedFilename(), /\.json$/)
  const saved = await page.evaluate(() => window.saved[0])
  const imported = { ...saved, name: 'QA Imported Salvage' }
  // The current draft is already valid. Its existing "Ready" status does not
  // mean the asynchronous File.text() import has applied. Hold the read behind
  // an explicit gate so this regression also covers slower CI file delivery.
  await page.evaluate(() => {
    const original = File.prototype.text
    window.restoreImportRead = () => {
      File.prototype.text = original
    }
    File.prototype.text = async function () {
      const text = await original.call(this)
      if (this.name !== 'arena.json') return text
      return new Promise((accept) => {
        window.releaseImportRead = () => accept(text)
      })
    }
  })
  try {
    await page.locator('[data-ae-import]').setInputFiles({
      name: 'arena.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(imported)),
    })
    await page.waitForFunction(() => typeof window.releaseImportRead === 'function')
    assert.equal(
      await field('name').inputValue(),
      saved.name,
      'The old draft remains until file reading completes',
    )
    assert.doesNotMatch(await page.locator('[data-ae-dirty]').innerText(), /unsaved/i)
  } finally {
    await page.evaluate(() => {
      window.releaseImportRead?.()
      window.restoreImportRead()
      delete window.releaseImportRead
      delete window.restoreImportRead
    })
  }
  await page.waitForFunction(
    (name) => document.querySelector('[data-ae-field="name"]').value === name,
    imported.name,
  )
  await ready()
  assert.match(await page.locator('[data-ae-dirty]').innerText(), /unsaved/i)
  assert.equal(
    await page.locator('[data-ae-library]').inputValue(),
    'draft',
    'The imported arena is a new unsaved draft',
  )
  await page.locator('.ae-presets summary').click()
  await page.locator('[data-ae-preset="0"]').click()
  await action('confirm').click()
  await ready()
  assert.match(await field('name').inputValue(), /remix$/)
  assert.equal(
    await page.evaluate(() => window.saved.length),
    1,
    'Copying a preset does not overwrite a saved arena',
  )
  const play = page.getByRole('button', { name: 'Play motion preview', exact: true })
  if (await play.count()) await play.click()
  const clock = await page.locator('[data-ae-clock]').innerText()
  await page.waitForFunction(
    (previous) => document.querySelector('[data-ae-clock]').textContent !== previous,
    clock,
  )
  await page.getByRole('button', { name: 'Pause motion preview', exact: true }).click()
  const paused = await page.locator('[data-ae-clock]').innerText()
  await delay(180)
  assert.equal(await page.locator('[data-ae-clock]').innerText(), paused, 'Motion preview pauses')
  if (process.env.EDITOR_ARTIFACT_DIR)
    await page.screenshot({ path: resolve(process.env.EDITOR_ARTIFACT_DIR, 'arena-editor-preset.png') })
  await page.evaluate(() => window.cleanup())
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => window.exited), false, 'Disposal removes the Escape listener')
  assert.equal(
    await page.evaluate(() => window.hostEscapes),
    1,
    'Host keyboard handling resumes after disposal',
  )
  await invalidDrafts(browser, url)
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  mobile.on('pageerror', (error) => errors.push(error.message))
  await mobile.goto(url)
  await mobile.waitForFunction(() => window.ready)
  for (const width of [320, 390]) {
    await mobile.setViewportSize({ width, height: 844 })
    assert.equal(
      await mobile.evaluate(
        () =>
          document.documentElement.scrollWidth > innerWidth ||
          document.querySelector('#view').scrollWidth > document.querySelector('#view').clientWidth,
      ),
      false,
      `No horizontal overflow at ${width}px`,
    )
  }
  await mobile.locator('[data-ae-action="wall"]').click()
  await mobile.locator('[data-ae-field="phase"]').scrollIntoViewIfNeeded()
  assert.ok(await mobile.locator('[data-ae-field="phase"]').isVisible())
  await mobile.locator('[data-ae-action="save"]').scrollIntoViewIfNeeded()
  assert.ok(await mobile.locator('[data-ae-action="save"]').isVisible())
  await mobile.locator('canvas').scrollIntoViewIfNeeded()
  const touchPoint = await mobile.locator('canvas').evaluate((canvas) => {
    const r = canvas.getBoundingClientRect(),
      s = Math.min(r.width / 10700, r.height / 6700)
    return { x: r.x + r.width / 2 - 1500 * s, y: r.y + r.height / 2 - 1200 * s }
  })
  const touch = await mobile.context().newCDPSession(mobile)
  try {
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ ...touchPoint, id: 1 }],
    })
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: touchPoint.x + 20, y: touchPoint.y, id: 1 }],
    })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    assert.ok(
      Number(await mobile.locator('[data-ae-field="x"]').inputValue()) > 3500,
      'Native touch drags a signal',
    )
  } finally {
    await touch.detach()
  }
  if (process.env.EDITOR_ARTIFACT_DIR)
    await mobile.screenshot({ path: resolve(process.env.EDITOR_ARTIFACT_DIR, 'arena-editor-mobile.png') })
  await mobile.evaluate(() => window.cleanup())
  assert.deepEqual(errors, [])
  console.log(
    'Arena editor: real WASM validation, motion math, add/edit, save/failure, copy/delete, undo/redo, dragging, test return, unsaved work, import/export, disposal and 320/390px layouts passed.',
  )
} finally {
  await browser?.close()
  await new Promise((accept) => server.close(accept))
}
