import { sample, validate } from './pkg/engine.js'
import { icon, escapeHTML, toast } from './ui.js'
import { circuits, themes } from './circuits.js'
import { audio } from './audio.js'
import { drawGates, gatesAt } from './gates.js'

const copy = (value) => JSON.parse(JSON.stringify(value))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const bound = (n, min, max) => Math.max(min, Math.min(max, n))
const starter = () => ({
  name: 'Untitled circuit',
  theme: 0,
  width: 300,
  laps: 3,
  boosts: [2, 6],
  points: [
    [3000, 4400],
    [1600, 4200],
    [900, 3000],
    [1500, 1700],
    [3000, 1200],
    [4500, 1700],
    [5100, 3000],
    [4400, 4200],
  ],
})
const message = (error) => String(error?.message || error).replace(/^Error:\s*/, '')

// The engine intentionally rejects invalid geometry. Keep a curve preview while
// editing a crossing or tight bend, with the Rust validator gating save/race.
function preview(points) {
  if (points.length < 5) return []
  const result = [],
    n = points.length
  for (let i = 0; i < n; i++) {
    const p = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]]
    for (let j = 0; j < 24; j++) {
      const t = j / 24
      result.push(
        [0, 1].map((axis) => {
          const [a, b, c, d] = p.map((point) => point[axis])
          return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * b - 3 * c + d - a)))
        }),
      )
    }
  }
  return result
}

