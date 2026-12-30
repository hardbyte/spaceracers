import { showTouch } from './controls.js'
import { ClassicSimulation } from './pkg/engine.js'
import { audio } from './audio.js'
import { escapeHTML as esc, icon, time } from './ui.js'

export const courses = [
  {
    id: 'starmap',
    name: 'Starmap',
    skin: 'testmap_skin.png',
    ship: 'spaceship.png',
    heading: -0.75,
    rotation: Math.PI / 2,
  },
  { id: 'aga', name: 'Aga', skin: 'aga.png', ship: 'ferris.png', heading: 2.58, rotation: -Math.PI / 2 },
  {
    id: 'christchurch',
    name: 'Christchurch',
    skin: 'christchurch.png',
    ship: 'jetboat.png',
    heading: -0.35,
    rotation: Math.PI / 2,
  },
]
const asset = (file) => new URL(`./classic-assets/${file}`, import.meta.url).href
const stepMs = 1000 / 60
const mappings = {
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  KeyW: 'thrust',
  ArrowUp: 'thrust',
  KeyS: 'brake',
  ArrowDown: 'brake',
  Space: 'boost',
}

function parseMap(text, course) {
  if (text.length > 65_536 || /<!DOCTYPE/i.test(text)) throw Error('Invalid Classic map')
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  const map = doc.documentElement
  if (map.tagName !== 'map' || map.getAttribute('orientation') !== 'orthogonal')
    throw Error('Invalid Classic map')
  const width = Number(map.getAttribute('width')) * Number(map.getAttribute('tilewidth'))
  const height = Number(map.getAttribute('height')) * Number(map.getAttribute('tileheight'))
  const properties = new Map(
    [...map.querySelectorAll(':scope > properties > property')].map((p) => [
      p.getAttribute('name'),
      p.getAttribute('value'),
    ]),
  )
  if (properties.get('skin') !== course.skin || properties.get('ship') !== course.ship)
    throw Error('Invalid Classic artwork')

  const geometry = {
    width,
    height,
    gravity: Number(properties.get('gravity') ?? 0),
    heading: course.heading,
    walls: [],
  }
  const objects = map.querySelectorAll(':scope > objectgroup > object')
  if (objects.length > 128) throw Error('Too many Classic map objects')
  for (const obj of objects) {
    const polygon = obj.querySelector(':scope > polygon')
    if (!polygon) continue
    const x = Number(obj.getAttribute('x')),
      y = Number(obj.getAttribute('y'))
    const points = (polygon.getAttribute('points') || '')
      .trim()
      .split(/\s+/)
      .map((pair) => {
        const values = pair.split(',').map(Number)
        if (values.length !== 2 || values.some((n) => !Number.isFinite(n)))
          throw Error('Invalid Classic polygon')
        return [x + values[0], y + values[1]]
      })
    const kind = obj.getAttribute('class') || obj.getAttribute('type')
    if (kind === 'start' || kind === 'finish') {
      if (geometry[kind]) throw Error(`Multiple Classic ${kind} zones`)
      geometry[kind] = points
    } else {
      geometry.walls.push(points)
    }
  }
  if (!geometry.start || !geometry.finish) throw Error('Classic map needs start and finish zones')
  return geometry
}

async function loadMap(course, signal) {
  const image = async (file) => {
    const img = new Image()
    img.src = asset(file)
    await img.decode()
    return img
  }
  const [geometry, skin, ship] = await Promise.all([
    fetch(asset(`maps/${course.id}.tmx`), { signal })
      .then((response) => {
        if (!response.ok) throw Error('Missing Classic map')
        return response.text()
      })
      .then((text) => parseMap(text, course)),
    image(course.skin),
    image(course.ship),
  ])
  return { geometry, skin, ship }
}

function path(points) {
  const shape = new Path2D()
  shape.moveTo(...points[0])
  for (const point of points.slice(1)) shape.lineTo(...point)
  shape.closePath()
  return shape
}

