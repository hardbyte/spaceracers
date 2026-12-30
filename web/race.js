import { controls, showTouch, touchPad } from './controls.js'
import { Simulation } from './pkg/engine.js'
import { RaceView, angleDelta, clamp, plot } from './graphics.js'
import { icon, escapeHTML as esc, time } from './ui.js'
import { profile, record, saveProfile, saveRecord } from './storage.js'
import { audio } from './audio.js'

const stepMs = 1000 / 60
const empty = () => ({ turn: 0, throttle: 0, boost: false, reset: false })
function ghostAt(best, tick) {
  if (!best || tick >= best.tick) return
  const index = Math.floor(tick / 6)
  const a = best.frames[index],
    b = best.frames[index + 1] || a
  if (!a || !b) return
  const t = (tick % 6) / 6
  return {
    x: a[0] + (b[0] - a[0]) * t,
    y: a[1] + (b[1] - a[1]) * t,
    angle: a[2] + angleDelta(a[2], b[2]) * t,
  }
}

function html(track, mode, count, touch) {
  const trial = mode === 'trial'
  return `<section class="race-view${touch ? ' touch' : ''}" aria-label="Race">
    <canvas id="world" aria-label="${esc(track.name)} race track"></canvas>
    <div class="hud top-left">
      <div class="race-stat"><small>${trial || mode === 'test' ? 'Lap' : 'Pos'}</small>
      <strong id="position">1</strong> <i>/ ${trial || mode === 'test' ? track.laps : count}</i></div>
      ${trial || mode === 'test' ? '' : `<div class="race-stat"><small>Lap</small><strong id="lap">1</strong> <i>/ ${track.laps}</i></div>`}
    </div>
    <div class="race-clock"><span id="elapsed">00:00.000</span><small id="clock-note"></small></div>
    <div class="race-menu"><span id="latency"></span><button class="icon-btn" id="pause" aria-label="Race menu">${icon('pause')}</button></div>
    <div class="hud map-hud"><canvas id="minimap" width="330" height="230" aria-label="Race positions"></canvas><div>${esc(track.name)}</div></div>
    <div class="speed-hud"><div><strong id="speed">0</strong> <i>m/s</i></div>
      <div class="fuel"><div id="energy"></div></div>
      <small>${icon('bolt')} Boost ${touch ? '' : '<kbd>Space</kbd>'}</small>
    </div>
    <div class="countdown" aria-live="polite"></div><div class="notice" aria-live="polite"></div>
    <div id="guide">${touch ? 'Hold thrust to launch' : 'Hold W or ↑ to launch'}</div>
    ${touchPad(touch)}
    <div class="shade" hidden></div>
  </section>`
}

