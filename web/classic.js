import { controls, showTouch, touchPad } from './controls.js'
import { profile } from './storage.js'
import { classicMap, ClassicSimulation } from './pkg/engine.js'
import { angleDelta, clamp } from './graphics.js'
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
  {
    id: 'aga',
    name: 'Aga',
    skin: 'aga.png',
    ship: 'ferris.png',
    vehicle: 'Ferris',
    heading: 2.58,
    rotation: -Math.PI / 2,
  },
  {
    id: 'christchurch',
    name: 'Christchurch',
    skin: 'christchurch.png',
    ship: 'jetboat.png',
    vehicle: 'Jetboat',
    heading: -0.35,
    rotation: Math.PI / 2,
  },
  {
    id: 'sydney',
    name: 'Sydney Harbour',
    retreat: true,
    description: 'Leave Botany Bay, round the coast and fly through the Heads into Sydney Harbour.',
    skin: 'sydney.svg',
    ship: 'spaceship.png',
    heading: -1.95,
    rotation: Math.PI / 2,
  },
  {
    id: 'swish',
    name: 'Swish',
    retreat: true,
    description: 'The winding space course from the NICTA winter retreat. Follow the bends to the star.',
    skin: 'testmap_skin.png',
    ship: 'spaceship.png',
    heading: -0.74,
    rotation: Math.PI / 2,
  },
]
const asset = (file) => new URL(`./classic-assets/${file}`, import.meta.url).href
const stepMs = 1000 / 60

// Both the multiplayer authority and this renderer use the embedded Tiled geometry.
async function loadMap(course) {
  const geometry = JSON.parse(classicMap(course.id))
  const image = async (file) => {
    const img = new Image()
    img.src = asset(file)
    await img.decode()
    return img
  }
  const [skin, ship] = await Promise.all([image(course.skin), image(course.ship)])
  return { geometry, skin, ship }
}

function path(points) {
  const shape = new Path2D()
  shape.moveTo(...points[0])
  for (const point of points.slice(1)) shape.lineTo(...point)
  shape.closePath()
  return shape
}

