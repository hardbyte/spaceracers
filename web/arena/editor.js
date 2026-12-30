import { validateArena } from '../pkg/engine.js'
import { icon, escapeHTML as esc, toast } from '../ui.js'
import { themes } from '../circuits.js'
import { audio } from '../audio.js'

const clone = (value) => JSON.parse(JSON.stringify(value))
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
// Keep invalid draft values for the validator and inspector, but never use them
// as canvas dimensions, loop limits, stroke sizes or motion parameters.
const previewNumber = (value, min, max, fallback) =>
  typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback
const previewPoint = (point) => point.map((value) => previewNumber(value, -36000, 36000, 0))
function previewWall(wall) {
  return {
    a: previewPoint(wall.a),
    b: previewPoint(wall.b),
    travel: previewPoint(wall.travel),
    radius: previewNumber(wall.radius, 50, 450, 100),
    period: previewNumber(wall.period, 4, 60, 12),
    phase: previewNumber(wall.phase, 0, 1, 0),
  }
}
function previewMap(map) {
  return {
    width: previewNumber(map.width, 6000, 18000, 10000),
    height: previewNumber(map.height, 4000, 12000, 6000),
    seconds: previewNumber(map.seconds, 60, 180, 120),
    theme: map.theme,
    bases: map.bases.map(previewPoint),
    nodes: map.nodes.map((node) => ({
      x: previewNumber(node.x, -36000, 36000, 0),
      y: previewNumber(node.y, -36000, 36000, 0),
      value: previewNumber(node.value, 1, 5, 1),
    })),
    walls: map.walls.map(previewWall),
  }
}
const displayNumber = (value) => {
  if (typeof value !== 'number' || Math.abs(value) >= 1e12) return value ?? ''
  const rounded = Math.round(value * 1000) / 1000
  return rounded === 0 && value !== 0 ? value : rounded
}
const errorText = (error) => String(error?.message || error)
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const midpoint = (wall) => wall.a.map((value, axis) => value / 2 + wall.b[axis] / 2)
const blank = () => ({
  name: 'Untitled arena',
  theme: 0,
  width: 10000,
  height: 6000,
  seconds: 120,
  bases: [
    [800, 3000],
    [9200, 3000],
  ],
  nodes: [
    { x: 3500, y: 1800, value: 2 },
    { x: 6500, y: 4200, value: 2 },
    { x: 5000, y: 3000, value: 5 },
  ],
  walls: [],
})