// Online simulation predicts the local ship between authoritative snapshots.
// Race completion, ranking and the race clock always come from the server.
export function startRace({ root, track, mode, racers, me, exit, restart, online }) {
  const bots = racers.filter((r) => r.bot).length
  const sim = new Simulation(JSON.stringify(track), racers.length - bots, bots)
  const trial = mode === 'trial',
    best = trial ? record(track) : null,
    frames = []
  const touch = showTouch()
  root.innerHTML = html(track, mode, racers.length, touch)
  const $ = (s) => root.querySelector(s)
  const stage = new RaceView($('#world'), track, racers, me, profile)
  const abort = new AbortController(),
    signal = abort.signal
  const ctrl = controls(root, signal, toggle)
  const shade = $('.shade')
  let frame,
    last = performance.now(),
    elapsed = 0,
    countdown = online ? 3 : mode === 'test' ? 1 : 3
  let data = JSON.parse(sim.ships()),
    paused = false,
    done = false,
    closed = false
  let display = data,
    sentAt = -Infinity,
    ping = 0,
    latestTick = 0,
    remaining = Infinity
  let lastCountdown,
    bannerUntil = 0,
    lastLap = 1,
    oldSpeed = 0,
    burning = false,
    started = false
  let newBest = false,
    lastPlot = -Infinity,
    lastImpact = -Infinity,
    status = '',
    resetRequested = false
  const hud = {
    position: $('#position'),
    lap: $('#lap'),
    speed: $('#speed'),
    energy: $('#energy'),
    elapsed: $('#elapsed'),
    countdown: $('.countdown'),
    notice: $('.notice'),
    guide: $('#guide'),
    note: $('#clock-note'),
    map: $('#minimap'),
    latency: $('#latency'),
  }
  if (trial && best) hud.note.textContent = 'Best ' + time(best.tick)
  function ghostFrame() {
    const s = data[me]
    frames.push([Math.round(s.x * 10) / 10, Math.round(s.y * 10) / 10, Math.round(s.angle * 1000) / 1000])
  }
  if (trial) ghostFrame()

  function toggle() {
    if (done || closed) return
    paused = !paused
    ctrl.clear()
    last = performance.now()
    if (!online) audio.scene(paused ? 'pause' : 'race')
    shade.hidden = !paused
    if (!paused) {
      shade.replaceChildren()
      return
    }
    shade.innerHTML = `<div class="panel race-panel stack">
      <h2>${online ? 'Race menu' : 'Paused'}</h2>
      <p class="muted">${online ? 'Online races continue while this menu is open.' : esc(track.name)}</p>
      <button class="btn primary" id="resume">${icon('play')} Resume</button>
      ${!online ? '<button class="btn" id="restart">Restart race</button>' : ''}
      <button class="btn" id="recover">Reset ship</button>
      <button class="btn" id="sound">${profile.muted ? 'Unmute' : 'Mute'} audio</button>
      <button class="btn" id="exit">${exitText()}</button>
    </div>`
    $('#resume').onclick = toggle
    $('#resume').focus({ preventScroll: true })
    if (restart) $('#restart').onclick = restart
    $('#recover').onclick = () => {
      resetRequested = true
      toggle()
    }
    $('#sound').onclick = (e) => {
      profile.muted = !profile.muted
      audio.configure(profile)
      saveProfile()
      e.currentTarget.textContent = profile.muted ? 'Unmute audio' : 'Mute audio'
    }
    $('#exit').onclick = exit
  }
  function exitText() {
    return online ? 'Leave room' : mode === 'test' ? 'Back to editor' : 'Race setup'
  }
  $('#pause').onclick = toggle
  window.addEventListener(
    'blur',
    () => {
      ctrl.clear()
    },
    { signal },
  )
  document.addEventListener(
    'visibilitychange',
    () => {
      ctrl.clear()
      if (document.hidden && !online && !paused && !done) toggle()
    },
    { signal },
  )
  function results() {
    const rows = data.map((s, i) => ({ ...s, i })).sort((a, b) => a.place - b.place)
    const host = online?.room.host === online?.room.you
    shade.hidden = false
    shade.innerHTML = `<div class="panel race-panel stack">
      <p class="eyebrow">${esc(track.name)} · ${track.laps} lap${track.laps === 1 ? '' : 's'}</p>
      <h2>${newBest ? 'Personal best' : data[me].finished == null ? 'Time up' : data[me].place === 1 && racers.length > 1 ? 'Victory' : 'Race complete'}</h2>
      <div class="standings">${rows
        .map(
          (s) => `<div class="finish-row ${s.i === me ? 'you' : ''}">
        <i>${s.place}</i><span class="swatch" style="background:${racers[s.i].skin.color}"></span>
        <b>${esc(racers[s.i].name)}</b><span>${s.finished != null ? time(s.finished) : 'DNF'}</span></div>`,
        )
        .join('')}</div>
      ${online ? (host ? '<button id="rematch" class="btn primary">Open rematch lobby</button>' : '<p>Waiting for the host to reopen the lobby.</p>') : '<button class="btn primary" id="again">Race again</button>'}
      <button class="btn" id="exit">${exitText()}</button>
    </div>`
    if ($('#rematch')) $('#rematch').onclick = () => online.send({ type: 'rematch' })
    if ($('#again')) $('#again').onclick = restart
    $('#exit').onclick = exit
  }
  function finish() {
    if (done || closed) return
    done = true
    cancelAnimationFrame(frame)
    ctrl.clear()
    audio.scene('results')
    audio.play('finish')
    const mine = data[me]
    if (trial && mine.finished != null && (!best || mine.finished < best.tick))
      newBest = saveRecord(track, mine.finished, frames)
    if (!online && bots) {
      // Let the rest of the grid race out the same 20-second grace period.
      for (let i = 0; i < 1200 && data.some((s) => s.finished == null); i += 15) {
        for (let j = 0; j < 15; j++) sim.step(me, 0, 0, false, false)
        data = JSON.parse(sim.ships())
      }
    }
    results()
  }
  function receive(msg) {
    if (closed) return
    if (msg.type === 'lobby') {
      online.room = msg
      msg.players.forEach((p, i) => {
        racers[i].connected = p.connected
        stage.ships[i].connected = p.connected
      })
      if (done) results()
    } else if (msg.type === 'pong') {
      ping = Math.max(0, performance.now() - msg.time)
      hud.latency.textContent = Math.round(ping) + ' ms'
    } else if (msg.type === 'countdown') countdown = msg.ms / 1000
    else if (msg.type === 'state' && !done) {
      latestTick = msg.tick
      remaining = msg.remainingMs
      if (msg.tick > 0) countdown = 0
      sim.restore(msg.tick, JSON.stringify(msg.ships))
      data = msg.ships
      if (msg.done) finish()
    }
  }
  function headsUp(s, tick, now, speed) {
    if (countdown !== lastCountdown) {
      hud.countdown.textContent = countdown || 'GO!'
      if (!countdown) started = true
      audio.play(countdown ? 'tick' : 'go')
      lastCountdown = countdown
    }
    if (started && tick > 42) hud.countdown.textContent = ''
    hud.guide.hidden = tick > 210 || speed > 90
    hud.position.textContent = hud.lap ? s.place : s.lap
    if (hud.lap) hud.lap.textContent = s.lap
    hud.elapsed.textContent = time(s.finished ?? tick)
    hud.speed.textContent = Math.round(speed)
    hud.energy.style.transform = 'scaleX(' + s.energy + ')'
    if (remaining < 21000) hud.note.textContent = 'Race ends in ' + Math.ceil(remaining / 1000) + 's'
    if (s.lap > lastLap) {
      lastLap = s.lap
      audio.play('lap')
      status = s.lap === track.laps ? 'Final lap' : 'Lap ' + s.lap
      bannerUntil = now + 1500
    }
    if (s.boosting && !burning) audio.play('boost')
    if (oldSpeed - speed > 42 && now - lastImpact > 350 && s.finished == null) {
      stage.impact(s)
      audio.play('crash')
      lastImpact = now
    }
    oldSpeed = speed
    burning = s.boosting
    const tangent = s.angle - JSON.parse(sim.sensors())[me].heading
    const backwards = s.vx * Math.cos(tangent) + s.vy * Math.sin(tangent) < -35
    hud.notice.textContent =
      s.finished != null
        ? 'Finished · Waiting for rivals'
        : backwards
          ? 'Wrong way'
          : now < bannerUntil
            ? status
            : ''
    if (now - lastPlot > 85) {
      plot(hud.map, track, stage.points, data, me)
      lastPlot = now
    }
  }
  function draw(now) {
    if (closed || done) return
    const dt = clamp(now - last, 0, 180)
    last = now
    frame = requestAnimationFrame(draw)
    const live = ctrl.read()
    if (paused && !online) return
    const input = paused ? empty() : live
    if (resetRequested) input.reset = true
    if (online && (now - sentAt >= 33 || resetRequested)) {
      online.send({ type: 'input', ...input })
      sentAt = now
      resetRequested = false
    }
    elapsed += dt
    while (elapsed >= stepMs) {
      elapsed -= stepMs
      if (!online && countdown > 0) {
        if (++latestTick === 60) {
          countdown--
          latestTick = 0
        }
        continue
      }
      if (countdown > 0) continue
      if (online && sim.tick >= latestTick + Math.min(10, 4 + Math.round(ping * 0.03))) continue
      sim.step(me, input.turn, input.throttle, input.boost, input.reset)
      resetRequested = false
      if (trial && sim.tick % 6 === 0) {
        data = JSON.parse(sim.ships())
        ghostFrame()
      }
    }
    data = JSON.parse(sim.ships())
    const tick = online ? latestTick : sim.tick
    if (online) {
      const amount = 1 - Math.exp(-dt * 0.029)
      display = data.map((s, i) => {
        const a = display[i]
        if (Math.hypot(a.x - s.x, a.y - s.y) > 140) return s
        return {
          ...s,
          x: a.x + (s.x - a.x) * amount,
          y: a.y + (s.y - a.y) * amount,
          angle: a.angle + angleDelta(a.angle, s.angle) * amount,
        }
      })
    } else display = data
    const s = data[me],
      speed = Math.hypot(s.vx, s.vy)
    const gates = track.gates?.length ? JSON.parse(sim.gates()) : []
    stage.draw(display, dt / 1000, now, ghostAt(best, tick), gates)
    headsUp(s, tick, now, speed)
    audio.drive(speed / 615, input.throttle, s.boosting)
    if (!online && s.finished != null) finish()
  }
  frame = requestAnimationFrame(draw)
  return {
    receive,
    close() {
      if (closed) return
      closed = true
      cancelAnimationFrame(frame)
      abort.abort()
      sim.free()
    },
  }
}