function mapRenderer(canvas, { geometry, skin, ship }, course, roster, me) {
  const ctx = canvas.getContext('2d')
  const { width, height } = geometry
  // The Sydney chart shows one continuous coastline. Its many solid wall
  // pieces are split for collision checks and have interior seams.
  const walls = course.id === 'sydney' ? [] : geometry.walls.map(path)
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

  return (s, power, rivals, follow) => {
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
    const fit = Math.max(0.01, Math.min((w - 16) / width, (h - 16) / height))
    // On a short landscape phone, fitting the entire chart can shrink the
    // hull to 5 px. Follow on both axes, keeping a margin at the shore.
    const scale = follow ? Math.max(fit, 21 / (s.radius * 3.15), Math.min(w, h) / 520) : fit
    const mapWidth = width * scale,
      mapHeight = height * scale
    const scroll = (screen, map, position) =>
      map <= screen ? (screen - map) / 2 : clamp(screen * 0.5 - position * scale, screen - map - 10, 10)
    const x = scroll(w, mapWidth, s.x)
    const y = scroll(h, mapHeight, s.y)
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(scale, scale)
    ctx.beginPath()
    ctx.rect(0, 0, width, height)
    ctx.clip()
    ctx.drawImage(skin, 0, 0, width, height)
    ctx.fillStyle = course.id === 'swish' ? '#030d256e' : '#06102533'
    ctx.strokeStyle = course.id === 'swish' ? '#9de9ffc0' : '#adbdfb45'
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
      ctx.font = `700 ${Math.max(12 / scale, s.radius)}px "Barlow Condensed", sans-serif`
      ctx.lineWidth = 3 / scale
      ctx.strokeStyle = '#07142b'
      ctx.strokeText(label.toUpperCase(), x, y - 5 / scale)
      ctx.fillStyle = color
      ctx.fillText(label.toUpperCase(), x, y - 5 / scale)
    }

    // Reserve the hulls and the local pilot's name before fitting rival tags.
    // A short gap between ships can still be smaller than a name on a phone.
    const tags = []
    const occupied = []
    function pilot(s, slot, power) {
      const mine = slot === me
      const length = Math.max(s.radius * 3.15, (follow ? 25 : 16) / scale)
      ctx.save()
      ctx.translate(s.x, s.y)
      if (roster) {
        const color = mine ? '#fff6dd' : '#78e5ff'
        const radius = length * 0.67
        ctx.strokeStyle = color
        ctx.beginPath()
        ctx.arc(0, 0, radius, 0, Math.PI * 2)
        ctx.lineWidth = (mine ? 2 : 1.3) / scale
        ctx.stroke()
        const guard = mine && follow ? length * 0.86 : radius
        occupied.push({ left: s.x - guard, top: s.y - guard, right: s.x + guard, bottom: s.y + guard })
        tags.push({ x: s.x, y: s.y, guard, color, mine, name: mine ? 'YOU' : roster[slot].name.slice(0, 14) })
        if (!mine) ctx.globalAlpha = s.finished ? 0.45 : 0.78
      }
      ctx.rotate(s.angle)
      if (mine && follow) {
        ctx.beginPath()
        ctx.moveTo(length * 0.82, 0)
        ctx.lineTo(length * 0.56, -length * 0.17)
        ctx.lineTo(length * 0.56, length * 0.17)
        ctx.closePath()
        ctx.strokeStyle = '#04102b'
        ctx.lineWidth = 2 / scale
        ctx.stroke()
        ctx.fillStyle = '#fff5c1'
        ctx.fill()
      }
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
    rivals?.forEach((r, slot) => {
      if (slot !== me && !r.retired && Math.hypot(r.x - s.x, r.y - s.y) * scale > 12) pilot(r, slot, 0)
    })
    pilot(s, me, power)
    if (roster) {
      ctx.font = `800 ${clamp(w / 95, 11, 16) / scale}px "Barlow Condensed", sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      for (const { x, y, guard, color, mine, name } of tags.reverse()) {
        const size = ctx.measureText(name).width + 10 / scale
        const left = clamp(x - size / 2, 0, width - size)
        const top = y - guard < 24 / scale ? y + guard + 2 / scale : y - guard - 22 / scale
        const right = left + size,
          bottom = top + 20 / scale
        if (
          !mine &&
          occupied.some((r) => left < r.right && right > r.left && top < r.bottom && bottom > r.top)
        )
          continue
        occupied.push({ left, top, right, bottom })
        ctx.fillStyle = '#061126e6'
        ctx.fillRect(left, top, size, 20 / scale)
        ctx.fillStyle = color
        ctx.fillText(name, left + size / 2, top + 10 / scale)
      }
    }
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

function markup(course, best, online) {
  const touch = showTouch()
  const leave = online ? 'Leave room' : 'Back to Classic courses'
  const reset = online ? 'Reset ship' : 'Restart trial'
  return `<section class="classic-view${touch ? ' classic-touch' : ''}" aria-label="Classic ${online ? 'multiplayer' : 'time trial'}">
    <header class="classic-header">
      <div class="classic-course"><button class="icon-btn" data-classic="back" aria-label="${leave}">${icon('back')}</button>
      <div><span class="eyebrow">${online ? 'Classic Race' : 'Classic Time Trial'}</span><h1>${esc(course.name)}</h1></div></div>
      <div class="classic-clock"><span class="eyebrow">Time</span><strong data-classic="time">${time(0)}</strong></div>
      <div class="classic-topright"><div><span class="eyebrow">${online ? 'Finished' : 'Personal best'}</span>
      <strong data-classic="best">${online ? '0 / ' + online.room.players.length : time(best)}</strong></div>
      <button class="icon-btn" data-classic="reset" aria-label="${reset}" title="${reset} (R)" disabled>${icon('refresh')}</button></div>
    </header>
    <div class="classic-stage${course.retreat ? ' retreat' : ''}" tabindex="-1">
      <canvas aria-label="${esc(course.name)} original map"></canvas>
      <div class="classic-ready" role="status">Loading original map…</div>
      <button class="classic-zoom" data-classic="camera" aria-pressed="${touch}" aria-label="Follow ship"></button>
    </div>
    <footer class="classic-footer">
      <div class="classic-keys"><span><kbd>W</kbd> Thrust</span><span><kbd>A</kbd><kbd>D</kbd> Steer</span>
      <span><kbd>S</kbd> Brake</span><span><kbd>Space</kbd> Boost</span><span><kbd>R</kbd> ${online ? 'Reset' : 'Restart'}</span></div>
      ${touchPad(touch, 'classic')}
      <div class="classic-engine"><span data-classic="gravity"></span><div>
      <span class="eyebrow">Boost</span><div class="classic-energy"><i></i></div></div></div>
    </footer>
    <div class="classic-results" hidden></div>
  </section>`
}

// Ties share a place. A pilot who leaves after finishing keeps their time.
function standings(room, ships, me) {
  const sorted = ships
    .map((ship, i) => ({ ...ship, i }))
    .sort((a, b) => Number(b.finished) - Number(a.finished) || (a.finished ? a.tick - b.tick : 0))
  let place = 1
  return sorted
    .map((s, n) => {
      if (n && s.tick !== sorted[n - 1].tick) place = n + 1
      return `<div class="finish-row ${s.i === me ? 'you' : ''}">
      <i>${s.finished ? place : '—'}</i>
      <b>${esc(room.players[s.i].name)}</b>
      <span>${s.finished ? time(s.tick) : s.retired ? 'Retired' : 'DNF'}</span></div>`
    })
    .join('')
}

function tween(a, b, f) {
  if (!a || b.finished || b.retired || Math.hypot(a.x - b.x, a.y - b.y) > 85) return b
  return {
    ...b,
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    angle: a.angle + angleDelta(a.angle, b.angle) * f,
  }
}

export function startClassic({ root, index, exit, online }) {
  const course = courses[index]
  const me = online ? online.room.players.findIndex((p) => p.id === online.room.you) : 0
  const cancel = new AbortController()
  const { signal } = cancel
  let best = storedBest(course)
  root.innerHTML = markup(course, best, online)
  const $ = (selector) => root.querySelector(selector)
  const stage = $('.classic-stage'),
    ready = $('.classic-ready'),
    results = $('.classic-results')
  const clock = $('[data-classic="time"]'),
    reset = $('[data-classic="reset"]'),
    meter = $('.classic-energy i')
  const status = $('[data-classic="best"]')
  const ctrl = controls(root, signal, exit)
  const zoom = $('[data-classic="camera"]')
  let follow = showTouch()
  function camera() {
    zoom.setAttribute('aria-pressed', String(follow))
    zoom.innerHTML = follow ? icon('track') + 'Map' : icon('ship') + 'Follow'
    zoom.title = follow ? 'Show whole map' : 'Follow ship'
  }
  function toggleCamera() {
    follow = !follow
    camera()
  }
  zoom.onclick = toggleCamera
  // Firefox can deliver the tap without a compatibility click. Handle a
  // release over the button once, leaving mouse and keyboard clicks intact.
  zoom.addEventListener(
    'touchend',
    (event) => {
      if (!event.cancelable) return
      event.preventDefault()
      const finger = event.changedTouches[0]
      if (finger && zoom.contains(document.elementFromPoint(finger.clientX, finger.clientY))) toggleCamera()
    },
    { passive: false, signal },
  )
  camera()
  let sim, render, frame, state
  let launched = false,
    done = false,
    last = 0,
    budget = 0,
    resetHeld = false,
    resetRequested = false
  let packet,
    previous,
    receivedAt = 0,
    sentAt = -Infinity,
    ping = 0,
    countdown = 3

  function restart() {
    if (!sim || online) return
    sim.reset()
    state = JSON.parse(sim.state())
    done = launched = false
    budget = last = 0
    ctrl.clear()
    results.hidden = true
    ready.hidden = false
    ready.textContent = !showTouch()
      ? 'Press W or ↑ to launch'
      : profile.steering === 'buttons'
        ? 'Hold Thrust to launch'
        : 'Drag to fly · Lift to slow'
    reset.disabled = false
    clock.textContent = time(0)
    meter.style.transform = 'scaleX(1)'
    audio.drive(0, 0, false)
    audio.scene('race')
    stage.focus({ preventScroll: true })
  }

  function report(title) {
    const isHost = online && online.room.host === online.room.you
    results.innerHTML = `<div class="classic-result-panel" role="dialog" aria-modal="true" aria-labelledby="classic-result-title">
      <div class="classic-award">${icon('trophy')}</div><span class="eyebrow">${esc(course.name)}</span>
      <h2 id="classic-result-title">${title}</h2>
      ${online ? `<div class="classic-standings">${standings(online.room, packet.ships, me)}</div>` : `<strong>${time(state.tick)}</strong>`}
      ${
        online && !isHost
          ? '<p class="muted">Waiting for the host to reopen the lobby.</p>'
          : `<button class="btn primary" data-classic="retry">${icon('refresh')} ${online ? 'Rematch' : 'Race again'}</button>`
      }
      <button class="btn" data-classic="exit">${icon('back')} ${online ? 'Leave room' : 'Back to courses'}</button>
      </div>`
    results.hidden = false
    $('.classic-view > header').inert = true
    $('.classic-view > footer').inert = true
    $('[data-classic="exit"]').onclick = exit
    const retry = $('[data-classic="retry"]')
    if (retry)
      retry.onclick = () => {
        if (online) online.send({ type: 'rematch' })
        else {
          $('.classic-view > header').inert = false
          $('.classic-view > footer').inert = false
          restart()
        }
      }
    results.querySelector('button').focus({ preventScroll: true })
  }

  function onlineTitle() {
    const mine = packet.ships[me]
    if (!mine.finished) return 'Time up'
    const winners = packet.ships.filter((s) => s.finished && s.tick <= mine.tick)
    if (winners.some((s) => s.tick < mine.tick)) return 'Race complete'
    return winners.length === 1 ? 'Victory' : 'Joint first'
  }

  function finish() {
    done = true
    ctrl.clear()
    ready.hidden = true
    audio.drive(0, 0, false)
    audio.scene('results')
    audio.play('finish')
    if (online) return report(onlineTitle())
    if (best === null || state.tick < best) {
      best = state.tick
      try {
        localStorage.setItem(`space-racers-classic-${course.id}`, String(best))
      } catch {
        /* Storage is optional. */
      }
      status.textContent = time(best)
      report('Personal best')
    } else report('Trial complete')
  }

  function receive(message) {
    if (signal.aborted) return
    if (message.type === 'lobby') {
      const hostChanged = online.room.host !== message.host
      online.room = message
      if (done && hostChanged) report(onlineTitle())
    } else if (message.type === 'pong') {
      ping = clamp(performance.now() - message.time, 0, 500)
    } else if (message.type === 'countdown') {
      countdown = Math.ceil(message.ms / 1000)
      if (sim) ready.textContent = countdown ? `Launch in ${countdown}` : 'Go!'
      audio.play(countdown ? 'tick' : 'go')
    } else if (message.type === 'classicState') {
      previous = packet
      packet = message
      receivedAt = performance.now()
      if (sim) reconcile()
    }
  }

  function reconcile() {
    const mine = packet.ships[me]
    sim.restore(JSON.stringify(mine))
    if (mine.collision) audio.play('crash')
    if (mine.boosting && !previous?.ships[me].boosting) audio.play('boost')
    state = mine
    status.textContent = packet.ships.filter((s) => s.finished).length + ' / ' + packet.ships.length
    launched = countdown === 0 || packet.tick > 0
    clock.textContent = time(mine.tick)
    reset.disabled = mine.finished
    const seconds = Math.ceil(packet.remainingMs / 1000)
    ready.textContent = mine.finished
      ? `Finished · ${seconds}s left`
      : !launched
        ? `Launch in ${countdown}`
        : packet.tick < 45
          ? 'Go!'
          : seconds <= 20
            ? `${seconds}s left`
            : ''
    ready.hidden = !ready.textContent
    if (packet.done && !done) finish()
  }

  function draw(now) {
    if (signal.aborted) return
    frame = requestAnimationFrame(draw)
    if (done) return
    let input = ctrl.read(state)
    if (signal.aborted) return
    if (document.hidden) input = { turn: 0, throttle: 0, boost: false, reset: false }
    if (input.reset && !resetHeld) resetRequested = true
    resetHeld = input.reset
    if (online) {
      if (now - sentAt >= 33 || resetRequested) {
        online.send({ type: 'input', ...input, reset: resetRequested })
        sentAt = now
        resetRequested = false
      }
    } else if (resetRequested) {
      resetRequested = false
      restart()
      return
    } else if (!launched && (input.turn || input.throttle > 0 || input.boost)) {
      launched = true
      ready.hidden = true
      audio.play('go')
    }

    if (launched && !state.finished && !document.hidden) {
      budget += last ? Math.min(80, now - last) : stepMs
      const limit = online ? packet.tick + Math.min(9, 3 + Math.round(ping * 0.03)) : Infinity
      for (let tick = state.tick; budget >= stepMs; budget -= stepMs, tick++) {
        if (tick < limit) sim.step(input.turn, input.throttle, input.boost)
      }
      const wasBoosting = state.boosting
      state = JSON.parse(sim.state())
      audio.drive(Math.hypot(state.vx, state.vy) / 500, input.throttle, state.boosting)
      if (!online) {
        if (state.collision) audio.play('crash')
        if (state.boosting && !wasBoosting) audio.play('boost')
        clock.textContent = time(state.tick)
        if (state.finished) finish()
      }
    } else audio.drive(0, 0, false)
    meter.style.transform = `scaleX(${state.energy})`
    last = now
    const f = clamp((now - receivedAt) / 50, 0, 1)
    const rivals = packet?.ships.map((s, i) => tween(previous?.ships[i], s, f))
    render(state, state.finished ? 0 : input.throttle, rivals, follow)
  }

  $('[data-classic="back"]').onclick = exit
  reset.onclick = () => {
    if (online) resetRequested = true
    else restart()
  }
  window.addEventListener('blur', () => ctrl.clear(), { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      last = 0
      ctrl.clear()
    },
    { signal },
  )

  loadMap(course)
    .then((map) => {
      if (signal.aborted) return
      sim = new ClassicSimulation(JSON.stringify(map.geometry))
      render = mapRenderer($('canvas'), map, course, online?.room.players, me)
      if (map.geometry.gravity) {
        $('[data-classic="gravity"]').textContent = `Gravity ${map.geometry.gravity}`
        // The gravity course needs continuous thrust to climb, even when
        // drifting downwards faster than the usual assisted cruising speed.
        const pad = $('.steer-pad')
        if (pad) pad.dataset.assist = 'off'
      }
      if (online) {
        ready.textContent = `Launch in ${countdown}`
        state = JSON.parse(sim.state())
        if (packet) reconcile()
      } else restart()
      frame = requestAnimationFrame(draw)
    })
    .catch((error) => {
      if (signal.aborted) return
      console.error(error)
      ready.textContent = 'Could not load the Classic course.'
      audio.play('error')
    })
  return {
    receive,
    close() {
      cancel.abort()
      cancelAnimationFrame(frame)
      sim?.free()
      audio.drive(0, 0, false)
    },
  }
}
