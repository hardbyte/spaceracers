import { angleDelta, clamp, RaceView } from '../graphics.js'
import { icon, escapeHTML as esc, time } from '../ui.js'
import { shipArt } from '../ships.js'
import { raceTimeline } from './timeline.js'
import { drawGates, gatesAt } from '../gates.js'
import { bindMomentCopy, momentButton, momentFallback, validateMoment } from './moment.js'

function blend(a, b, t) {
  const ships = a.ships.map((s, i) => {
    const next = b.ships[i]
    // Checkpoint resets can teleport the craft. Do not draw a line across the infield.
    if (Math.hypot(next.x - s.x, next.y - s.y) > 200) return s
    const lerp = (key) => s[key] + (next[key] - s[key]) * t
    return {
      ...s,
      x: lerp('x'),
      y: lerp('y'),
      angle: s.angle + angleDelta(s.angle, next.angle) * t,
      energy: lerp('energy'),
      speed: lerp('speed'),
    }
  })
  return ships
}

function overhead(stage, ships, frames, idx, teams, gates) {
  const ctx = stage.ctx,
    canvas = ctx.canvas
  const dpi = Math.min(window.devicePixelRatio, 2),
    w = canvas.clientWidth,
    h = canvas.clientHeight
  if (!w || !h) return
  if (canvas.width !== Math.round(w * dpi) || canvas.height !== Math.round(h * dpi)) {
    canvas.width = Math.round(w * dpi)
    canvas.height = Math.round(h * dpi)
  }
  ctx.setTransform(dpi, 0, 0, dpi, 0, 0)
  ctx.drawImage(stage.sky, 0, 0, w, h)
  ctx.fillStyle = '#0209214d'
  ctx.fillRect(0, 0, w, h)
  const { image, x, y, scale } = stage.road
  const ratio = Math.min((w - 22) / image.width, (h - 28) / image.height)
  ctx.save()
  ctx.translate((w - image.width * ratio) / 2, (h - image.height * ratio) / 2)
  ctx.scale(ratio, ratio)
  ctx.drawImage(image, 0, 0)
  ctx.scale(scale, scale)
  ctx.translate(-x, -y)
  drawGates(ctx, gates)
  const pixel = 1 / (ratio * scale)
  const paint = [...ships].sort((a, b) => Number(a.slot === stage.me) - Number(b.slot === stage.me))
  for (const s of paint) {
    const color = teams[s.team].color
    const selected = s.slot === stage.me
    ctx.strokeStyle = color
    ctx.lineWidth = (selected ? 3.5 : 2) * pixel
    ctx.globalAlpha = selected ? 0.88 : 0.5
    ctx.beginPath()
    ctx.moveTo(s.x, s.y)
    let last = s
    for (let k = idx; k >= Math.max(0, idx - 5); k--) {
      const q = frames[k].ships[s.slot]
      if (Math.hypot(q.x - last.x, q.y - last.y) > 200) break
      ctx.lineTo(q.x, q.y)
      last = q
    }
    ctx.stroke()
    ctx.globalAlpha = 1
    ctx.save()
    ctx.translate(s.x, s.y)
    ctx.rotate(s.angle)
    const r = Math.max(50, pixel * (selected ? 12 : 8))
    if (selected) {
      ctx.beginPath()
      ctx.strokeStyle = '#fff7e8'
      ctx.lineWidth = 1.6 * pixel
      ctx.arc(0, 0, r * 1.07, 0, Math.PI * 2)
      ctx.stroke()
    }
    const img = stage.ships[s.slot].img
    if (img.complete && img.naturalWidth) ctx.drawImage(img, -r, -r * 0.755, r * 2, r * 1.51)
    else {
      ctx.fillStyle = color
      ctx.fillRect(-r / 2, -r / 2, r, r)
    }
    ctx.restore()
  }
  ctx.restore()
}