function segmentDistance(point, a, b) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1]
  const t = clamp(((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1)
  return distance(point, [a[0] + t * dx, a[1] + t * dy])
}

/** Wall positions use the simulation's exact tick / period / phase convention. */
export function wallAt(wall, tick) {
  const safe = previewWall(wall)
  const seconds = typeof tick === 'number' && Number.isFinite(tick) ? (tick / 60) % safe.period : 0
  const wave = Math.sin(Math.PI * 2 * (seconds / safe.period + safe.phase))
  const offset = safe.travel.map((value) => value * wave)
  return { a: safe.a.map((v, i) => v + offset[i]), b: safe.b.map((v, i) => v + offset[i]), offset }
}

export function openArenaEditor({ root, maps = [], presets = [], save, test, exit }) {
  let library = clone(maps),
    draft = blank(),
    baseline = clone(draft),
    savedIndex = -1
  let selection = { type: 'node', index: 0 },
    past = [],
    future = [],
    mergeKey = '',
    mergeAt = 0
  let valid = null,
    validationError = '',
    validationTimer,
    disposed = false,
    testing = false,
    modal = null
  let canvas,
    ctx,
    width = 0,
    height = 0,
    scale = 1,
    frame,
    previousTime = 0
  let previewTime = 0,
    playing = !matchMedia('(prefers-reduced-motion: reduce)').matches
  let view = { x: 5000, y: 3000, zoom: 1 },
    drag = null
  const pointers = new Map(),
    abort = new AbortController()
  const on = (target, name, fn, options = {}) =>
    target.addEventListener(name, fn, { ...options, signal: abort.signal })
  const $ = (selector) => root.querySelector(selector)
  const dirty = () => !equal(draft, baseline)
  const selectedWall = () => (selection.type === 'wall' ? draft.walls[selection.index] : null)

  function remember(key = '') {
    const now = Date.now()
    if (!key || key !== mergeKey || now - mergeAt > 800) {
      past.push(clone(draft))
      if (past.length > 80) past.shift()
    }
    mergeKey = key
    mergeAt = now
    future = []
  }

  function selectionList() {
    return [
      { type: 'base', index: 0 },
      { type: 'base', index: 1 },
      ...draft.nodes.map((_, index) => ({ type: 'node', index })),
      ...draft.walls.map((_, index) => ({ type: 'wall', index })),
    ]
  }

  function label(item) {
    return item.type === 'base'
      ? `Station ${item.index + 1}`
      : item.type === 'node'
        ? `Signal ${String(item.index + 1).padStart(2, '0')}`
        : `Wall ${String(item.index + 1).padStart(2, '0')}`
  }

  function normalizeSelection() {
    if (
      (selection.type === 'node' && !draft.nodes[selection.index]) ||
      (selection.type === 'wall' && !draft.walls[selection.index])
    )
      selection = { type: 'base', index: 0 }
  }

  function check() {
    if (disposed) return
    try {
      const values = [
        ['Field width', draft.width],
        ['Field height', draft.height],
        ['Round duration', draft.seconds],
        ['Atmosphere', draft.theme],
        ...draft.bases.flatMap((base, i) => base.map((value) => [`Station ${i + 1} position`, value])),
        ...draft.nodes.flatMap((node, i) =>
          ['x', 'y', 'value'].map((key) => [`Signal ${i + 1} ${key}`, node[key]]),
        ),
        ...draft.walls.flatMap((wall, i) => [
          ...['radius', 'period', 'phase'].map((key) => [`Wall ${i + 1} ${key}`, wall[key]]),
          ...['a', 'b', 'travel'].flatMap((key) => wall[key].map((value) => [`Wall ${i + 1} ${key}`, value])),
        ]),
      ]
      const invalid = values.find(([, value]) => typeof value !== 'number' || !Number.isFinite(value))
      if (invalid) throw Error(`${invalid[0]} must be a finite number.`)
      valid = JSON.parse(validateArena(JSON.stringify(draft)))
      validationError = ''
    } catch (error) {
      valid = false
      validationError = errorText(error)
    }
    refresh()
    draw()
  }

  function changed(immediate = false) {
    clearTimeout(validationTimer)
    if (immediate) check()
    else {
      valid = null
      validationTimer = setTimeout(check, 130)
    }
    refresh()
    draw()
  }

  function refresh() {
    if (!canvas || disposed || testing) return
    normalizeSelection()
    $('[data-ae-dirty]').textContent =
      `${savedIndex < 0 ? 'NEW ARENA' : 'MY ARENA'}${dirty() ? ' · UNSAVED' : ''}`
    const status = $('[data-ae-status]')
    status.classList.toggle('invalid', valid === false)
    status.innerHTML =
      valid === null
        ? 'Checking arena…'
        : valid
          ? `${icon('check')} Ready for salvage <span>${draft.nodes.length} signals · ${draft.walls.length} walls</span>`
          : `${icon('close')} ${esc(validationError)}`
    for (const action of ['save', 'copy', 'test']) $(`[data-ae-action="${action}"]`).disabled = !valid
    $('[data-ae-action="undo"]').disabled = !past.length
    $('[data-ae-action="redo"]').disabled = !future.length
    $('[data-ae-action="delete-map"]').disabled = savedIndex < 0
    $('[data-ae-action="remove"]').disabled =
      selection.type === 'base' || (selection.type === 'node' && draft.nodes.length <= 3)
    $('[data-ae-action="node"]').disabled = draft.nodes.length >= 30
    for (const action of ['wall', 'asteroid'])
      $(`[data-ae-action="${action}"]`).disabled = draft.walls.length >= 36
    const preview = $('[data-ae-action="motion"]')
    preview.innerHTML = `${icon(playing ? 'pause' : 'play')} ${playing ? 'Live motion' : 'Motion paused'}`
    preview.setAttribute('aria-label', playing ? 'Pause motion preview' : 'Play motion preview')
    refreshPreview()
    const selected = `${selection.type}:${selection.index}`
    const picker = $('[data-ae-object]')
    if (picker && picker.value !== selected) picker.value = selected
    for (const field of root.querySelectorAll('[data-ae-field]')) {
      if (document.activeElement === field) continue
      const value = readField(field.dataset.aeField)
      if (value !== undefined) field.value = displayNumber(value)
    }
  }

  function refreshPreview() {
    const slider = $('[data-ae-time]')
    if (!slider) return
    const duration = previewNumber(draft.seconds, 60, 180, 120)
    previewTime = previewNumber(previewTime, 0, duration, 0)
    slider.max = duration
    if (document.activeElement !== slider) slider.value = previewTime
    $('[data-ae-clock]').textContent = `${previewTime.toFixed(1)} s`
  }

  const numeric = (key, caption, min, max, step = 20) =>
    `<label>${caption}<input type="number" data-ae-field="${key}" min="${min}" max="${max}" step="${step}" aria-label="${caption}"></label>`

  function inspector() {
    normalizeSelection()
    const item = selection
    const { width: fieldWidth, height: fieldHeight } = previewMap(draft)
    let fields
    if (item.type === 'wall') {
      fields = `<p>Drag A / B to shape the capsule. Drag T to set its travel. Drag the body to move the whole wall.</p>
        <h3>Endpoints <small>METRES</small></h3><div class="ae-fields">${numeric('a.0', 'A · X', 0, fieldWidth)}${numeric('a.1', 'A · Y', 0, fieldHeight)}${numeric('b.0', 'B · X', 0, fieldWidth)}${numeric('b.1', 'B · Y', 0, fieldHeight)}</div>
        <div class="ae-fields ae-radius">${numeric('radius', 'Radius', 50, 450, 10)}<button class="ae-small" data-ae-action="round">${icon('refresh')} Make round</button></div>
        <h3>Motion <small>SINE WAVE</small></h3><div class="ae-fields">${numeric('travel.0', 'Travel · X', -fieldWidth, fieldWidth)}${numeric('travel.1', 'Travel · Y', -fieldHeight, fieldHeight)}${numeric('period', 'Period · s', 4, 60, 0.5)}${numeric('phase', 'Phase · cycles', 0, 1, 0.05)}</div>
        <p class="ae-motion-note">Travel is the distance from rest to each peak. Phase shifts when the wall reaches that peak.</p>`
    } else {
      fields = `<p>${item.type === 'base' ? 'Ships launch here and bank their cargo inside the station ring.' : 'Ships collect one core here. Signals recharge after 14 seconds.'}</p>
        <div class="ae-fields">${numeric('x', 'X position', 0, fieldWidth)}${numeric('y', 'Y position', 0, fieldHeight)}</div>
        ${item.type === 'node' ? `<div class="ae-fields ae-value">${numeric('value', 'Core value', 1, 5, 1)}<span>POINTS PER DELIVERY</span></div>` : '<div class="ae-station-note">360 m delivery radius</div>'}`
    }
    return `<div class="ae-section-title"><h2>Selected object</h2><span class="ae-selection-dot ${item.type}"></span></div>
      <label class="ae-label" for="ae-object">Object</label><select id="ae-object" data-ae-object>${selectionList()
        .map(
          (s) =>
            `<option value="${s.type}:${s.index}" ${s.type === item.type && s.index === item.index ? 'selected' : ''}>${label(s)}</option>`,
        )
        .join('')}</select>
      ${fields}<button class="ae-small ae-remove" data-ae-action="remove">${icon('trash')} Remove ${item.type === 'wall' ? 'wall' : item.type === 'node' ? 'signal' : 'station'}</button>`
  }

  function renderInspector() {
    $('[data-ae-inspector]').innerHTML = inspector()
    refresh()
  }

  function render() {
    if (disposed) return
    root.innerHTML = `<section class="arena-editor" aria-label="Arena editor">
      <header class="ae-header"><button class="icon-btn ae-back" data-ae-action="back" aria-label="Back to arenas">${icon('back')}</button>
        <div><span class="ae-kicker">BUILD THE BATTLEFIELD</span><h1>Arena editor<span>.</span></h1></div><span data-ae-dirty></span>
        <button class="btn primary ae-test" data-ae-action="test">${icon('play')} Test arena</button></header>
      <div class="ae-workspace"><section class="ae-map" aria-label="Arena blueprint">
        <div class="ae-map-top"><span>${icon('globe')} SALVAGE BLUEPRINT</span><div class="ae-tools"><button class="icon-btn" data-ae-action="undo" aria-label="Undo" title="Undo (⌘/Ctrl Z)">${icon('undo')}</button><button class="icon-btn" data-ae-action="redo" aria-label="Redo" title="Redo (⌘/Ctrl Shift Z)">${icon('redo')}</button><i></i><button class="icon-btn" data-ae-action="zoom-out" aria-label="Zoom out">${icon('minus')}</button><button class="icon-btn" data-ae-action="zoom-in" aria-label="Zoom in">${icon('plus')}</button><button class="icon-btn" data-ae-action="fit" aria-label="Fit arena">${icon('full')}</button></div></div>
        <div class="ae-canvas-wrap"><canvas tabindex="0" aria-label="Arena map. Drag stations, signals and wall handles. Arrow keys nudge the selected object."></canvas><div class="ae-map-key"><span><i class="base"></i> STATIONS</span><span><i class="node"></i> SIGNALS</span><span><i class="wall"></i> WALLS</span><span>DRAG TO EDIT · SCROLL TO ZOOM</span></div></div>
        <div class="ae-add-tools"><button class="ae-small" data-ae-action="node">${icon('plus')} Signal</button><button class="ae-small" data-ae-action="wall">${icon('plus')} Barrier</button><button class="ae-small" data-ae-action="asteroid">${icon('plus')} Asteroid</button><span>Double-click empty space to add a signal</span></div>
        <div class="ae-preview"><button class="ae-small" data-ae-action="motion"></button><button class="icon-btn" data-ae-action="rewind" aria-label="Reset preview time">${icon('refresh')}</button><input type="range" min="0" max="${draft.seconds}" step="0.1" value="${previewTime}" data-ae-time aria-label="Motion preview time"><output data-ae-clock></output></div>
        <div class="ae-status" data-ae-status role="status" aria-live="polite"></div>
      </section><aside class="ae-panel" aria-label="Arena settings">
        <section class="ae-section ae-library"><div class="ae-section-title"><h2>Your arenas</h2><span>${library.length} SAVED</span></div>
          <label class="ae-label" for="ae-library">Saved arena</label><div class="ae-inline"><select id="ae-library" data-ae-library><option value="draft">${savedIndex < 0 ? 'New arena' : 'Choose an arena'}</option>${library.map((map, index) => `<option value="${index}" ${index === savedIndex ? 'selected' : ''}>${esc(map.name)}</option>`).join('')}</select><button class="icon-btn" data-ae-action="new" aria-label="New blank arena" title="New blank arena">${icon('plus')}</button></div>
          ${presets.length ? `<details class="ae-presets"><summary>Copy a preset ${icon('copy')}</summary><div>${presets.map((map, index) => `<button data-ae-preset="${index}"><i style="background:${themes[map.theme]?.color || '#ff6925'}"></i>${esc(map.name)}${icon('right')}</button>`).join('')}</div></details>` : ''}
        </section>
        <section class="ae-section"><h2>Arena details</h2><label class="ae-label" for="ae-name">Name</label><input id="ae-name" type="text" data-ae-field="name" maxlength="28" value="${esc(draft.name)}" autocomplete="off" spellcheck="false">
          <div class="ae-fields ae-map-size">${numeric('width', 'Field width', 6000, 18000, 200)}${numeric('height', 'Field height', 4000, 12000, 200)}</div>
          <div class="ae-fields"><label>Atmosphere<select data-ae-field="theme" aria-label="Atmosphere">${themes.map((theme, i) => `<option value="${i}">${theme.name}</option>`).join('')}</select></label>${numeric('seconds', 'Round · seconds', 60, 180, 10)}</div>
        </section><section class="ae-section ae-inspector" data-ae-inspector>${inspector()}</section>
        <section class="ae-section ae-save"><button class="btn primary" data-ae-action="save">${icon('save')} Save arena</button><div><button class="ae-small" data-ae-action="copy">${icon('copy')} Save a copy</button><button class="icon-btn ae-danger" data-ae-action="delete-map" aria-label="Delete saved arena" title="Delete saved arena">${icon('trash')}</button></div></section>
        <div class="ae-files"><button class="ae-small" data-ae-action="import">${icon('download')} Import JSON</button><button class="ae-small" data-ae-action="export">${icon('upload')} Export JSON</button></div><input class="ae-file" type="file" data-ae-import accept=".json,application/json">
      </aside></div><div class="ae-modal-host"></div></section>`
    canvas = $('canvas')
    ctx = canvas.getContext('2d')
    width = height = 0
    observer.disconnect()
    observer.observe(canvas)
    check()
    resize()
    renderModal()
  }

  function readField(key) {
    if (['name', 'theme', 'width', 'height', 'seconds'].includes(key)) return draft[key]
    if (selection.type === 'base') return draft.bases[selection.index][key === 'x' ? 0 : 1]
    if (selection.type === 'node') return draft.nodes[selection.index][key]
    const [field, axis] = key.split('.')
    return axis === undefined ? selectedWall()[field] : selectedWall()[field][Number(axis)]
  }

  function writeField(key, value) {
    if (['name', 'theme', 'width', 'height', 'seconds'].includes(key)) {
      draft[key] = value
      return
    }
    if (selection.type === 'base') draft.bases[selection.index][key === 'x' ? 0 : 1] = value
    else if (selection.type === 'node') draft.nodes[selection.index][key] = value
    else {
      const [field, axis] = key.split('.')
      if (axis === undefined) selectedWall()[field] = value
      else selectedWall()[field][Number(axis)] = value
    }
  }

  function resize() {
    if (!canvas || testing || disposed) return
    const rect = canvas.getBoundingClientRect(),
      dpi = Math.min(devicePixelRatio || 1, 2)
    width = rect.width
    height = rect.height
    canvas.width = Math.round(width * dpi)
    canvas.height = Math.round(height * dpi)
    ctx.setTransform(dpi, 0, 0, dpi, 0, 0)
    draw()
  }
  function screen(p) {
    return [(p[0] - view.x) * scale + width / 2, (p[1] - view.y) * scale + height / 2]
  }
  function world(p) {
    return [(p[0] - width / 2) / scale + view.x, (p[1] - height / 2) / scale + view.y]
  }
  function point(event) {
    const rect = canvas.getBoundingClientRect()
    return [event.clientX - rect.left, event.clientY - rect.top]
  }
  function viewScale(map = previewMap(draft)) {
    return Math.max(0.000001, Math.min(width / (map.width + 700), height / (map.height + 700)) * view.zoom)
  }

  function draw() {
    if (!ctx || !width || !height || disposed || testing) return
    const map = previewMap(draft)
    scale = viewScale(map)
    const c = ctx,
      theme = themes[draft.theme] || themes[0],
      tick = Math.floor(previewTime * 60)
    c.clearRect(0, 0, width, height)
    const [left, top] = screen([0, 0]),
      [right, bottom] = screen([map.width, map.height])
    c.fillStyle = '#10274888'
    c.fillRect(left, top, right - left, bottom - top)
    c.strokeStyle = '#b7cff20b'
    c.lineWidth = 1
    for (let x = 0; x <= map.width; x += 500) {
      const p = screen([x, 0])
      c.beginPath()
      c.moveTo(p[0], top)
      c.lineTo(p[0], bottom)
      c.stroke()
    }
    for (let y = 0; y <= map.height; y += 500) {
      const p = screen([0, y])
      c.beginPath()
      c.moveTo(left, p[1])
      c.lineTo(right, p[1])
      c.stroke()
    }
    c.setLineDash([5, 7])
    c.strokeStyle = '#a9c7ed55'
    c.strokeRect(left, top, right - left, bottom - top)
    c.setLineDash([])
    const line = (a, b, color, thickness, dash = []) => {
      const p = screen(a),
        q = screen(b)
      c.beginPath()
      c.moveTo(...p)
      c.lineTo(...q)
      c.strokeStyle = color
      c.lineWidth = thickness
      c.lineCap = 'round'
      c.setLineDash(dash)
      c.stroke()
      c.setLineDash([])
    }
    const circle = (p, r, fill, stroke) => {
      const [x, y] = screen(p)
      c.beginPath()
      c.arc(x, y, Math.max(0.5, r), 0, Math.PI * 2)
      if (fill) {
        c.fillStyle = fill
        c.fill()
      }
      if (stroke) {
        c.strokeStyle = stroke
        c.lineWidth = 1.5
        c.stroke()
      }
    }
    const text = (p, value, color, size = 10, dy = 0) => {
      const [x, y] = screen(p)
      c.fillStyle = color
      c.font = `700 ${size}px Barlow, sans-serif`
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(value, x, y + dy)
    }
    map.walls.forEach((wall, index) => {
      const active = selection.type === 'wall' && selection.index === index
      const position = wallAt(wall, tick),
        center = midpoint(wall),
        travel = wall.travel
      if (active || travel.some((v) => v !== 0)) {
        line(
          center.map((v, i) => v - travel[i]),
          center.map((v, i) => v + travel[i]),
          active ? '#a8bfe06b' : '#91a9d32e',
          1,
          [4, 6],
        )
        if (active) line(wall.a, wall.b, '#c4d7ef35', Math.max(2, wall.radius * 2 * scale))
      }
      line(position.a, position.b, active ? '#ff965d' : '#a9bed4', Math.max(3, wall.radius * 2 * scale + 3))
      line(position.a, position.b, active ? '#664b4a' : '#314765', Math.max(1, wall.radius * 2 * scale))
      if (active) {
        if (distance(wall.a, wall.b) > 1)
          for (const [key, p] of [
            ['A', position.a],
            ['B', position.b],
          ]) {
            circle(p, 8, '#0b1b33', '#ffc68b')
            text(p, key, '#ffcf9c', 9)
          }
        const tip = center.map((v, i) => v + travel[i])
        const handle = [tip[0] + 28 / scale, tip[1] - 24 / scale]
        line(center, tip, '#d1ef75aa', 1.5, [4, 4])
        line(tip, handle, '#d1ef7555', 1)
        circle(handle, 8, '#263c27', '#d3f179')
        text(handle, 'T', '#e1f9a6', 9)
      }
    })
    map.bases.forEach((base, index) => {
      const active = selection.type === 'base' && selection.index === index,
        color = index ? '#b9ec5f' : '#48d7f6'
      circle(base, 360 * scale, `${color}12`, `${color}88`)
      circle(base, active ? 18 : 14, '#0a1a30', active ? '#ff9d6b' : color)
      const [x, y] = screen(base)
      c.save()
      c.translate(x, y)
      c.strokeStyle = color
      c.lineWidth = 2
      c.beginPath()
      c.moveTo(0, -8)
      c.lineTo(8, 6)
      c.lineTo(0, 3)
      c.lineTo(-8, 6)
      c.closePath()
      c.stroke()
      c.restore()
      text(base, `STATION ${index + 1}`, color, 9, 27)
    })
    map.nodes.forEach((node, index) => {
      const active = selection.type === 'node' && selection.index === index,
        p = [node.x, node.y]
      if (active) circle(p, 22, '#ff69251f', '#ff9d6b')
      circle(p, 150 * scale, `${theme.color}15`, `${theme.color}55`)
      circle(p, 12, '#12253d', '#ffe0a6')
      text(p, String(node.value), '#ffe0a6', 11)
      text(p, String(index + 1).padStart(2, '0'), '#a3bad7', 8, 23)
    })
  }

  function fit() {
    const map = previewMap(draft)
    view = { x: map.width / 2, y: map.height / 2, zoom: 1 }
    draw()
  }
  function load(map, index = -1, remix = false) {
    draft = clone(map)
    if (remix) draft.name = `${draft.name.slice(0, 22)} remix`
    baseline = clone(draft)
    savedIndex = index
    selection = { type: 'node', index: 0 }
    past = []
    future = []
    mergeKey = ''
    previewTime = 0
    render()
    fit()
  }
  function renderModal() {
    const host = $('.ae-modal-host')
    if (!host) return
    host.innerHTML = modal
      ? `<div class="ae-shade"><section class="ae-dialog" role="dialog" aria-modal="true" aria-labelledby="ae-dialog-title"><span class="ae-kicker">ARENA WORKSHOP</span><h2 id="ae-dialog-title">${esc(modal.title)}</h2><p>${esc(modal.text)}</p><div><button class="btn" data-ae-action="cancel">Keep editing</button><button class="btn ${modal.danger ? 'ae-delete-btn' : 'primary'}" data-ae-action="confirm">${esc(modal.label)}</button></div>${modal.save ? '<button class="ae-dialog-save" data-ae-action="save-continue">Save changes and continue</button>' : ''}</section></div>`
      : ''
    if (modal) host.querySelector('[data-ae-action="cancel"]').focus()
  }
  function ask(options) {
    modal = options
    renderModal()
  }
  function request(action) {
    if (!dirty()) return action()
    check()
    ask({
      title: 'Unsaved changes',
      text: 'Your latest arena changes have not been saved. Keep editing, save them, or leave this draft behind.',
      label: 'Discard changes',
      danger: true,
      save: Boolean(valid),
      run: action,
    })
  }
  function persist(asCopy = false) {
    check()
    if (!valid) {
      toast(validationError)
      audio.play('error')
      return false
    }
    const map = clone(valid),
      next = clone(library)
    if (asCopy) {
      const base = map.name.replace(/ copy(?: \d+)?$/, '').slice(0, 19)
      map.name = `${base} copy`
      let n = 2
      while (library.some((m) => m.name === map.name)) map.name = `${base} copy ${n++}`
    }
    const index = asCopy || savedIndex < 0 ? next.length : savedIndex
    next[index] = map
    try {
      if (save(next) === false) {
        toast('Could not save. Your draft is still here.')
        return false
      }
    } catch (error) {
      toast(`Could not save: ${errorText(error)}`)
      return false
    }
    library = next
    draft = clone(map)
    baseline = clone(map)
    savedIndex = index
    render()
    toast(asCopy ? 'A new copy is in your arenas.' : 'Arena saved.')
    audio.play('save')
    return true
  }

  function placement() {
    const map = previewMap(draft)
    let best = [map.width / 2, map.height / 2],
      clearance = -Infinity
    for (const x of [0.2, 0.35, 0.5, 0.65, 0.8])
      for (const y of [0.2, 0.35, 0.5, 0.65, 0.8]) {
        const p = [map.width * x, map.height * y]
        const nearest = Math.min(
          ...map.nodes.map((n) => distance(p, [n.x, n.y]) - 400),
          ...map.bases.map((b) => distance(p, b) - 700),
          ...map.walls.map((w) => segmentDistance(p, w.a, w.b) - w.radius - Math.hypot(...w.travel)),
        )
        if (nearest > clearance) {
          best = p
          clearance = nearest
        }
      }
    return best.map(Math.round)
  }
  function add(type, at) {
    if (type === 'node' ? draft.nodes.length >= 30 : draft.walls.length >= 36) return
    remember()
    const p = at || placement()
    if (type === 'node') {
      draft.nodes.push({
        x: Math.round(clamp(p[0], 200, draft.width - 200)),
        y: Math.round(clamp(p[1], 200, draft.height - 200)),
        value: 2,
      })
      selection = { type, index: draft.nodes.length - 1 }
    } else {
      draft.walls.push({
        a: [p[0], p[1] - (type === 'wall' ? 400 : 0)],
        b: [p[0], p[1] + (type === 'wall' ? 400 : 0)],
        radius: type === 'wall' ? 100 : 220,
        travel: [0, 0],
        period: 12,
        phase: 0,
      })
      selection = { type: 'wall', index: draft.walls.length - 1 }
    }
    renderInspector()
    changed(true)
    audio.play('move')
  }
  function remove() {
    if (selection.type === 'base' || (selection.type === 'node' && draft.nodes.length <= 3)) return
    remember()
    draft[selection.type === 'node' ? 'nodes' : 'walls'].splice(selection.index, 1)
    selection.index = Math.max(0, selection.index - 1)
    normalizeSelection()
    renderInspector()
    changed(true)
  }
  function shiftSelected(delta) {
    if (selection.type === 'base')
      draft.bases[selection.index] = draft.bases[selection.index].map((n, i) =>
        clamp(n + delta[i], 0, i ? draft.height : draft.width),
      )
    else if (selection.type === 'node') {
      const n = draft.nodes[selection.index]
      n.x = clamp(n.x + delta[0], 0, draft.width)
      n.y = clamp(n.y + delta[1], 0, draft.height)
    } else {
      const w = selectedWall()
      for (const p of [w.a, w.b])
        for (const i of [0, 1]) p[i] = clamp(p[i] + delta[i], 0, i ? draft.height : draft.width)
    }
  }

  const actions = {
    back: () => request(exit),
    new: () => request(() => load(blank())),
    save: () => persist(),
    copy: () => persist(true),
    'delete-map': () => {
      if (savedIndex < 0) return
      ask({
        title: 'Delete this arena?',
        text: `“${library[savedIndex].name}” and its unsaved edits will be removed from your arenas.`,
        label: 'Delete arena',
        danger: true,
        run: () => {
          const next = library.filter((_, i) => i !== savedIndex)
          try {
            if (save(next) === false) return toast('Could not delete. Your saved arena is still here.')
          } catch (error) {
            return toast(errorText(error))
          }
          library = next
          load(blank())
          toast('Arena deleted.')
        },
      })
    },
    undo: () => {
      if (!past.length) return
      future.push(clone(draft))
      draft = past.pop()
      mergeKey = ''
      renderInspector()
      changed(true)
    },
    redo: () => {
      if (!future.length) return
      past.push(clone(draft))
      draft = future.pop()
      mergeKey = ''
      renderInspector()
      changed(true)
    },
    node: () => add('node'),
    wall: () => add('wall'),
    asteroid: () => add('asteroid'),
    remove,
    round: () => {
      if (!selectedWall()) return
      remember()
      const center = midpoint(selectedWall())
      selectedWall().a = [...center]
      selectedWall().b = [...center]
      changed(true)
    },
    fit,
    'zoom-in': () => {
      view.zoom = clamp(view.zoom * 1.25, 0.55, 8)
      draw()
    },
    'zoom-out': () => {
      view.zoom = clamp(view.zoom / 1.25, 0.55, 8)
      draw()
    },
    motion: () => {
      playing = !playing
      previousTime = 0
      refresh()
      draw()
    },
    rewind: () => {
      previewTime = 0
      previousTime = 0
      refresh()
      draw()
    },
    import: () => $('[data-ae-import]').click(),
    export: () => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(draft, null, 2) + '\n'], { type: 'application/json' }),
      )
      const a = document.createElement('a')
      a.href = url
      a.download = `${
        draft.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'arena'
      }.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    },
    test: () => {
      check()
      if (!valid) return
      testing = true
      clearTimeout(validationTimer)
      previousTime = 0
      try {
        test(clone(valid), () => {
          if (disposed) return
          testing = false
          render()
        })
      } catch (error) {
        testing = false
        render()
        toast(errorText(error))
      }
    },
    cancel: () => {
      modal = null
      renderModal()
    },
    confirm: () => {
      const fn = modal?.run
      modal = null
      renderModal()
      fn?.()
    },
    'save-continue': () => {
      const fn = modal?.run
      if (persist()) {
        modal = null
        renderModal()
        fn?.()
      }
    },
  }

  on(root, 'click', (event) => {
    if (disposed || testing) return
    const button = event.target.closest('[data-ae-action],[data-ae-preset]')
    if (!button || button.disabled || !root.contains(button)) return
    const action = button.dataset.aeAction
    if (modal && !['cancel', 'confirm', 'save-continue'].includes(action)) return
    if (button.hasAttribute('data-ae-preset'))
      request(() => load(presets[Number(button.dataset.aePreset)], -1, true))
    else actions[action]?.()
  })
  on(root, 'input', (event) => {
    if (disposed || testing || modal) return
    if (event.target.hasAttribute('data-ae-time')) {
      previewTime = previewNumber(
        Number(event.target.value),
        0,
        previewNumber(draft.seconds, 60, 180, 120),
        0,
      )
      playing = false
      previousTime = 0
      refresh()
      draw()
      return
    }
    const key = event.target.dataset.aeField
    if (!key) return
    const parsed = Number(event.target.value)
    const value =
      key === 'name'
        ? event.target.value
        : event.target.value === '' || !Number.isFinite(parsed)
          ? null
          : parsed
    remember(`${selection.type}:${selection.index}:${key}`)
    writeField(key, value)
    previewTime = Math.min(previewTime, previewNumber(draft.seconds, 60, 180, 120))
    changed()
  })
  on(root, 'change', async (event) => {
    if (disposed || testing || modal) return
    if (event.target.hasAttribute('data-ae-field')) {
      mergeKey = ''
      if (['width', 'height'].includes(event.target.dataset.aeField)) {
        renderInspector()
        fit()
      }
      changed(true)
    }
    if (event.target.hasAttribute('data-ae-object')) {
      const [type, index] = event.target.value.split(':')
      selection = { type, index: Number(index) }
      renderInspector()
      draw()
    }
    if (event.target.hasAttribute('data-ae-library')) {
      const index = event.target.value
      event.target.value = savedIndex < 0 ? 'draft' : savedIndex
      if (index !== 'draft') request(() => load(library[Number(index)], Number(index)))
    }
    if (!event.target.hasAttribute('data-ae-import')) return
    const file = event.target.files[0]
    event.target.value = ''
    if (!file) return
    if (file.size > 100000) return toast('Choose an arena JSON file smaller than 100 KB.')
    try {
      const raw = JSON.parse(await file.text())
      const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
      const map = record(raw) && Object.hasOwn(raw, 'arena') ? raw.arena : raw
      if (!record(map)) throw Error('This file is not an arena definition.')
      const pair = (p) =>
        Array.isArray(p) &&
        p.length === 2 &&
        p.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 36000)
      if (
        !map ||
        typeof map.name !== 'string' ||
        !map.name.trim() ||
        [...map.name].length > 28 ||
        !Number.isInteger(map.theme) ||
        map.theme < 0 ||
        map.theme > 3 ||
        !Number.isFinite(map.width) ||
        map.width < 6000 ||
        map.width > 18000 ||
        !Number.isFinite(map.height) ||
        map.height < 4000 ||
        map.height > 12000 ||
        !Number.isInteger(map.seconds) ||
        map.seconds < 60 ||
        map.seconds > 180 ||
        !Array.isArray(map.bases) ||
        map.bases.length !== 2 ||
        !map.bases.every(pair) ||
        !Array.isArray(map.nodes) ||
        map.nodes.length < 3 ||
        map.nodes.length > 30 ||
        !map.nodes.every(
          (n) => n && pair([n.x, n.y]) && Number.isInteger(n.value) && n.value >= 1 && n.value <= 5,
        ) ||
        !Array.isArray(map.walls) ||
        map.walls.length > 36 ||
        !map.walls.every(
          (w) =>
            w &&
            pair(w.a) &&
            pair(w.b) &&
            pair(w.travel) &&
            Number.isFinite(w.radius) &&
            w.radius >= 50 &&
            w.radius <= 450 &&
            Number.isFinite(w.period) &&
            w.period >= 4 &&
            w.period <= 60 &&
            Number.isFinite(w.phase) &&
            w.phase >= 0 &&
            w.phase <= 1,
        )
      )
        throw Error(
          'This file is not an arena definition. Check its dimensions, stations, signals and walls.',
        )
      const imported = {
        name: map.name,
        theme: map.theme,
        width: map.width,
        height: map.height,
        seconds: map.seconds,
        bases: map.bases,
        nodes: map.nodes.map((n) => ({ x: n.x, y: n.y, value: n.value })),
        walls: map.walls.map((w) => ({
          a: w.a,
          b: w.b,
          radius: w.radius,
          travel: w.travel,
          period: w.period,
          phase: w.phase,
        })),
      }
      if (!disposed)
        request(() => {
          load(imported)
          baseline = null
          refresh()
          toast(
            valid
              ? 'Arena imported. Save it to your collection.'
              : 'Arena imported for repair. Adjust its objects before testing.',
          )
        })
    } catch (error) {
      if (!disposed)
        toast(error instanceof SyntaxError ? 'This file is not valid arena JSON.' : errorText(error))
    }
  })
  on(root, 'focusout', (event) => {
    const key = event.target.dataset.aeField
    if (key && key !== 'name') event.target.value = displayNumber(readField(key))
  })

  on(root, 'pointerdown', (event) => {
    if (event.target !== canvas || event.button > 0 || disposed || testing || modal) return
    event.preventDefault()
    canvas.focus({ preventScroll: true })
    canvas.setPointerCapture(event.pointerId)
    const p = point(event)
    pointers.set(event.pointerId, p)
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      drag = { type: 'pinch', length: distance(a, b), zoom: view.zoom }
      return
    }
    const map = previewMap(draft)
    const q = world(p),
      hit = event.pointerType === 'touch' ? 28 : 20,
      selected = selection.type === 'wall' ? map.walls[selection.index] : null
    let target
    if (selected) {
      const position = wallAt(selected, Math.floor(previewTime * 60)),
        tip = midpoint(selected).map((v, i) => v + selected.travel[i])
      const handle = [tip[0] + 28 / scale, tip[1] - 24 / scale]
      const handles = [
        ['travel', handle],
        ...(distance(selected.a, selected.b) > 1
          ? [
              ['a', position.a],
              ['b', position.b],
            ]
          : []),
      ]
      for (const [part, location] of handles)
        if (!target && distance(p, screen(location)) < hit)
          target = { ...selection, part, offset: position.offset }
    }
    if (!target)
      map.nodes.forEach((n, index) => {
        if (!target && distance(p, screen([n.x, n.y])) < hit) target = { type: 'node', index }
      })
    if (!target)
      map.bases.forEach((base, index) => {
        if (!target && distance(p, screen(base)) < hit) target = { type: 'base', index }
      })
    if (!target)
      for (let index = map.walls.length - 1; index >= 0; index--) {
        const w = map.walls[index],
          position = wallAt(w, Math.floor(previewTime * 60))
        if (segmentDistance(q, position.a, position.b) < w.radius + hit / scale) {
          target = { type: 'wall', index, part: 'body' }
          break
        }
      }
    if (!target) {
      drag = { type: 'pan', point: p, view: { ...view } }
      return
    }
    selection = { type: target.type, index: target.index }
    playing = false
    previousTime = 0
    drag = { type: 'object', target, before: clone(draft), start: q, moved: false }
    renderInspector()
    draw()
  })
  on(root, 'pointermove', (event) => {
    if (!drag || !pointers.has(event.pointerId) || testing) return
    const p = point(event)
    pointers.set(event.pointerId, p)
    if (drag.type === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      view.zoom = clamp((drag.zoom * distance(a, b)) / Math.max(1, drag.length), 0.55, 8)
      draw()
      return
    }
    if (drag.type === 'pan') {
      view.x = previewNumber(drag.view.x - (p[0] - drag.point[0]) / scale, -36000, 54000, 0)
      view.y = previewNumber(drag.view.y - (p[1] - drag.point[1]) / scale, -36000, 54000, 0)
      draw()
      return
    }
    if (drag.type !== 'object') return
    const q = world(p),
      delta = q.map((v, i) => v - drag.start[i])
    if (!drag.moved && Math.hypot(...delta) < 2 / scale) return
    if (!drag.moved) {
      past.push(drag.before)
      if (past.length > 80) past.shift()
      future = []
      mergeKey = ''
      drag.moved = true
    }
    const { type, index, part } = drag.target
    if (type === 'node') {
      const node = drag.before.nodes[index]
      draft.nodes[index].x = Math.round(clamp(node.x + delta[0], 0, draft.width))
      draft.nodes[index].y = Math.round(clamp(node.y + delta[1], 0, draft.height))
    } else if (type === 'base')
      draft.bases[index] = drag.before.bases[index].map((v, i) =>
        Math.round(clamp(v + delta[i], 0, i ? draft.height : draft.width)),
      )
    else {
      const wall = draft.walls[index],
        original = drag.before.walls[index]
      if (part === 'body')
        for (const key of ['a', 'b'])
          wall[key] = original[key].map((v, i) =>
            Math.round(clamp(v + delta[i], 0, i ? draft.height : draft.width)),
          )
      else if (part === 'travel') wall.travel = original.travel.map((v, i) => Math.round(v + delta[i]))
      else
        wall[part] = original[part].map((v, i) =>
          Math.round(clamp(v + delta[i], 0, i ? draft.height : draft.width)),
        )
    }
    changed()
  })
  function release(event) {
    pointers.delete(event.pointerId)
    if (!pointers.size) {
      const moved = drag?.moved
      drag = null
      if (moved) changed(true)
    } else if (drag?.type === 'pinch') drag = null
  }
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) on(root, event, release)
  on(root, 'dblclick', (event) => {
    if (event.target !== canvas || modal || testing || drag) return
    const p = point(event),
      q = world(p),
      map = previewMap(draft)
    if (
      map.nodes.some((n) => distance(p, screen([n.x, n.y])) < 28) ||
      map.bases.some((b) => distance(p, screen(b)) < 28) ||
      map.walls.some((w) => {
        const position = wallAt(w, Math.floor(previewTime * 60))
        return segmentDistance(q, position.a, position.b) < w.radius + 15 / scale
      })
    )
      return
    add('node', q)
  })
  on(
    root,
    'wheel',
    (event) => {
      if (event.target !== canvas || modal || testing) return
      event.preventDefault()
      const p = point(event),
        before = world(p)
      view.zoom = previewNumber(view.zoom * Math.exp(-event.deltaY * 0.0015), 0.55, 8, 1)
      scale = viewScale()
      const after = world(p)
      view.x = previewNumber(view.x + before[0] - after[0], -36000, 54000, 0)
      view.y = previewNumber(view.y + before[1] - after[1], -36000, 54000, 0)
      draw()
    },
    { passive: false },
  )
  on(
    document,
    'keydown',
    (event) => {
      if (disposed || testing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (modal) {
          modal = null
          renderModal()
        } else actions.back()
        return
      }
      if (modal) {
        if (event.key === 'Tab') {
          const buttons = [...root.querySelectorAll('.ae-dialog button')],
            index = buttons.indexOf(document.activeElement)
          if (event.shiftKey && index <= 0) {
            event.preventDefault()
            buttons.at(-1)?.focus()
          } else if (!event.shiftKey && index === buttons.length - 1) {
            event.preventDefault()
            buttons[0]?.focus()
          }
        }
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        persist()
        return
      }
      if (/INPUT|SELECT|TEXTAREA/.test(event.target.tagName)) return
      if (event.metaKey || event.ctrlKey) {
        const key = event.key.toLowerCase()
        if (key === 'z' || key === 'y') {
          event.preventDefault()
          actions[key === 'y' || event.shiftKey ? 'redo' : 'undo']()
        }
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        remove()
        return
      }
      const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
      if (moves[event.key]) {
        event.preventDefault()
        remember(`nudge:${selection.type}:${selection.index}`)
        shiftSelected(moves[event.key].map((n) => n * (event.shiftKey ? 100 : 20)))
        changed()
      }
    },
    { capture: true },
  )
  on(window, 'beforeunload', (event) => {
    if (dirty()) {
      event.preventDefault()
      event.returnValue = ''
    }
  })
  function animate(now) {
    if (disposed) return
    if (!testing && !document.hidden && !modal && playing) {
      if (previousTime)
        previewTime =
          (previewTime + Math.min(100, now - previousTime) / 1000) %
          previewNumber(draft.seconds, 60, 180, 120)
      draw()
      refreshPreview()
    }
    previousTime = testing || document.hidden || modal ? 0 : now
    frame = requestAnimationFrame(animate)
  }
  const observer = new ResizeObserver(resize)
  render()
  fit()
  frame = requestAnimationFrame(animate)
  return () => {
    disposed = true
    abort.abort()
    observer.disconnect()
    cancelAnimationFrame(frame)
    clearTimeout(validationTimer)
    pointers.clear()
    drag = null
  }
}