function mapRenderer(canvas, { geometry, skin, ship }, course) {
  const ctx = canvas.getContext('2d')
  const { width, height } = geometry
  const walls = geometry.walls.map(path)
  const markers = [
    ['Start', geometry.start, '#62deff'],
    ['Finish', geometry.finish, '#bdf469'],
  ].map(([label, points, color]) => ({
    label,
    shape: path(points),
    color,
    x: points.reduce((s, p) => s + p[0], 0) / points.length,
    y: Math.min(...points.map((p) => p[1])),
  }))

  return (s, power) => {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    const dpr = Math.min(devicePixelRatio || 1, 2)
    const pixelsX = Math.max(1, Math.round(w * dpr)),
      pixelsY = Math.max(1, Math.round(h * dpr))
    if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
      canvas.width = pixelsX
      canvas.height = pixelsY
    }
    if (!w || !h) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#050e20'
    ctx.fillRect(0, 0, w, h)
    const fit = Math.min((w - 18) / width, (h - 18) / height)
    const scale = Math.max(0.01, fit * (w < 560 && h > w ? 1.42 : 1))
    const mapWidth = width * scale,
      mapHeight = height * scale
    const x =
      mapWidth <= w ? (w - mapWidth) * 0.5 : Math.max(w - mapWidth, Math.min(0, w * 0.5 - s.x * scale))
    const y = (h - mapHeight) * 0.5
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(scale, scale)
    ctx.beginPath()
    ctx.rect(0, 0, width, height)
    ctx.clip()
    ctx.drawImage(skin, 0, 0, width, height)
    ctx.fillStyle = '#06102533'
    ctx.strokeStyle = '#adbdfb45'
    ctx.lineWidth = 1 / scale
    for (const wall of walls) {
      ctx.fill(wall)
      ctx.stroke(wall)
    }

    for (const { shape, color, label, x, y } of markers) {
      ctx.fillStyle = `${color}33`
      ctx.strokeStyle = color
      ctx.lineWidth = 2 / scale
      ctx.fill(shape)
      ctx.stroke(shape)
      ctx.textAlign = 'center'
      ctx.font = `700 ${Math.max(10 / scale, s.radius)}px "Barlow Condensed", sans-serif`
      ctx.lineWidth = 3 / scale
      ctx.strokeStyle = '#07142b'
      ctx.strokeText(label.toUpperCase(), x, y - 5 / scale)
      ctx.fillStyle = color
      ctx.fillText(label.toUpperCase(), x, y - 5 / scale)
    }

    ctx.translate(s.x, s.y)
    ctx.rotate(s.angle)
    const length = Math.max(s.radius * 3.15, 14 / scale)
    if (power > 0 || s.boosting) {
      const trail = ctx.createLinearGradient(-length * (s.boosting ? 1.45 : 0.85), 0, 0, 0)
      trail.addColorStop(0, '#65e6ff00')
      trail.addColorStop(1, '#d5ffff')
      ctx.fillStyle = trail
      ctx.beginPath()
      ctx.moveTo(-length * (s.boosting ? 1.45 : 0.85), 0)
      ctx.lineTo(-length * 0.23, -length * 0.105)
      ctx.lineTo(-length * 0.23, length * 0.105)
      ctx.fill()
    }
    ctx.rotate(course.rotation)
    const aspect = ship.naturalWidth / ship.naturalHeight
    const sw = length * Math.min(1, aspect),
      sh = sw / aspect
    ctx.shadowColor = '#e3f9ffc0'
    ctx.shadowBlur = 3 * dpr
    ctx.drawImage(ship, -sw * 0.5, -sh * 0.5, sw, sh)
    ctx.restore()
  }
}

function storedBest(course) {
  try {
    const saved = Number(localStorage.getItem(`space-racers-classic-${course.id}`))
    return Number.isInteger(saved) && saved > 0 && saved <= 0xffffffff ? saved : null
  } catch {
    return null
  }
}

