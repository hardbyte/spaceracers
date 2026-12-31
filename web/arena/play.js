import { ArenaSimulation } from '../pkg/engine.js'
import { controls, showTouch, touchPad } from '../controls.js'
import { player, profile, saveProfile } from '../storage.js'
import { audio } from '../audio.js'
import { icon, escapeHTML as esc } from '../ui.js'
import { ArenaView, plotArena, sides } from './render.js'
import { publicState, validateFleet } from './competition.js'

export function fleet(players = [], opponent) {
  return Array.from({ length: 6 }, (_, slot) => {
    const pilot = players[slot]
    if (pilot) return pilot.connected === false ? { ...pilot, bot: true, takeover: true } : pilot
    const team = slot % 2,
      index = slot >> 1
    const id = team && opponent ? opponent.label.split(' ')[0] : team ? 'Blue' : 'Red'
    return {
      name: id + ' ' + (index + 1),
      bot: true,
      connected: true,
      skin: {
        color: sides[team],
        accent: '#fff2df',
        pattern: index,
        hull: team && opponent ? opponent.hull : team,
      },
    }
  })
}
function clock(ticks) {
  const seconds = Math.max(0, Math.ceil(ticks / 60))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

function layout(map, me, touch) {
  return `<section class="race-view arena-play${touch ? ' touch' : ''}" aria-label="Salvage">
    <canvas id="world" aria-label="${esc(map.name)} arena"></canvas>
    <div class="salvage-score">
      ${[0, 1].map((i) => `<div style="--team:${sides[i]}"><small>${i === me % 2 ? 'Allies' : 'Rivals'}</small><b id="score${i}">0</b></div>`).join(`<strong id="arena-clock">${clock(map.seconds * 60)}</strong>`)}
    </div>
    <div class="race-menu"><span id="latency"></span><button class="icon-btn" id="pause" aria-label="Game menu">${icon('pause')}</button></div>
    <div class="cargo"><span>${icon('salvage')}<b id="cargo">Empty</b></span><small id="flight-status">Find a core</small></div>
    <button class="hud map-hud" id="tactics" aria-label="Tactical map" title="Tactical map (M)">
      <canvas id="minimap" width="440" height="270"></canvas>
      <span>${icon('track')} ${touch ? 'Map' : 'Tactical map <kbd>M</kbd>'}</span>
    </button>
    <div class="orders-bar" hidden>
      <span>Choose a core or return home</span>
      <select id="destination" aria-label="Flight target">
        <option value="-1">Home station</option>
        ${map.nodes.map((p, i) => `<option value="${i}">Signal ${i + 1} · ${p.value} pts</option>`).join('')}
      </select>
      <button class="btn primary" id="confirm-flight">Go ${icon('arrow')}</button>
      <button class="icon-btn" id="close-map" aria-label="Close map">${icon('close')}</button>
    </div>
    <div class="speed-hud"><div><strong id="speed">0</strong> <i>m/s</i></div>
      <div class="fuel"><div id="energy"></div></div>
      <small>${icon('bolt')} Boost ${touch ? '' : '<kbd>Space</kbd>'}</small>
    </div>
    <div class="countdown" aria-live="polite"></div>
    <div class="notice" role="status"></div>
    ${touchPad(touch)}
    <div class="shade" hidden></div>
  </section>`
}

const neutral = () => ({ turn: 0, throttle: 0, boost: false, reset: false })

export function playArena({ root, map, exit, restart, test = false, online, opponent }) {
  const players = online?.room.players || [{ ...player(), connected: true }]
  const racers = fleet(players, opponent)
  const me = online ? players.findIndex((p) => p.id === online.room.you) : 0
  const side = me % 2,
    limit = map.seconds * 60
  const sim = new ArenaSimulation(JSON.stringify(map))
  root.innerHTML = layout(map, me, showTouch())
  const $ = (s) => root.querySelector(s)
  const stage = new ArenaView($('#world'), map, racers)
  const abort = new AbortController(),
    signal = abort.signal
  const ctrl = controls(root, signal, toggle)
  const shade = $('.shade'),
    view = $('.arena-play'),
    orderBar = $('.orders-bar'),
    destination = $('#destination')
  const hud = {
    score: [$('#score0'), $('#score1')],
    clock: $('#arena-clock'),
    energy: $('#energy'),
    cargo: $('#cargo'),
    flight: $('#flight-status'),
    speed: $('#speed'),
    notice: $('.notice'),
    count: $('.countdown'),
    plot: $('#minimap'),
  }
  let frame,
    paused = false,
    done = false,
    closed = false,
    wide = false,
    reset = false
  let target = null,
    last = performance.now(),
    elapsed = 0,
    sentAt = -Infinity,
    lastPlot = -Infinity,
    noticeUntil = 0
  let countdown = test ? 60 : 180,
    prevCount,
    latest = 0,
    ping = 0
  let state = JSON.parse(sim.state()),
    rivalOrders,
    oldMine = state.ships[me]
  let confirmed = state,
    previousCargo = state.ships[me]
  const setTimer = (ticks) => {
    countdown = ticks
  }
  function goal() {
    if (target != null) return target
    const s = state.ships[me]
    if (s.cargo) return -1
    let best = Infinity,
      result = -1
    for (const [i, n] of map.nodes.entries()) {
      const cost = Math.hypot(s.x - n.x, s.y - n.y) + state.cooldowns[i] * 10
      if (cost < best) {
        best = cost
        result = i
      }
    }
    return result
  }
  function showMap(visible) {
    if (done || paused) return
    wide = visible
    ctrl.clear()
    view.classList.toggle('arena-map', wide)
    orderBar.hidden = !wide
    if (wide) destination.value = String(goal())
    else $('#tactics').blur()
  }
  function focus(id) {
    target = id
    showMap(false)
    audio.play('select')
    sentAt = -Infinity
  }
  $('#tactics').onclick = () => showMap(true)
  $('#confirm-flight').onclick = () => focus(Number(destination.value))
  $('#close-map').onclick = () => showMap(false)
  $('#world').onclick = (e) => {
    if (!wide || !stage.camera) return
    const [x, y] = stage.worldAt(e)
    const sites = [map.bases[side], ...map.nodes.map((n) => [n.x, n.y])]
    const distances = sites.map(([a, b]) => Math.hypot(a - x, b - y))
    const nearest = Math.min(...distances),
      i = distances.indexOf(nearest)
    if (nearest < Math.max(i ? 180 : 380, 24 / stage.camera.scale)) focus(i - 1)
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.code !== 'KeyM') return
      e.preventDefault()
      showMap(!wide)
    },
    { signal },
  )
  window.addEventListener('blur', () => ctrl.clear(), { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      ctrl.clear()
      if (document.hidden && !online && !paused && !done) {
        showMap(false)
        toggle()
      }
    },
    { signal },
  )
  function exitLabel() {
    return online ? 'Leave room' : test ? 'Back to editor' : 'Salvage setup'
  }
  function toggle() {
    if (done || closed) return
    if (wide) {
      showMap(false)
      return
    }
    paused = !paused
    ctrl.clear()
    last = performance.now()
    shade.hidden = !paused
    if (!online) audio.scene(paused ? 'pause' : 'race')
    if (!paused) {
      shade.replaceChildren()
      return
    }
    shade.innerHTML = `<div class="panel race-panel stack">
      <h2>${online ? 'Game menu' : 'Paused'}</h2>
      <p>${online ? 'The round continues while this menu is open.' : 'Resetting loses your current cargo.'}</p>
      <button class="btn primary" id="resume">${icon('play')} Resume</button>
      ${online ? '' : '<button class="btn" id="restart">Restart round</button>'}
      <button class="btn" id="recover">Reset at station</button>
      <button class="btn" id="sound">${profile.muted ? 'Unmute' : 'Mute'} audio</button>
      <button class="btn" id="exit">${exitLabel()}</button></div>`
    $('#resume').onclick = toggle
    $('#resume').focus({ preventScroll: true })
    if (!online) $('#restart').onclick = restart
    $('#recover').onclick = () => {
      reset = true
      target = null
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
  $('#pause').onclick = toggle
  function results() {
    const host = online && online.room.host === online.room.you
    const delta = state.scores[side] - state.scores[1 - side]
    shade.hidden = false
    shade.innerHTML = `<div class="panel race-panel stack">
      <div class="eyebrow">${esc(map.name)} · Salvage</div>
      <h2>${delta === 0 ? 'Draw' : delta > 0 ? 'Victory' : 'Defeat'}</h2>
      <div class="bank-scores">${state.scores.map((n, i) => `<strong style="color:${sides[i]}">${n}</strong>`).join(' – ')}</div>
      <div class="standings">${[0, 2, 4, 1, 3, 5]
        .map(
          (slot) => `<div class="finish-row ${slot === me ? 'you' : ''}">
        <span class="swatch" style="background:${sides[slot % 2]}"></span><b>${esc(racers[slot].name)}${slot === me ? ' (you)' : racers[slot].takeover ? ' · AI takeover' : ''}</b><span>${state.ships[slot].banked} pts</span></div>`,
        )
        .join('')}</div>
      ${online ? (host ? '<button id="rematch" class="btn primary">Open rematch lobby</button>' : '<p>Waiting for the host to reopen the lobby.</p>') : '<button id="again" class="btn primary">Play again</button>'}
      <button class="btn" id="exit">${exitLabel()}</button></div>`
    if (host) $('#rematch').onclick = () => online.send({ type: 'rematch' })
    if (!online) $('#again').onclick = restart
    $('#exit').onclick = exit
  }
  function finish() {
    done = true
    ctrl.clear()
    cancelAnimationFrame(frame)
    audio.scene('results')
    audio.play('finish')
    hud.clock.textContent = '0:00'
    results()
  }
  function receive(msg) {
    if (closed) return
    if (msg.type === 'lobby') {
      online.room = msg
      if (done) results()
      else
        for (const [slot, p] of fleet(msg.players).entries()) {
          if (p.takeover) racers[slot] = p
        }
    } else if (msg.type === 'pong') {
      ping = Math.max(0, performance.now() - msg.time)
      $('#latency').textContent = Math.round(ping) + ' ms'
    } else if (msg.type === 'countdown') setTimer(Math.round(msg.ms * 0.06))
    else if (msg.type === 'arenaState' && !done) {
      state = confirmed = msg.state
      latest = state.tick
      if (latest > 0) countdown = 0
      sim.restore(JSON.stringify(state))
      if (msg.done) finish()
    }
  }
  function step(input) {
    if (!online && opponent && sim.tick % 60 === 0) {
      const snapshot = publicState(JSON.parse(sim.state()))
      rivalOrders = validateFleet(opponent.command({ team: 1, map, state: snapshot }), map)
    }
    const commands = Array(6).fill(null)
    if (rivalOrders)
      rivalOrders.forEach((order, i) => {
        commands[2 * i + 1] = order
      })
    if (online) {
      for (const [slot, p] of online.room.players.entries()) {
        if (!p.connected) continue
        const s = state.ships[slot]
        commands[slot] = s.target >= -1 ? { target: s.target, boost: s.boosting } : neutral()
      }
    }
    commands[me] = input
    sim.advance(JSON.stringify(commands), 1)
  }
  function draw(now) {
    if (closed || done) return
    frame = requestAnimationFrame(draw)
    const dt = clampTime(now - last)
    last = now
    const manual = ctrl.read(state.ships[me])
    if (paused && !online) return
    if (reset) manual.reset = true
    if (!wide && !paused && (manual.turn || manual.throttle || manual.reset)) target = null
    const input = paused ? neutral() : target != null ? { target, boost: true } : wide ? neutral() : manual
    if (online && (now - sentAt >= 33 || reset)) {
      online.send({ type: 'input', ...neutral(), ...input })
      sentAt = now
      reset = false
    }
    elapsed += (dt * 60) / 1000
    while (elapsed >= 1) {
      elapsed--
      if (countdown > 0) {
        if (!online) countdown--
        continue
      }
      if (online && sim.tick >= latest + Math.min(9, 3 + Math.round(0.03 * ping))) continue
      step(input)
      reset = false
    }
    state = JSON.parse(sim.state())
    // Predictions are for drawing. Only a confirmed pickup or delivery may
    // change the pilot's destination or bank points in the multiplayer HUD.
    if (!online) confirmed = state
    const delivered = confirmed.ships[me]
    const tick = online ? latest : state.tick
    const s = state.ships[me],
      speed = Math.hypot(s.vx, s.vy)
    const count = Math.ceil(countdown / 60)
    if (count !== prevCount) {
      audio.play(count ? 'tick' : 'go')
      hud.count.textContent = count || 'GO!'
      prevCount = count
    }
    if (tick > 40) hud.count.textContent = ''
    if (delivered.cargo && !previousCargo.cargo) {
      if (target != null) target = -1
      hud.notice.textContent = 'Core secured · Return home'
      noticeUntil = now + 1500
      audio.play('save')
    } else if (delivered.banked > previousCargo.banked) {
      if (target === -1) target = null
      hud.notice.textContent = '+' + (delivered.banked - previousCargo.banked) + ' banked'
      noticeUntil = now + 1800
      audio.play('lap')
    }
    if (now > noticeUntil) hud.notice.textContent = ''
    if (s.boosting && !oldMine.boosting) audio.play('boost')
    if (Math.hypot(oldMine.vx, oldMine.vy) > speed + 100) audio.play('crash')
    oldMine = s
    previousCargo = delivered
    audio.drive(speed / 980, manual.throttle || Number(target != null), s.boosting)
    hud.score.forEach((el, i) => {
      el.textContent = confirmed.scores[i]
    })
    hud.clock.textContent = clock(limit - tick)
    hud.speed.textContent = Math.round(speed)
    hud.cargo.textContent = delivered.cargo ? 'Core · ' + delivered.cargo + ' pts' : 'Empty'
    const wait = target != null && target >= 0 ? Math.ceil(confirmed.cooldowns[target] / 60) : 0
    const order =
      delivered.cargo || target === -1
        ? 'Return home'
        : target == null
          ? 'Find a core'
          : wait
            ? 'Ready in ' + wait + 's'
            : 'Signal ' + (target + 1)
    hud.flight.textContent = (target != null ? 'Auto · ' : '') + order
    hud.energy.style.transform = 'scaleX(' + s.energy + ')'
    if (now - lastPlot > 75 && !wide) {
      plotArena(hud.plot, map, state, me)
      lastPlot = now
    }
    stage.draw(state, me, wide, wide ? Number(destination.value) : goal(), wide)
    if (!online && tick >= limit) finish()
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
function clampTime(t) {
  return Math.min(Math.max(t, 0), 180)
}