function readout(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

export function player(root, track, replay, teams, { share, moment } = {}) {
  const { frames, results } = replay
  const limit = frames.at(-1).tick
  const racers = frames[0].ships.map((s) => {
    const t = teams[s.team]
    return {
      name: t.label.split(' ')[0] + ' ' + (s.index + 1),
      connected: true,
      skin: { hull: t.hull, color: t.color, accent: '#fff3df', pattern: s.index },
    }
  })
  const start = validateMoment(share, moment, limit, racers.length)
  const $ = (selector) => root.querySelector(selector)
  root.innerHTML = `
    <section class="screen">
      <div class="canvas-holder">
        <canvas aria-label="Race replay"></canvas>
        <div class="switch"><button data-view="map">Circuit</button><button data-view="follow">Chase</button>${share ? momentButton : ''}</div>
        <div id="finish-mark" hidden>Finish</div>
      </div>
      <div class="transport">
        <button class="icon-btn" id="toggle"></button>
        <output id="position">00:00.000</output>
        <input aria-label="Replay position" type="range" min="0" max="${limit}" step="1" value="0">
        <select aria-label="Playback speed">${[0.25, 0.5, 1, 2, 4].map((r) => `<option ${r === 1 ? 'selected' : ''} value="${r}">${r}×</option>`).join('')}</select>
      </div>
      ${share ? momentFallback : ''}
    </section>
    <div class="timing">
      <div class="timing-head eyebrow"><span>Position</span><span>Speed / Finish</span></div>
      <div class="vehicles">${racers
        .map(
          (r, i) => `<button class="vehicle" data-slot="${i}" style="--team:${r.skin.color}">
        <b>${i + 1}</b>${shipArt(r.skin)}<span>${esc(r.name)}</span><output></output></button>`,
        )
        .join('')}</div>
      <div id="telemetry">
        <div class="eyebrow" id="focus"></div>
        <div class="telemetry-row">
          <div><small>Pace</small><strong id="pace"></strong></div>
          <div><small>Lane</small><strong id="lane"></strong></div>
          <div><small>Boost</small><strong id="boost"></strong></div>
        </div>
        <div class="battery"><div></div></div>
        <small id="energy-note"></small>
      </div>
    </div>
    <div class="reason"><span class="eyebrow">Decision</span><span id="decision"></span></div>
    <section class="trace" aria-label="Heat telemetry"></section>`
  const reduced = matchMedia('(prefers-reduced-motion:reduce)').matches
  const stage = new RaceView($('canvas'), track, racers, start?.ship ?? 0, { camera: 'chase', reduced })
  const slider = $('.transport input'),
    toggle = $('#toggle'),
    speed = $('select'),
    views = [...root.querySelectorAll('[data-view]')],
    rows = [...root.querySelectorAll('.vehicle')]
  let following = start?.view === 'chase',
    playing = !reduced && !start,
    tick = start?.tick ?? 0,
    rate = 1,
    last = performance.now(),
    raf,
    previous = -1,
    disposed = false
  const moveTrace = raceTimeline($('.trace'), frames, racers, seek, (start, slot) => {
    stage.me = slot
    playing = false
    cancelAnimationFrame(raf)
    seek(start)
    $('[data-view=follow]').click()
    toggle.click()
    $('.screen').scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' })
  })
  function update() {
    const label = playing ? 'Pause' : tick >= limit ? 'Replay' : 'Play'
    toggle.setAttribute('aria-label', label)
    toggle.title = label
    toggle.innerHTML = icon(playing ? 'pause' : tick >= limit ? 'refresh' : 'play')
    $('#finish-mark').hidden = tick < limit
    for (const b of views) {
      const active = (b.dataset.view === 'follow') === following
      b.classList.toggle('chosen', active)
      b.setAttribute('aria-pressed', String(active))
    }
  }
  function refresh() {
    previous = -1
    stage.rotation = null
    for (const craft of stage.ships) craft.trail = []
    if (!playing) draw(performance.now())
  }
  function draw(now) {
    if (disposed) return
    const dt = clamp((now - last) / 1000, 0, 0.15)
    last = now
    if (playing) {
      tick = Math.min(limit, tick + dt * rate * 60)
      if (tick >= limit) {
        playing = false
        update()
      }
    }
    slider.value = tick
    $('#position').textContent = time(tick)
    const i = Math.min(Math.floor(tick / 15), frames.length - 1)
    const frame = frames[i],
      next = frames[i + 1] || frame
    const ships = blend(frame, next, (tick - frame.tick) / 15)
    moveTrace(tick, ships[stage.me])
    const gates = gatesAt(track, tick)
    if (following) stage.draw(ships, dt, now, null, gates)
    else overhead(stage, ships, frames, i, teams, gates)
    if (i !== previous) {
      previous = i
      for (const s of frame.ships) {
        const row = rows[s.slot]
        row.style.order = s.place
        row.classList.toggle('focused', s.slot === stage.me)
        row.setAttribute('aria-pressed', String(s.slot === stage.me))
        row.querySelector('b').textContent = s.place
        row.querySelector('output').textContent =
          s.finished != null ? time(s.finished) : tick >= limit ? 'DNF' : Math.round(s.speed) + ' m/s'
      }
      const s = frame.ships[stage.me]
      const order = frame.orders[s.team][s.index]
      const t = teams[s.team]
      $('#telemetry').style.setProperty('--team', t.color)
      $('#focus').textContent =
        racers[stage.me].name + ' · ' + (s.finished == null ? 'Orders' : results[s.slot].points + ' pts')
      $('#pace').textContent = Math.round(order.pace * 100) + '%'
      $('#lane').textContent = readout(order.lane)
      $('#boost').textContent = s.boosting ? 'Firing' : order.boost ? 'Armed' : 'Off'
      $('.battery div').style.width = s.energy * 100 + '%'
      $('#energy-note').textContent =
        'Energy ' + Math.round(s.energy * 100) + '% · ' + (s.boosting ? 'Boost active' : 'Boost idle')
      const triggered = t.policy?.ships[s.index].rules.filter((rule) => {
        const [sensor, op, v] = rule.if
        return op === '<' ? s[sensor] < v : s[sensor] > v
      })
      const matches = triggered?.map((rule) => rule.if.join(' ')).join(' · ')
      $('#decision').textContent =
        s.finished != null
          ? `${racers[stage.me].name} finished in position ${s.place}.`
          : matches
            ? `Rules met at ${time(frame.tick)}   ·   ${matches}`
            : triggered
              ? 'Using default orders. No rules matched this tick.'
              : 'Recorded orders from the local duel.'
    }
    if (playing) raf = requestAnimationFrame(draw)
  }
  toggle.onclick = () => {
    cancelAnimationFrame(raf)
    if (tick >= limit) {
      tick = 0
      previous = -1
      stage.rotation = null
    }
    playing = !playing
    last = performance.now()
    update()
    draw(last)
  }
  function seek(value) {
    tick = value
    if (tick >= limit) {
      playing = false
      cancelAnimationFrame(raf)
    }
    update()
    refresh()
  }
  slider.oninput = () => seek(slider.valueAsNumber)
  speed.onchange = () => {
    rate = +speed.value
  }
  for (const b of views)
    b.onclick = () => {
      following = b.dataset.view === 'follow'
      update()
      refresh()
    }
  rows.forEach((b, i) => {
    b.onclick = () => {
      stage.me = i
      refresh()
    }
  })
  const observer = new ResizeObserver(() => {
    if (!playing) draw(performance.now())
  })
  observer.observe($('canvas'))
  for (const craft of stage.ships)
    craft.img.onload = () => {
      if (!playing && !disposed) draw(performance.now())
    }
  bindMomentCopy(root, share, () => ({ tick, ship: stage.me, view: following ? 'chase' : 'map' }))
  update()
  draw(last)
  if (start) $('.screen').scrollIntoView({ block: 'start', behavior: 'instant' })
  return () => {
    disposed = true
    observer.disconnect()
    cancelAnimationFrame(raf)
  }
}