export function startClassic({ root, index, exit }) {
  const course = courses[index] ?? courses[0]
  const cancel = new AbortController()
  const { signal } = cancel
  const keys = new Set(),
    fingers = new Map()
  const touch = showTouch()
  let sim,
    state,
    render,
    frame,
    launched = false,
    last = 0,
    budget = 0
  let best = storedBest(course)
  const control = (id, label, text) =>
    `<button data-classic-control="${id}" aria-label="${label}">${text}</button>`
  root.innerHTML = `<section class="classic-view${touch ? ' classic-touch' : ''}" aria-label="Classic time trial">
    <header class="classic-header">
      <div class="classic-course"><button class="icon-btn" data-classic="back" aria-label="Back to Classic courses">${icon('back')}</button>
      <div><span class="eyebrow">Classic Time Trial</span><h1>${esc(course.name)}</h1></div></div>
      <div class="classic-clock"><span class="eyebrow">Time</span><strong data-classic="time">${time(0)}</strong></div>
      <div class="classic-topright"><div><span class="eyebrow">Personal Best</span><strong data-classic="best">${time(best)}</strong></div>
      <button class="icon-btn" data-classic="reset" aria-label="Restart trial" title="Restart (R)" disabled>${icon('refresh')}</button></div>
    </header>
    <div class="classic-stage" tabindex="-1">
      <canvas aria-label="${esc(course.name)} original map"></canvas>
      <div class="classic-ready" role="status">Loading original map…</div>
      <div class="classic-results" hidden>
        <div class="classic-result-panel" role="dialog" aria-modal="true" aria-labelledby="classic-result-title">
          <div class="classic-award">${icon('trophy')}</div><span class="eyebrow">${esc(course.name)}</span>
          <h2 id="classic-result-title">Trial complete</h2><strong data-classic="result"></strong>
          <button class="btn primary" data-classic="retry">${icon('refresh')} Race again</button>
          <button class="btn" data-classic="back">${icon('back')} Back to courses</button>
        </div>
      </div>
    </div>
    <footer class="classic-footer">
      <div class="classic-keys"><span><kbd>W</kbd> Thrust</span><span><kbd>A</kbd><kbd>D</kbd> Steer</span>
      <span><kbd>S</kbd> Brake</span><span><kbd>Space</kbd> Boost</span><span><kbd>R</kbd> Restart</span></div>
      <div class="classic-controls"><div>${control('left', 'Turn left', icon('left'))}${control('right', 'Turn right', icon('right'))}</div>
      <div>${control('brake', 'Brake', 'Brake')}${control('boost', 'Boost', icon('bolt'))}${control('thrust', 'Thrust', 'Thrust')}</div></div>
      <div class="classic-engine"><span data-classic="gravity"></span><div>
      <span class="eyebrow">Boost</span><div class="classic-energy"><i></i></div></div></div>
    </footer>
  </section>`
  const $ = (selector) => root.querySelector(selector)
  const stage = $('.classic-stage'),
    ready = $('.classic-ready'),
    results = $('.classic-results')
  const clock = $('[data-classic="time"]'),
    reset = $('[data-classic="reset"]'),
    meter = $('.classic-energy i')

  function clearInput() {
    keys.clear()
    fingers.clear()
    root.querySelectorAll('[data-classic-control].held').forEach((button) => button.classList.remove('held'))
  }

  function restart() {
    if (!sim) return
    sim.reset()
    state = JSON.parse(sim.state())
    launched = false
    budget = 0
    clearInput()
    results.hidden = true
    ready.hidden = false
    ready.textContent = touch ? 'Hold Thrust to launch' : 'Press W or ↑ to launch'
    clock.textContent = time(0)
    meter.style.transform = 'scaleX(1)'
    audio.drive(0, 0, false)
    audio.scene('race')
    stage.focus({ preventScroll: true })
  }

  function finish() {
    let title = 'Trial complete'
    if (best == null || state.tick < best) {
      best = state.tick
      title = 'Personal best'
      try {
        localStorage.setItem(`space-racers-classic-${course.id}`, String(best))
      } catch {
        /* Storage is optional. */
      }
      $('[data-classic="best"]').textContent = time(best)
    }
    $('#classic-result-title').textContent = title
    $('[data-classic="result"]').textContent = time(state.tick)
    results.hidden = false
    $('[data-classic="retry"]').focus({ preventScroll: true })
    clearInput()
    audio.drive(0, 0, false)
    audio.scene('results')
    audio.play('finish')
  }

  function loop(now) {
    const active = new Set([...Array.from(keys, (code) => mappings[code]), ...fingers.values()])
    const turn = Number(active.has('right')) - Number(active.has('left'))
    const throttle = Number(active.has('thrust')) - Number(active.has('brake'))
    const boost = active.has('boost')
    if (!launched && !document.hidden && (turn || throttle > 0 || boost)) {
      launched = true
      ready.hidden = true
      audio.play('go')
    }
    if (launched && !state.finished && !document.hidden) {
      budget += last ? Math.min(80, now - last) : stepMs
      for (; budget >= stepMs; budget -= stepMs) sim.step(turn, throttle, boost)
      const wasBoosting = state.boosting
      state = JSON.parse(sim.state())
      if (state.collision) audio.play('crash')
      if (state.boosting && !wasBoosting) audio.play('boost')
      audio.drive(Math.hypot(state.vx, state.vy) * 1.4, throttle, state.boosting)
      clock.textContent = time(state.tick)
      meter.style.transform = `scaleX(${state.energy})`
      if (state.finished) finish()
    }
    last = now
    render(state, state.finished ? 0 : throttle)
    frame = requestAnimationFrame(loop)
  }

  root
    .querySelectorAll('[data-classic="back"]')
    .forEach((button) => button.addEventListener('click', exit, { signal }))
  reset.addEventListener('click', restart, { signal })
  $('[data-classic="retry"]').addEventListener('click', restart, { signal })
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (e.code === 'Escape') {
        e.preventDefault()
        if (!e.repeat) exit()
      } else if (e.code === 'KeyR') {
        e.preventDefault()
        if (!e.repeat) restart()
      } else if (mappings[e.code] && !state?.finished) {
        e.preventDefault()
        keys.add(e.code)
      }
    },
    { signal, capture: true },
  )
  document.addEventListener('keyup', (e) => keys.delete(e.code), { signal })
  window.addEventListener('blur', clearInput, { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      last = 0
      clearInput()
    },
    { signal },
  )
  for (const button of root.querySelectorAll('[data-classic-control]')) {
    button.addEventListener(
      'pointerdown',
      (e) => {
        e.preventDefault()
        audio.unlock()
        button.setPointerCapture(e.pointerId)
        fingers.set(e.pointerId, button.dataset.classicControl)
        button.classList.add('held')
      },
      { signal },
    )
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      button.addEventListener(
        event,
        (e) => {
          fingers.delete(e.pointerId)
          if (![...fingers.values()].includes(button.dataset.classicControl)) button.classList.remove('held')
        },
        { signal },
      )
    }
  }

  loadMap(course, signal)
    .then((map) => {
      if (signal.aborted) return
      sim = new ClassicSimulation(JSON.stringify(map.geometry))
      render = mapRenderer($('canvas'), map, course)
      if (map.geometry.gravity) $('[data-classic="gravity"]').textContent = `Gravity ${map.geometry.gravity}`
      reset.disabled = false
      restart()
      frame = requestAnimationFrame(loop)
    })
    .catch((error) => {
      if (signal.aborted) return
      console.error(error)
      ready.textContent = 'Could not load the Classic course.'
      audio.play('error')
    })

  return () => {
    cancel.abort()
    cancelAnimationFrame(frame)
    sim?.free()
    audio.drive(0, 0, false)
  }
}
