import { ArenaView } from '../arena/render.js'
import { angleDelta, clamp } from '../graphics.js'
import { shipArt } from '../ships.js'
import { escapeHTML as esc, icon, time } from '../ui.js'
import { turningPoint } from './breakdown.js'
import { choicePanel } from './choice-panel.js'
import { bidPanel } from './bid-panel.js'
import { radioLog } from './radio.js'
import { bindMomentCopy, momentButton, momentFallback, validateMoment } from './moment.js'

function tween(a, b, t) {
  const mix = (x, y) => x + (y - x) * t
  const ships = a.ships.map((s, i) => {
    const next = b.ships[i]
    return {
      ...s,
      x: mix(s.x, next.x),
      y: mix(s.y, next.y),
      angle: s.angle + angleDelta(s.angle, next.angle) * t,
    }
  })
  const walls = a.walls.map((wall, i) => {
    const end = (k) => wall[k].map((v, j) => mix(v, b.walls[i][k][j]))
    return { a: end('a'), b: end('b') }
  })
  return { ...a, tick: mix(a.tick, b.tick), ships, walls }
}

export function sampleArena({ frames, decisions }, tick) {
  const index = Math.floor(tick / 6),
    frame = frames[index],
    next = frames[index + 1] || frame
  const turn = Math.min(decisions.length - 1, Math.floor(tick / 60)),
    orders = decisions[turn]
  const sceneState = tween(frame, next, (tick - frame.tick) / 6)
  // At a turn boundary the recorded target in the snapshot is the last
  // order, while the guidance line should show the newly issued order.
  sceneState.ships.forEach((s, i) => {
    s.target = orders[i % 2][i >> 1].target
  })
  return { index, frame, turn, orders, sceneState }
}

function deliveries(frames) {
  const events = []
  for (const [i, f] of frames.entries()) {
    if (!i) continue
    for (const [slot, s] of f.ships.entries()) {
      const amount = s.banked - frames[i - 1].ships[slot].banked
      if (amount > 0) events.push({ slot, tick: f.tick, amount, scores: f.scores })
    }
  }
  return events
}

function scoreLines(round, colors) {
  const limit = round.frames.at(-1).tick
  const top = Math.max(10, Math.ceil(Math.max(...round.scores) / 10) * 10)
  const paths = colors.map((color, side) => {
    let d = 'M0 120',
      last = 0
    for (const f of round.frames) {
      if (f.scores[side] === last) continue
      last = f.scores[side]
      d += `H${((f.tick / limit) * 1000).toFixed(2)}V${(120 - (120 * last) / top).toFixed(2)}`
    }
    return `<path d="${d}H1000" stroke="${color}" fill="none" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`
  })
  return `<div class="trace-plot">
    <div class="scale">${[top, top / 2, 0].map((n, i) => `<span style="top:${i * 50}%">${n}</span>`).join('')}</div>
    <svg viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true">${paths.join('')}</svg>
    <div class="needle"></div>
    <input type="range" aria-label="Seek on score chart" min="0" max="${limit}" value="0">
    <div class="times">${[0, 0.25, 0.5, 0.75, 1].map((f) => `<span>${(limit * f) / 60}s</span>`).join('')}</div>
  </div>`
}

export function replayShips(teams, swap) {
  return Array.from({ length: 6 }, (_, slot) => {
    const captain = teams[(slot + swap) % 2]
    return {
      name: (captain.short || captain.label.split(' ')[0]) + ' ' + ((slot >> 1) + 1),
      skin: { hull: captain.hull, color: captain.color, accent: '#fff3df', pattern: slot >> 1 },
    }
  })
}