export function openEditor({ root, tracks = [], save, exit, test, initial }) {
  let library = copy(tracks)
  let savedIndex = initial ? library.findIndex((track) => same(track, initial)) : -1
  let draft = copy(initial || starter())
  if (initial && savedIndex < 0) draft.name = `${draft.name.slice(0, 57)} remix`
  let baseline = copy(draft)
  let selected = 0
  let past = [],
    future = []
  let disposed = false,
    testing = false,
    modal = null,
    validationTimer = null
  let valid = null,
    error = '',
    samples = [],
    length = 0
  let canvas,
    context,
    drag = null
  let gateFrame = null
  let view = { x: 3000, y: 3000, zoom: 1 },
    width = 0,
    height = 0,
    scale = 1
  let lastEdit = '',
    lastEditAt = 0
  const pointers = new Map()
  const events = new AbortController()
  const on = (target, event, handler, options = {}) =>
    target.addEventListener(event, handler, { ...options, signal: events.signal })
  const dirty = () => !same(draft, baseline)
  const status = () => root.querySelector('[data-status]')
  const field = (name) => root.querySelector(`[data-field="${name}"]`)

  function remember(key = '') {
    const now = Date.now()
    if (!key || key !== lastEdit || now - lastEditAt > 850) {
      past.push(copy(draft))
      if (past.length > 80) past.shift()
    }
    future = []
    lastEdit = key
    lastEditAt = now
  }

  function update(geometry = true, immediate = false) {
    if (disposed || testing) return
    if (geometry) {
      if (drag?.type === 'node' && drag.moved) samples = preview(draft.points)
      else
        try {
          samples = JSON.parse(sample(JSON.stringify(draft)))
        } catch {
          samples = preview(draft.points)
        }
      if (!Array.isArray(samples)) samples = []
    }
    clearTimeout(validationTimer)
    if (immediate) check()
    else {
      valid = null
      if (status()) status().textContent = 'Checking circuit…'
      validationTimer = setTimeout(check, 130)
    }
    refresh()
    draw()
  }

  function check() {
    if (disposed) return
    try {
      valid = JSON.parse(validate(JSON.stringify(draft)))
      error = ''
    } catch (cause) {
      valid = false
      error = message(cause)
    }
    length = samples.reduce((sum, p, i) => {
      const next = samples[(i + 1) % samples.length]
      return sum + Math.hypot(next[0] - p[0], next[1] - p[1])
    }, 0)
    refresh()
    draw()
  }

  function refresh() {
    if (!canvas || disposed || testing) return
    const n = draft.points.length
    selected = bound(selected, 0, Math.max(0, n - 1))
    const p = draft.points[selected]
    root.querySelector('[data-dirty]').textContent =
      `${savedIndex < 0 ? 'NEW CIRCUIT' : 'MY CIRCUIT'}${dirty() ? ' · UNSAVED' : ''}`
    const state = status()
    if (state) {
      state.classList.toggle('invalid', valid === false)
      state.innerHTML =
        valid === null
          ? 'Checking circuit…'
          : valid
            ? `${icon('check')} Ready to race <span>${(length / 1000).toFixed(1)} km · ${n} nodes</span>`
            : `${icon('close')} ${escapeHTML(error)}`
    }
    root.querySelector('[data-node-title]').textContent = `Node ${selected + 1} of ${n}`
    root.querySelector('[data-node-note]').textContent =
      selected === 0 ? 'Start / finish line' : 'Drag on the map or enter coordinates'
    for (const axis of ['x', 'y']) {
      const el = field(axis)
      if (el && document.activeElement !== el) el.value = Math.round(p[axis === 'x' ? 0 : 1])
    }
    root.querySelector('[data-action="remove"]').disabled = n <= 5
    root.querySelector('[data-action="add"]').disabled = n >= 40
    const hasGate = draft.gates?.includes(selected) ?? false
    root.querySelector('[data-action="start"]').disabled = selected === 0 || hasGate
    const boost = root.querySelector('[data-action="boost"]')
    const hasBoost = draft.boosts.includes(selected)
    boost.disabled = hasGate
    const gate = root.querySelector('[data-action="gate"]')
    gate.disabled = selected === 0 || hasBoost
    gate.classList.toggle('active', hasGate)
    gate.setAttribute('aria-pressed', hasGate)
    gate.title =
      selected === 0
        ? 'Move the start first'
        : hasBoost
          ? 'Remove the boost pad first'
          : 'Slides across the track every six seconds'
    gate.innerHTML = icon('move') + (hasGate ? ' Gate on' : ' Add gate')
    boost.classList.toggle('active', hasBoost)
    boost.setAttribute('aria-pressed', hasBoost)
    boost.innerHTML = `${icon('bolt')} ${hasBoost ? 'Boost pad on' : 'Add boost pad'}`
    root.querySelector('[data-action="undo"]').disabled = !past.length
    root.querySelector('[data-action="redo"]').disabled = !future.length
    root.querySelector('[data-action="test"]').disabled = !valid
    root.querySelector('[data-action="save"]').disabled = !valid
    root.querySelector('[data-action="copy"]').disabled = !valid
    root.querySelector('[data-action="delete"]').disabled = savedIndex < 0
    root.querySelector('[data-width-label]').textContent = `${Math.round(draft.width)} m`
    root.querySelector('[data-theme-swatch]').style.background = themes[draft.theme]?.color || '#ff6925'
  }

  function render() {
    if (disposed) return
    root.innerHTML = `<section class="editor" aria-label="Track editor">
      <header class="editor-header">
        <button class="icon-btn editor-back" data-action="back" aria-label="Back to home">${icon('back')}</button>
        <div><h1>Track editor</h1></div>
        <span class="editor-save-state" data-dirty></span>
        <button class="btn primary editor-test" data-action="test">${icon('play')} <span>Test drive</span></button>
      </header>
      <div class="editor-workspace">
        <section class="editor-map" aria-label="Circuit canvas">
          <div class="editor-map-top"><span>${icon('track')} CIRCUIT BLUEPRINT</span><div class="editor-tool-row">
            <button class="icon-btn" data-action="undo" aria-label="Undo" title="Undo (⌘/Ctrl Z)">${icon('undo')}</button>
            <button class="icon-btn" data-action="redo" aria-label="Redo" title="Redo (⌘/Ctrl Shift Z)">${icon('redo')}</button>
            <i></i><button class="icon-btn" data-action="zoom-out" aria-label="Zoom out">${icon('minus')}</button>
            <button class="icon-btn" data-action="zoom-in" aria-label="Zoom in">${icon('plus')}</button>
            <button class="icon-btn" data-action="fit" aria-label="Fit circuit" title="Fit circuit">${icon('full')}</button>
          </div></div>
          <div class="editor-canvas-wrap"><canvas tabindex="0" aria-label="Circuit map. Drag numbered nodes to shape your track. Use arrow keys to move the selected node."></canvas>
            <div class="editor-map-key"><span><b class="editor-key-start"></b> START</span><span><b class="editor-key-boost"></b> BOOST</span><span><b class="editor-key-gate"></b> GATE</span><span>6000 × 6000 M</span></div>
          </div>
          <div class="editor-map-bottom"><div class="editor-tool-row"><button class="editor-small-btn" data-action="add">${icon('plus')} Add node</button><button class="editor-small-btn" data-action="remove">${icon('minus')} Remove</button></div><span>Drag nodes · scroll to zoom · drag space to pan</span></div>
          <div class="editor-status" data-status role="status" aria-live="polite"></div>
        </section>
        <aside class="editor-panel" aria-label="Circuit settings">
          <section class="editor-panel-section editor-library"><div class="editor-section-title"><h2>Track library</h2><span>${library.length} SAVED</span></div>
            <label class="editor-label" for="editor-library">My circuits</label>
            <div class="editor-inline"><select id="editor-library" data-library><option value="draft">${savedIndex < 0 ? 'New circuit' : 'Choose a circuit'}</option>${library.map((t, i) => `<option value="${i}" ${i === savedIndex ? 'selected' : ''}>${escapeHTML(t.name)}</option>`).join('')}</select><button class="icon-btn" data-action="new" title="New blank circuit" aria-label="New blank circuit">${icon('plus')}</button></div>
            <details class="editor-templates"><summary>Start from a built-in circuit ${icon('copy')}</summary><div>${circuits.map((t, i) => `<button data-template="${i}"><span style="--swatch:${themes[t.theme].color}"></span>${escapeHTML(t.name)}${icon('right')}</button>`).join('')}</div></details>
          </section>
          <section class="editor-panel-section"><h2>Circuit details</h2>
            <label class="editor-label" for="editor-name">Name</label><input id="editor-name" data-field="name" type="text" maxlength="64" value="${escapeHTML(draft.name)}" autocomplete="off" spellcheck="false">
            <div class="editor-form-pair"><div><label class="editor-label" for="editor-theme">Atmosphere</label><div class="editor-theme-select"><i data-theme-swatch></i><select id="editor-theme" data-field="theme">${themes.map((theme, i) => `<option value="${i}" ${draft.theme === i ? 'selected' : ''}>${theme.name}</option>`).join('')}</select></div></div><div><label class="editor-label" for="editor-laps">Laps</label><select id="editor-laps" data-field="laps">${[1, 2, 3, 4, 5].map((n) => `<option ${draft.laps === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>
            <label class="editor-label editor-range-label" for="editor-width">Track width <strong data-width-label></strong></label><input id="editor-width" data-field="width" type="range" min="140" max="440" step="10" value="${draft.width}"><div class="editor-range-ends"><span>TECHNICAL</span><span>FLAT OUT</span></div>
          </section>
          <section class="editor-panel-section editor-node"><div class="editor-section-title"><h2 data-node-title></h2><span class="editor-node-dot"></span></div><p data-node-note></p>
            <div class="editor-form-pair"><label class="editor-coordinate">X <input aria-label="Selected node X coordinate" data-field="x" type="number" min="0" max="6000" step="20"></label><label class="editor-coordinate">Y <input aria-label="Selected node Y coordinate" data-field="y" type="number" min="0" max="6000" step="20"></label></div>
            <div class="editor-node-actions"><button class="editor-small-btn" data-action="start">${icon('flag')} Set start</button><button class="editor-small-btn" data-action="boost" aria-pressed="false"></button><button class="editor-small-btn" data-action="gate" aria-pressed="false"></button></div>
          </section>
          <section class="editor-panel-section editor-save-actions"><button class="btn primary" data-action="save">${icon('save')} Save circuit</button><div><button class="editor-small-btn" data-action="copy">${icon('copy')} Save a copy</button><button class="icon-btn editor-danger" data-action="delete" aria-label="Delete saved circuit" title="Delete saved circuit">${icon('trash')}</button></div></section>
          <div class="editor-file-actions"><button class="editor-small-btn" data-action="import">${icon('download')} Import JSON</button><button class="editor-small-btn" data-action="export">${icon('upload')} Export JSON</button></div><input class="editor-file" data-import type="file" accept=".json,application/json">
        </aside>
      </div><div class="editor-modal-host"></div>
    </section>`
    canvas = root.querySelector('canvas')
    context = canvas.getContext('2d')
    observer.disconnect()
    observer.observe(canvas)
    update(true, true)
    resize()
    renderModal()
  }

  function resize() {
    if (!canvas || disposed || testing) return
    const rect = canvas.getBoundingClientRect()
    width = rect.width
    height = rect.height
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    draw()
  }

  function screen(p) {
    return [(p[0] - view.x) * scale + width / 2, (p[1] - view.y) * scale + height / 2]
  }
  function world(x, y) {
    return [(x - width / 2) / scale + view.x, (y - height / 2) / scale + view.y]
  }
  function position(event) {
    const r = canvas.getBoundingClientRect()
    return [event.clientX - r.left, event.clientY - r.top]
  }

  function draw() {
    if (!context || !width || !height || disposed || testing) return
    if (gateFrame != null) {
      cancelAnimationFrame(gateFrame)
      gateFrame = null
    }
    const c = context
    scale = (Math.min(width, height) / 6600) * view.zoom
    c.clearRect(0, 0, width, height)
    const theme = themes[draft.theme] || themes[0]
    const path = (points) => {
      c.beginPath()
      points.forEach((p, i) => {
        const [x, y] = screen(p)
        if (i) c.lineTo(x, y)
        else c.moveTo(x, y)
      })
      c.closePath()
    }
    const [x0, y0] = screen([0, 0]),
      [x1, y1] = screen([6000, 6000])
    c.fillStyle = '#0e2346a8'
    c.fillRect(x0, y0, x1 - x0, y1 - y0)
    c.strokeStyle = '#91b8e10a'
    c.lineWidth = 1
    for (let v = 0; v <= 6000; v += 250) {
      const [x, y] = screen([v, v])
      c.beginPath()
      c.moveTo(x, y0)
      c.lineTo(x, y1)
      c.moveTo(x0, y)
      c.lineTo(x1, y)
      c.stroke()
    }
    c.strokeStyle = '#aac8ed2b'
    c.setLineDash([5, 7])
    c.strokeRect(x0, y0, x1 - x0, y1 - y0)
    c.setLineDash([])
    if (samples.length) {
      path(samples)
      c.lineJoin = c.lineCap = 'round'
      c.strokeStyle = '#020b20aa'
      c.lineWidth = (draft.width + 150) * scale
      c.stroke()
      c.strokeStyle = valid === false ? '#e7756577' : `${theme.color}aa`
      c.lineWidth = (draft.width + 34) * scale
      c.stroke()
      c.strokeStyle = '#243d60'
      c.lineWidth = draft.width * scale
      c.stroke()
      c.strokeStyle = '#b2c7e134'
      c.lineWidth = 1
      c.setLineDash([9, 12])
      c.stroke()
      c.setLineDash([])
      draft.boosts.forEach((index) => {
        const p = draft.points[index],
          ahead = samples[(index * 24 + 2) % samples.length]
        if (!p || !ahead) return
        const [x, y] = screen(p)
        c.save()
        c.translate(x, y)
        c.rotate(Math.atan2(ahead[1] - p[1], ahead[0] - p[0]))
        c.strokeStyle = '#bbed55'
        c.lineWidth = 2.5
        for (let i = -1; i <= 1; i++) {
          c.beginPath()
          c.moveTo(i * 6 - 4, -draft.width * scale * 0.23)
          c.lineTo(i * 6 + 2, 0)
          c.lineTo(i * 6 - 4, draft.width * scale * 0.23)
          c.stroke()
        }
        c.restore()
      })
      if (valid && draft.gates?.length) {
        c.save()
        c.translate(...screen([0, 0]))
        c.scale(scale, scale)
        drawGates(c, gatesAt(valid, performance.now() * 0.06))
        c.restore()
        gateFrame = requestAnimationFrame(draw)
      }
      const start = draft.points[0],
        ahead = samples[2]
      if (ahead) {
        const [x, y] = screen(start)
        c.save()
        c.translate(x, y)
        c.rotate(Math.atan2(ahead[1] - start[1], ahead[0] - start[0]))
        const band = (draft.width * scale) / 6
        for (let row = 0; row < 6; row++)
          for (let col = 0; col < 2; col++) {
            c.fillStyle = (row + col) % 2 ? '#fff9ec' : '#09152a'
            c.fillRect(col * 5 - 5, (row - 3) * band, 5, band + 0.5)
          }
        c.restore()
      }
    }
    path(draft.points)
    c.lineWidth = 1
    c.strokeStyle = '#c5d8ed33'
    c.setLineDash([3, 6])
    c.stroke()
    c.setLineDash([])
    draft.points.forEach((p, i) => {
      const [x, y] = screen(p),
        active = i === selected
      if (active) {
        c.beginPath()
        c.arc(x, y, 18, 0, Math.PI * 2)
        c.fillStyle = '#ff69252b'
        c.fill()
        c.strokeStyle = '#ff8a55'
        c.lineWidth = 1
        c.stroke()
      }
      c.beginPath()
      c.arc(x, y, active ? 11 : 9, 0, Math.PI * 2)
      c.fillStyle = active ? '#ff7033' : i === 0 ? '#fff9ec' : '#102341'
      c.fill()
      c.strokeStyle = active ? '#ffac73' : i === 0 ? '#fff9ec' : '#a3bddc'
      c.lineWidth = 1.5
      c.stroke()
      c.fillStyle = active || i === 0 ? '#09152b' : '#d6e4f5'
      c.font = '700 10px Barlow, sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(i === 0 ? 'S' : String(i + 1), x, y + 0.5)
    })
  }

  function fit() {
    const xs = draft.points.map((p) => p[0]),
      ys = draft.points.map((p) => p[1])
    const minX = Math.min(...xs),
      maxX = Math.max(...xs),
      minY = Math.min(...ys),
      maxY = Math.max(...ys)
    view = {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      zoom: bound(
        6000 / Math.max(maxX - minX + draft.width * 2 + 600, maxY - minY + draft.width * 2 + 600),
        0.65,
        4,
      ),
    }
    draw()
  }

  function load(track, index = -1, remix = false) {
    draft = copy(track)
    savedIndex = index
    if (remix) draft.name = `${draft.name.slice(0, 57)} remix`
    baseline = copy(draft)
    past = []
    future = []
    selected = 0
    lastEdit = ''
    render()
    fit()
  }

  function ask(options) {
    modal = options
    renderModal()
  }
  function renderModal() {
    const host = root.querySelector('.editor-modal-host')
    if (!host) return
    host.innerHTML = modal
      ? `<div class="editor-modal-shade"><section class="editor-dialog" role="dialog" aria-modal="true" aria-labelledby="editor-dialog-title"><span class="editor-kicker">CIRCUIT WORKSHOP</span><h2 id="editor-dialog-title">${escapeHTML(modal.title)}</h2><p>${escapeHTML(modal.text)}</p><div><button class="btn" data-action="modal-cancel">Keep editing</button><button class="btn ${modal.danger ? 'editor-delete-btn' : 'primary'}" data-action="modal-confirm">${escapeHTML(modal.label)}</button></div>${modal.save ? '<button class="editor-dialog-save" data-action="modal-save">Save changes and continue</button>' : ''}</section></div>`
      : ''
    if (modal) host.querySelector('[data-action="modal-cancel"]').focus()
  }

  function request(action) {
    if (!dirty()) return action()
    check()
    ask({
      title: 'Unsaved changes',
      text: 'Your latest changes have not been saved. Keep editing, save them, or leave this draft behind.',
      label: 'Discard changes',
      danger: true,
      save: Boolean(valid),
      run: action,
    })
  }

  function persist(asCopy = false) {
    check()
    if (!valid) {
      audio.play('error')
      toast(error)
      return false
    }
    const canonical = copy(valid)
    if (asCopy) {
      const base = canonical.name.replace(/ copy(?: \d+)?$/, '').slice(0, 54)
      canonical.name = `${base} copy`
      let suffix = 2
      while (library.some((t) => t.name === canonical.name)) canonical.name = `${base} copy ${suffix++}`
    }
    const next = copy(library)
    const index = asCopy || savedIndex < 0 ? next.length : savedIndex
    next[index] = canonical
    try {
      if (save(next) === false) {
        toast('Could not save. Your draft is still here.')
        audio.play('error')
        return false
      }
    } catch (cause) {
      toast(`Could not save: ${message(cause)}`)
      audio.play('error')
      return false
    }
    library = next
    savedIndex = index
    draft = copy(canonical)
    baseline = copy(canonical)
    render()
    audio.play('save')
    toast(asCopy ? 'A new copy is in your garage.' : 'Circuit saved to your garage.')
    return true
  }

  function removeNode() {
    if (draft.points.length <= 5) return
    remember()
    draft.points.splice(selected, 1)
    draft.boosts = draft.boosts.filter((i) => i !== selected).map((i) => (i > selected ? i - 1 : i))
    if (draft.gates)
      draft.gates = draft.gates
        .filter((i) => i !== selected)
        .map((i) => (i > selected ? i - 1 : i))
        .filter((i) => i !== 0)
    selected = Math.min(selected, draft.points.length - 1)
    update(true, true)
  }

  function addNode(point, after = selected) {
    if (draft.points.length >= 40) {
      toast('A circuit can have up to 40 nodes.')
      return
    }
    const next = draft.points[(after + 1) % draft.points.length]
    const p = point || samples[after * 24 + 12] || draft.points[after].map((v, i) => (v + next[i]) / 2)
    remember()
    draft.points.splice(
      after + 1,
      0,
      p.map((v) => Math.round(bound(v, 0, 6000))),
    )
    draft.boosts = draft.boosts.map((i) => (i > after ? i + 1 : i))
    if (draft.gates) draft.gates = draft.gates.map((i) => (i > after ? i + 1 : i))
    selected = after + 1
    update(true, true)
    audio.play('move')
  }

  const actions = {
    back: () => request(exit),
    new: () => request(() => load(starter())),
    save: () => persist(),
    copy: () => persist(true),
    delete: () => {
      if (savedIndex < 0) return
      ask({
        title: 'Delete this circuit?',
        text: `“${library[savedIndex].name}” will be removed from your garage, including any unsaved edits.`,
        label: 'Delete circuit',
        danger: true,
        run: () => {
          const next = library.filter((_, i) => i !== savedIndex)
          try {
            if (save(next) === false) return toast('Could not delete. Your circuit is still saved.')
          } catch (cause) {
            return toast(`Could not delete: ${message(cause)}`)
          }
          library = next
          load(starter())
          toast('Circuit deleted.')
          audio.play('back')
        },
      })
    },
    undo: () => {
      if (!past.length) return
      future.push(copy(draft))
      draft = past.pop()
      lastEdit = ''
      syncFields()
      update(true, true)
    },
    redo: () => {
      if (!future.length) return
      past.push(copy(draft))
      draft = future.pop()
      lastEdit = ''
      syncFields()
      update(true, true)
    },
    add: () => addNode(),
    remove: removeNode,
    start: () => {
      if (!selected || draft.gates?.includes(selected)) return
      remember()
      const n = draft.points.length,
        shift = selected
      draft.points = [...draft.points.slice(shift), ...draft.points.slice(0, shift)]
      draft.boosts = draft.boosts.map((i) => (i - shift + n) % n)
      if (draft.gates) draft.gates = draft.gates.map((i) => (i - shift + n) % n)
      selected = 0
      update(true, true)
    },
    gate: () => {
      if (!selected || draft.boosts.includes(selected)) return
      remember()
      const gates = draft.gates || []
      draft.gates = gates.includes(selected)
        ? gates.filter((i) => i !== selected)
        : [...gates, selected].sort((a, b) => a - b)
      if (!draft.gates.length) delete draft.gates
      update(false, true)
      audio.play('move')
    },
    boost: () => {
      remember()
      draft.boosts = draft.boosts.includes(selected)
        ? draft.boosts.filter((i) => i !== selected)
        : [...draft.boosts, selected].sort((a, b) => a - b)
      update(false, true)
      audio.play('move')
    },
    fit,
    'zoom-in': () => {
      view.zoom = bound(view.zoom * 1.25, 0.65, 7)
      draw()
    },
    'zoom-out': () => {
      view.zoom = bound(view.zoom / 1.25, 0.65, 7)
      draw()
    },
    import: () => root.querySelector('[data-import]').click(),
    export: () => {
      const blob = new Blob([JSON.stringify(draft, null, 2) + '\n'], { type: 'application/json' })
      const url = URL.createObjectURL(blob),
        link = document.createElement('a')
      link.href = url
      link.download = `${
        draft.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'circuit'
      }.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      toast('Circuit JSON exported.')
    },
    test: () => {
      check()
      if (!valid) return
      testing = true
      clearTimeout(validationTimer)
      audio.play('select')
      try {
        test(copy(valid), () => {
          if (disposed) return
          testing = false
          render()
          root.querySelector('canvas')?.focus({ preventScroll: true })
        })
      } catch (cause) {
        testing = false
        render()
        toast(`Could not start test drive: ${message(cause)}`)
      }
    },
    'modal-cancel': () => {
      modal = null
      renderModal()
    },
    'modal-confirm': () => {
      const action = modal?.run
      modal = null
      renderModal()
      action?.()
    },
    'modal-save': () => {
      const action = modal?.run
      if (persist()) {
        modal = null
        renderModal()
        action?.()
      }
    },
  }

  function syncFields() {
    for (const key of ['name', 'theme', 'laps', 'width']) if (field(key)) field(key).value = draft[key]
  }

  on(root, 'click', (event) => {
    if (testing || disposed) return
    const button = event.target.closest('[data-action], [data-template]')
    if (!button || !root.contains(button) || button.disabled) return
    if (modal && !button.dataset.action?.startsWith('modal-')) return
    if (button.hasAttribute('data-template'))
      request(() => load(circuits[Number(button.dataset.template)], -1, true))
    else actions[button.dataset.action]?.()
  })

  on(root, 'input', (event) => {
    const key = event.target.dataset.field
    if (!key || disposed || testing || modal) return
    let value = key === 'name' ? event.target.value : Number(event.target.value)
    if (key !== 'name' && (event.target.value === '' || !Number.isFinite(value))) return
    if (key === 'x' || key === 'y') value = bound(value, 0, 6000)
    remember(key)
    if (key === 'x' || key === 'y') draft.points[selected][key === 'x' ? 0 : 1] = value
    else draft[key] = value
    update(key === 'x' || key === 'y', key === 'theme' || key === 'laps')
  })

  on(root, 'change', async (event) => {
    if (disposed || testing) return
    if (event.target.hasAttribute('data-library')) {
      const value = event.target.value
      event.target.value = savedIndex < 0 ? 'draft' : String(savedIndex)
      if (value !== 'draft') request(() => load(library[Number(value)], Number(value)))
    }
    if (event.target.hasAttribute('data-field')) {
      lastEdit = ''
      check()
      refresh()
    }
    if (!event.target.hasAttribute('data-import')) return
    const file = event.target.files[0]
    event.target.value = ''
    if (!file) return
    if (file.size > 100000) return toast('Choose a circuit JSON file smaller than 100 KB.')
    try {
      const parsed = JSON.parse(await file.text())
      const t = parsed.track || parsed
      if (
        !t ||
        typeof t.name !== 'string' ||
        !t.name.trim() ||
        [...t.name].length > 64 ||
        !Array.isArray(t.points) ||
        t.points.length < 1 ||
        t.points.length > 40 ||
        !t.points.every(
          (p) =>
            Array.isArray(p) &&
            p.length === 2 &&
            p.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 6000),
        ) ||
        !Number.isInteger(t.theme) ||
        t.theme < 0 ||
        t.theme > 3 ||
        !Number.isFinite(t.width) ||
        t.width < 140 ||
        t.width > 440 ||
        !Number.isInteger(t.laps) ||
        t.laps < 1 ||
        t.laps > 5 ||
        !Array.isArray(t.boosts) ||
        !t.boosts.every((n) => Number.isInteger(n) && n >= 0 && n < t.points.length) ||
        new Set(t.boosts).size !== t.boosts.length
      )
        throw Error(
          'This file is not a valid circuit definition. Check its name, points, width, laps and boosts.',
        )
      const imported = {
        name: t.name,
        theme: t.theme,
        width: t.width,
        laps: t.laps,
        points: t.points,
        boosts: t.boosts,
      }
      if (t.gates !== undefined) {
        if (
          !Array.isArray(t.gates) ||
          !t.gates.every(
            (i) => Number.isInteger(i) && i > 0 && i < t.points.length && !t.boosts.includes(i),
          ) ||
          new Set(t.gates).size !== t.gates.length
        )
          throw Error('Place each gate at a different node away from the start and boost pads.')
        imported.gates = t.gates
      }
      if (disposed) return
      request(() => {
        load(imported)
        baseline = null
        refresh()
        toast(
          valid
            ? 'Circuit imported. Save it to add it to your garage.'
            : 'Circuit imported for repair. Adjust the highlighted layout before racing.',
        )
      })
    } catch (cause) {
      if (!disposed) {
        audio.play('error')
        toast(message(cause))
      }
    }
  })

  on(root, 'focusout', (event) => {
    const key = event.target.dataset.field
    if (key === 'x' || key === 'y')
      event.target.value = Math.round(draft.points[selected][key === 'x' ? 0 : 1])
  })

  on(root, 'pointerdown', (event) => {
    if (event.target !== canvas || modal || testing || event.button > 0) return
    event.preventDefault()
    canvas.focus({ preventScroll: true })
    canvas.setPointerCapture(event.pointerId)
    const p = position(event)
    pointers.set(event.pointerId, p)
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      drag = { type: 'pinch', distance: Math.hypot(a[0] - b[0], a[1] - b[1]), zoom: view.zoom }
      return
    }
    let nearest = -1,
      distance = event.pointerType === 'touch' ? 30 : 22
    draft.points.forEach((node, i) => {
      const q = screen(node),
        d = Math.hypot(q[0] - p[0], q[1] - p[1])
      if (d < distance) {
        nearest = i
        distance = d
      }
    })
    if (nearest >= 0) {
      selected = nearest
      drag = {
        type: 'node',
        before: copy(draft),
        moved: false,
        offset: world(...p).map((v, i) => draft.points[selected][i] - v),
      }
      refresh()
      draw()
    } else drag = { type: 'pan', point: p, view: { ...view } }
  })

  on(root, 'pointermove', (event) => {
    if (!pointers.has(event.pointerId) || !drag || testing) return
    const p = position(event)
    pointers.set(event.pointerId, p)
    if (drag.type === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      view.zoom = bound(
        (drag.zoom * Math.hypot(a[0] - b[0], a[1] - b[1])) / Math.max(1, drag.distance),
        0.65,
        7,
      )
      draw()
      return
    }
    if (drag.type === 'pan') {
      view.x = bound(drag.view.x - (p[0] - drag.point[0]) / scale, 0, 6000)
      view.y = bound(drag.view.y - (p[1] - drag.point[1]) / scale, 0, 6000)
      draw()
      return
    }
    if (drag.type !== 'node') return
    const q = world(...p).map((v, i) => Math.round(bound(v + drag.offset[i], 0, 6000)))
    if (same(q, draft.points[selected])) return
    if (!drag.moved) {
      past.push(drag.before)
      if (past.length > 80) past.shift()
      future = []
      lastEdit = ''
      drag.moved = true
    }
    draft.points[selected] = q
    update()
  })

  function endPointer(event) {
    pointers.delete(event.pointerId)
    if (!pointers.size) {
      const changed = drag?.type === 'node' && drag.moved
      drag = null
      if (changed) update(true, true)
    } else if (drag?.type === 'pinch') drag = null
  }
  on(root, 'pointerup', endPointer)
  on(root, 'pointercancel', endPointer)
  on(root, 'lostpointercapture', endPointer)
  on(root, 'dblclick', (event) => {
    if (event.target !== canvas || modal || testing) return
    const p = position(event)
    if (
      draft.points.some((node) => {
        const q = screen(node)
        return Math.hypot(q[0] - p[0], q[1] - p[1]) < 25
      })
    )
      return
    const q = world(...p)
    let nearest = 0,
      distance = Infinity
    samples.forEach((s, i) => {
      const d = Math.hypot(s[0] - q[0], s[1] - q[1])
      if (d < distance) {
        distance = d
        nearest = Math.floor(i / 24)
      }
    })
    addNode(q, nearest)
  })
  on(
    root,
    'wheel',
    (event) => {
      if (event.target !== canvas || modal || testing) return
      event.preventDefault()
      const p = position(event),
        before = world(...p)
      view.zoom = bound(view.zoom * Math.exp(-event.deltaY * 0.0015), 0.65, 7)
      scale = (Math.min(width, height) / 6600) * view.zoom
      const after = world(...p)
      view.x += before[0] - after[0]
      view.y += before[1] - after[1]
      draw()
    },
    { passive: false },
  )

  on(document, 'keydown', (event) => {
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
        const focusable = [...root.querySelectorAll('.editor-dialog button')]
        const i = focusable.indexOf(document.activeElement)
        if (event.shiftKey && i <= 0) {
          event.preventDefault()
          focusable.at(-1)?.focus()
        } else if (!event.shiftKey && i === focusable.length - 1) {
          event.preventDefault()
          focusable[0]?.focus()
        }
      }
      return
    }
    const editing = /INPUT|SELECT|TEXTAREA/.test(event.target.tagName)
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      persist()
      return
    }
    if (editing) return
    if (event.metaKey || event.ctrlKey) {
      const k = event.key.toLowerCase()
      if (k === 'z' || k === 'y') {
        event.preventDefault()
        actions[k === 'y' || event.shiftKey ? 'redo' : 'undo']()
      }
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      removeNode()
      return
    }
    const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    if (offsets[event.key]) {
      event.preventDefault()
      remember('nudge')
      draft.points[selected] = draft.points[selected].map((n, i) =>
        bound(n + offsets[event.key][i] * (event.shiftKey ? 100 : 20), 0, 6000),
      )
      update()
    }
  })
  on(window, 'beforeunload', (event) => {
    if (dirty()) {
      event.preventDefault()
      event.returnValue = ''
    }
  })
  const observer = new ResizeObserver(resize)
  render()
  fit()
  return () => {
    disposed = true
    events.abort()
    observer.disconnect()
    clearTimeout(validationTimer)
    cancelAnimationFrame(gateFrame)
    pointers.clear()
    drag = null
  }
}