export function arenaPlayer(root, map, round, teams, { share, moment } = {}) {
  const { frames, swap } = round
  const limit = frames.at(-1).tick
  const colors = [teams[swap].color, teams[1 - swap].color]
  const ships = replayShips(teams, swap)
  const start = validateMoment(share, moment, limit, ships.length)
  const events = deliveries(frames)
  const highlight = turningPoint(frames)
  const byTeam = [0, 2, 4, 1, 3, 5].map((slot) => slot ^ swap)
  const $ = (selector) => root.querySelector(selector)
  root.innerHTML = `
    <section class="screen">
      <div class="canvas-holder">
        <canvas aria-label="Salvage replay"></canvas>
        <div class="switch"><button data-view="map">Map</button><button data-view="follow">Follow</button>${share ? momentButton : ''}</div>
        <div id="finish-mark" hidden>Full time</div>
      </div>
      <div class="transport">
        <button class="icon-btn" id="toggle"></button>
        <output id="position"></output>
        <input aria-label="Replay position" type="range" min="0" max="${limit}" step="1" value="0">
        <select aria-label="Playback speed">${[0.5, 1, 2, 4, 8].map((r) => `<option ${r === 2 ? 'selected' : ''} value="${r}">${r}×</option>`).join('')}</select>
      </div>
      ${share ? momentFallback : ''}
    </section>
    <div class="timing">
      <div class="cup-live">${teams.map((t, i) => `<span style="color:${t.color}" data-bank="${i ^ swap}">0</span>`).join('<small class="eyebrow">Banked</small>')}</div>
      <div class="timing-head eyebrow"><span>Ship</span><span>Target</span><span>Pts</span></div>
      <div class="vehicles">${byTeam
        .map((slot) => {
          const r = ships[slot]
          return `<button class="vehicle" data-slot="${slot}" style="--team:${r.skin.color}">
          ${shipArt(r.skin)}<span>${esc(r.name)}</span><small></small><output></output></button>`
        })
        .join('')}</div>
      <div id="telemetry">
        <div class="eyebrow" id="focus"></div>
        <div class="telemetry-row"><div><small>Cargo</small><strong id="carrying"></strong></div>
        <div><small>Speed</small><strong id="velocity"></strong></div>
        <div><small>Boost</small><strong id="burn"></strong></div></div>
        <div class="battery"><div></div></div>
        <small id="energy-note"></small>
      </div>
    </div>
    <div class="reason"><span class="eyebrow">Orders</span><span id="decision"></span></div>
    ${round.briefings ? '<section aria-label="Captain instructions" class="radio"></section>' : ''}
    ${round.selector ? '<section class="choice-panel" aria-label="Fleet choices"></section>' : ''}
    ${teams.some((t) => t.bid) ? '<section class="bid-panel" aria-label="Fleet bids"></section>' : ''}
    <section class="trace">
      <div class="trace-head"><span class="eyebrow">Banked points</span>
        <div>${teams.map((t) => `<b style="color:${t.color}">${esc(t.label)}</b>`).join('')}</div>
      </div>
      ${scoreLines(round, colors)}
      <div class="trace-notes">
        <span>Scrub the score chart or select a ship on the map to trace its last 8 seconds.</span>
        ${highlight ? `<button class="highlight">${icon('play')}${highlight.draw ? 'Final equalizer' : 'Decisive lead'} · ${time(highlight.tick)}</button>` : ''}
      </div>
    </section>
    <details class="scoring-log">
      <summary>Deliveries <span>${events.length} in this round</span></summary>
      <div>${events
        .map(
          (e, i) => `<button data-event="${i}" style="--team:${colors[e.slot % 2]}">
        ${icon('play')}<small>${time(e.tick)}</small><b>${esc(ships[e.slot].name)}</b>
        <strong>+${e.amount}</strong><span>${e.scores[swap]} – ${e.scores[1 - swap]}</span></button>`,
        )
        .join('')}</div>
    </details>`
  const scene = new ArenaView($('canvas'), map, ships, colors)
  const reduced = matchMedia('(prefers-reduced-motion:reduce)').matches
  const play = $('#toggle'),
    slider = $('.transport input'),
    trace = $('.trace input'),
    needle = $('.needle')
  const cells = Array.from(root.querySelectorAll('.vehicle[data-slot]'))
  let currentShips
  let tick = start?.tick ?? 0,
    slot = start?.ship ?? swap,
    following = start?.view === 'follow',
    rate = 2,
    playing = !reduced && !start,
    last = performance.now(),
    raf,
    prior = -1,
    closed = false
  const choices =
    round.selector &&
    choicePanel($('.choice-panel'), round, teams, (at) => {
      playing = false
      seek(at)
    })
  const bids =
    $('.bid-panel') &&
    bidPanel($('.bid-panel'), map, round, teams, (at) => {
      playing = false
      seek(at)
    })
  const radio =
    round.briefings &&
    radioLog(
      $('.radio'),
      round,
      teams,
      (at) => {
        playing = false
        seek(at)
      },
      (selected) => {
        slot = selected
        following = true
        redraw()
        $('.screen').scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' })
      },
    )
  function buttons() {
    const label = playing ? 'Pause' : tick >= limit ? 'Replay' : 'Play'
    play.setAttribute('aria-label', label)
    play.title = label
    play.innerHTML = icon(playing ? 'pause' : tick >= limit ? 'refresh' : 'play')
    $('#finish-mark').hidden = tick < limit
    for (const b of root.querySelectorAll('[data-view]')) {
      const active = (b.dataset.view === 'follow') === following
      b.classList.toggle('chosen', active)
      b.setAttribute('aria-pressed', String(active))
    }
  }
  function draw(now) {
    if (closed) return
    if (playing) {
      tick = Math.min(limit, tick + clamp(now - last, 0, 150) * 0.06 * rate)
      if (tick >= limit) {
        playing = false
        buttons()
      }
    }
    last = now
    const { index, frame, turn, orders, sceneState } = sampleArena(round, tick)
    const order = orders[slot % 2][slot >> 1]
    // Rebuild history from the replay so scrubbing and shared links give
    // the same flight path as uninterrupted playback.
    currentShips = sceneState.ships
    const history = !following && frames.slice(Math.max(0, index - 80), index + 1).map((f) => f.ships[slot])
    scene.draw(sceneState, slot, !following, order.target, !following, history)
    slider.value = trace.value = tick
    needle.style.left = (100 * tick) / limit + '%'
    $('#position').textContent = time(tick)
    bids?.(tick, slot)
    if (index !== prior) {
      prior = index
      radio?.(tick)
      choices?.(tick)
      for (const side of [0, 1]) $('[data-bank="' + side + '"]').textContent = frame.scores[side]
      for (const row of cells) {
        const i = +row.dataset.slot
        row.classList.toggle('focused', i === slot)
        row.setAttribute('aria-pressed', String(i === slot))
        const target = orders[i % 2][i >> 1].target
        row.querySelector('small').textContent = target < 0 ? 'Home' : 'S' + (target + 1)
        row.querySelector('output').textContent = frame.ships[i].banked
      }
      const s = frame.ships[slot]
      $('#telemetry').style.setProperty('--team', colors[slot % 2])
      $('#focus').textContent = ships[slot].name + ' · ' + s.banked + ' banked'
      $('#carrying').textContent = s.cargo ? s.cargo + ' pts' : 'Empty'
      $('#velocity').textContent = Math.round(Math.hypot(s.vx, s.vy)) + ' m/s'
      $('#burn').textContent = s.boosting ? 'Firing' : order.boost ? 'Armed' : 'Off'
      $('.battery div').style.width = s.energy * 100 + '%'
      $('#energy-note').textContent = 'Energy ' + Math.round(s.energy * 100) + '%'
      let action = 'Return to base'
      if (order.target >= 0) {
        const site = map.nodes[order.target],
          wait = frame.cooldowns[order.target] / 60
        action = `Fly to signal ${order.target + 1} · ${site.value} pts · ${wait ? 'Ready in ' + wait.toFixed(1) + 's' : 'Available'}`
      }
      $('#decision').textContent =
        tick >= limit
          ? 'Time expired. Only delivered cores counted.'
          : `${ships[slot].name} at ${time(turn * 60)} · ${action} · Boost ${order.boost ? 'allowed' : 'off'}`
    }
    if (playing) raf = requestAnimationFrame(draw)
  }
  function redraw() {
    cancelAnimationFrame(raf)
    prior = -1
    buttons()
    draw(performance.now())
  }
  function seek(value) {
    tick = value
    last = performance.now()
    if (tick >= limit) playing = false
    redraw()
  }
  play.onclick = () => {
    if (tick >= limit) tick = 0
    playing = !playing
    seek(tick)
  }
  for (const input of [slider, trace]) input.oninput = () => seek(input.valueAsNumber)
  $('.transport select').onchange = (e) => {
    rate = Number(e.target.value)
  }
  for (const row of cells)
    row.onclick = () => {
      slot = Number(row.dataset.slot)
      redraw()
    }
  for (const b of root.querySelectorAll('[data-view]'))
    b.onclick = () => {
      following = b.dataset.view === 'follow'
      redraw()
    }
  function watchDelivery(event) {
    slot = event.slot
    playing = true
    following = true
    rate = 1
    $('.transport select').value = rate
    seek(Math.max(0, event.tick - 150))
    $('.screen').scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' })
  }
  if (highlight) $('.highlight').onclick = () => watchDelivery(highlight)
  for (const b of root.querySelectorAll('[data-event]'))
    b.onclick = () => watchDelivery(events[b.dataset.event])
  function pick(event) {
    if (following || !scene.camera || !currentShips) return -1
    const [x, y] = scene.worldAt(event)
    let nearest = -1,
      distance = 24 / scene.camera.scale
    currentShips.forEach((s, i) => {
      const d = Math.hypot(s.x - x, s.y - y)
      if (d < distance) {
        nearest = i
        distance = d
      }
    })
    return nearest
  }
  const canvas = $('canvas')
  canvas.onpointermove = (event) => {
    canvas.style.cursor = pick(event) < 0 ? '' : 'pointer'
  }
  canvas.onclick = (event) => {
    const selected = pick(event)
    if (selected >= 0) {
      slot = selected
      redraw()
    }
  }
  const observer = new ResizeObserver(() => {
    if (!playing) redraw()
  })
  observer.observe($('canvas'))
  for (const image of scene.images)
    image.onload = () => {
      if (!playing && !closed) redraw()
    }
  bindMomentCopy(root, share, () => ({ tick, ship: slot, view: following ? 'follow' : 'map' }))
  redraw()
  if (start) $('.screen').scrollIntoView({ block: 'start', behavior: 'instant' })
  return () => {
    closed = true
    observer.disconnect()
    cancelAnimationFrame(raf)
  }
}
