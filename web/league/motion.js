import { escapeHTML as esc, icon, time } from '../ui.js'
import { ArenaView } from '../arena/render.js'
import { replayRound } from '../arena/competition.js'
import { freezeArena } from '../arena/frozen.js'
import { replayShips, sampleArena } from './arena-viewer.js'
import { bindMomentCopy, momentButton, momentFallback, validateMoment } from './moment.js'
import { compareMotion, distance, orderDifference } from './motion-stats.js'
import { roster } from './roster.js'

const pilot = (id) => roster.find((c) => c.id === id)
const short = (id) => pilot(id).label.split(' ')[0]
const option = (value, label, selected) =>
  `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`
const metres = (n) => (n >= 1000 ? (n / 1000).toFixed(2) + ' km' : Math.round(n) + ' m')

// Only download the second set of decisions for spectators opening this view.
let experiment
export function motion(root, data, route, moment) {
  let stopped = false,
    dispose
  const controller = new AbortController()
  async function open() {
    if (!experiment) {
      root.innerHTML = '<div class="boot" role="status">Loading the comparison…</div>'
      const response = await fetch('../arena/frozen.json', { signal: controller.signal })
      if (!response.ok) throw Error('The frozen map recordings are unavailable.')
      const frozen = await response.json()
      if (stopped) return
      if (JSON.stringify(data.arenas.map(freezeArena)) !== JSON.stringify(frozen.arenas))
        throw Error('The starting positions differ. Refresh the page to load the latest recordings.')
      experiment = { ...compareMotion(data, frozen), frozen }
    }
    const pair = experiment.pairs.find((p) => p.route === route) ?? experiment.featured
    dispose = show(root, data, experiment, pair, moment)
  }
  open().catch((error) => {
    if (stopped) return
    root.innerHTML = `<div class="copy-page"><h2>Comparison unavailable</h2><p>${esc(error.message)}</p><a href="#cup" class="btn">Salvage Cup</a></div>`
  })
  return () => {
    stopped = true
    controller.abort()
    dispose?.()
  }
}

function comparisons(pairs, arenas, active) {
  function score(ids, [a, b]) {
    const winner = a === b ? null : pilot(ids[Number(a < b)])
    return `<b style="color:${winner?.color ?? 'var(--cream)'}">${a}–${b}</b>`
  }
  return `<section class="motion-catalog">
    <h2>Compare every round</h2>
    <p>Choose a round to watch both runs. The winner’s colour marks each score. Draws are white.</p>
    <div class="motion-grid">${pairs
      .filter((pair) => pair.index === 0)
      .map(({ teams }) => {
        const matches = pairs.filter((p) => p.teams === teams)
        const totals = [0, 1].map((i) => [0, 1].map((j) => matches.reduce((v, p) => v + p.scores[i][j], 0)))
        return `<div class="board">
        <h3>${teams.map((id) => `<span style="color:${pilot(id).color}">${esc(short(id))}</span>`).join(' vs ')}</h3>
        <div class="motion-row"><span>Arena</span><span></span><span>Moving</span><span>Frozen</span></div>
        ${matches
          .map(
            (
              p,
            ) => `<a class="motion-row" href="${p.route}" ${active === p.route ? 'aria-current="page"' : ''}>
          <span>${esc(arenas[p.arena].name)}</span><small>R${p.swap + 1}</small>
          ${p.scores.map((s) => score(teams, s)).join('')}${icon('play')}</a>`,
          )
          .join('')}
        <div class="motion-row"><span>Series</span><span></span>${totals.map((s) => score(teams, s)).join('')}</div>
      </div>`
      })
      .join('')}</div>
  </section>`
}

function summary({ totals, pairs, flips, ties, featured }, arenas, route) {
  const rows = Array.from(totals).sort((a, b) => b[1][0] - a[1][0])
  const change = rows.reduce((n, [, [moving, fixed]]) => n + fixed - moving, 0)
  return `<section class="motion-summary">
    <div><div class="kicker">All ${pairs.length} paired rounds</div>
      <h2>Different winners in ${flips} rounds</h2>
      <p>Another ${ties} ${ties === 1 ? 'round switched' : 'rounds switched'} between a win and a draw. Across all maps, the fleets banked ${change === 0 ? 'the same number of' : Math.abs(change) + (change > 0 ? ' more' : ' fewer')} points with the obstacles frozen.</p>
      <a href="${featured.route}">Watch the biggest reversal ${icon('arrow')}</a>
    </div>
    <div class="board"><table aria-label="Points with and without motion">
      <thead><tr><th scope="col">Captain</th><th scope="col">Moving</th><th scope="col">Frozen</th><th scope="col">Change</th></tr></thead>
      <tbody>${rows.map(([id, [a, b]]) => `<tr><th scope="row" style="color:${pilot(id).color}">${esc(pilot(id).label)}</th><td>${a}</td><td>${b}</td><td>${b > a ? '+' : ''}${b - a}</td></tr>`).join('')}</tbody>
    </table><p>Change shows points gained or lost after freezing the map.</p></div>
  </section>
  ${comparisons(pairs, arenas, route)}
  <section class="motion-method">
    <h3>How the comparison works</h3>
    <p>Each captain played every opponent twice per arena, once from each station. The second tournament used the same three programs, ships, cores and clocks. Each obstacle stayed at its exact starting position. The captains chose fresh orders every second using the new state.</p>
    <p>Only the moving rounds count toward the Cup. These results describe one submitted program per model across four arenas.</p>
    <div class="cup-links"><a href="../arena/results.json" download>Moving rounds ${icon('download')}</a><a href="../arena/frozen.json" download>Frozen rounds ${icon('download')}</a><a href="#format">Rules ${icon('arrow')}</a></div>
  </section>`
}

function show(root, data, experiment, pair, moment) {
  const { arena, swap, route } = pair
  const maps = [data.arenas[arena], experiment.frozen.arenas[arena]]
  const teams = pair.teams.map(pilot)
  const rounds = pair.rounds.map((r, i) => replayRound(maps[i], r, swap))
  const ships = replayShips(teams, swap)
  const palette = [teams[swap].color, teams[1 - swap].color]
  const limit = maps[0].seconds * 60
  const start = validateMoment(route, moment, limit, ships.length)
  const reduced = matchMedia('(prefers-reduced-motion:reduce)').matches
  const $ = (s) => root.querySelector(s)
  const fields = pair.teams.join('/')
  root.innerHTML = `<a class="back-link" href="#cup">${icon('back')} Salvage Cup</a>
  <div class="motion-intro">
    <h1>Moving <em>vs</em> frozen</h1>
    <p>One clock, two runs. See how each fleet changes its orders when the obstacles stop moving.</p>
  </div>
  <section class="motion-player board" aria-label="Synchronized replays">
    <div class="motion-filter">
      <select aria-label="Matchup" id="duo">${data.matches.map((m) => option(m.teams.join('/'), m.teams.map(short).join(' vs '), m.teams.join('/') === fields)).join('')}</select>
      <select aria-label="Arena" id="arena">${data.arenas.map((a, i) => option(i, a.name, i === arena)).join('')}</select>
      <div class="heat-links">${[0, 1].map((i) => `<a href="#motion/${fields}/${2 * arena + i}" class="${swap === i ? 'chosen' : ''}">Round ${i + 1}</a>`).join('')}</div>
      <div class="switch">${momentButton}</div>
    </div>
    ${momentFallback}
    <div class="parallel-runs">${['Moving', 'Frozen']
      .map(
        (kind, i) => `
      <section data-run="${i}">
        <header><h2>${kind}</h2>
        ${teams.map((t, j) => `<b style="color:${t.color}">${esc(short(t.id))} <span data-points="${j}">0</span></b>`).join('')}</header>
        <canvas aria-label="${kind} obstacle replay"></canvas>
        <footer><b></b><span></span><small></small></footer>
      </section>`,
      )
      .join('')}</div>
    <div class="transport">
      <button class="icon-btn" id="toggle"></button>
      <output id="position"></output>
      <input aria-label="Both replays" type="range" min="0" max="${limit}" step="1" value="0">
      <select aria-label="Playback speed">${[0.5, 1, 2, 4, 8].map((n) => option(n, n + '×', n === 2)).join('')}</select>
    </div>
    <div class="motion-focus">
      <select aria-label="Focus ship">${[0, 2, 4, 1, 3, 5]
        .map((i) => i ^ swap)
        .map((i) => option(i, ships[i].name, i === swap))
        .join('')}</select>
      <div class="switch"><button data-view="map">Map</button><button data-view="follow">Follow</button></div>
      <output id="gap"></output>
      <button id="split"></button>
      <button id="widest"></button>
    </div>
  </section>
  <div class="motion-result">${pair.flipped ? 'The winner changed. ' : pair.tieChanged ? 'One run ended in a draw. ' : ''}Final scores for ${esc(pair.teams.map(short).join(' vs '))} · ${pair.scores[0].join('–')} moving · ${pair.scores[1].join('–')} frozen
    <a href="${route.replace('#motion/', '#salvage/')}">Full Cup replay ${icon('arrow')}</a>
  </div>
  ${summary(experiment, data.arenas, route)}`

  for (const link of root.querySelectorAll('a[href="' + route + '"]'))
    link.onclick = () => {
      if (location.hash === route)
        $('.motion-player').scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' })
    }

  function changeMatch() {
    location.hash = 'motion/' + $('#duo').value + '/' + (2 * Number($('#arena').value) + swap)
  }
  $('#duo').onchange = $('#arena').onchange = changeMatch
  const views = rounds.map((round, i) => {
    const pane = $('[data-run="' + i + '"]')
    const canvas = pane.querySelector('canvas')
    const scene = new ArenaView(canvas, maps[i], ships, palette)
    return { round, canvas, scene, pane }
  })

  const play = $('#toggle'),
    slider = $('.transport input'),
    ship = $('.motion-focus select')
  let slot = start?.ship ?? swap,
    tick = start?.tick ?? 0,
    rate = 2,
    follow = start?.view === 'follow',
    playing = !start && !reduced,
    active = true,
    raf,
    last = performance.now()

  function draw(now) {
    if (!active) return
    if (playing) {
      tick = Math.min(limit, tick + Math.min(150, Math.max(0, now - last)) * 0.06 * rate)
      if (tick >= limit) {
        playing = false
        button()
      }
    }
    last = now
    slider.value = tick
    $('#position').textContent = time(tick)
    const positions = views.map((view) => {
      const { round, pane, scene } = view
      const { sceneState: s, index, orders } = sampleArena(round, tick)
      const order = orders[slot % 2][slot >> 1]
      view.positions = s.ships
      const history = follow
        ? null
        : round.frames.slice(Math.max(0, index - 80), index + 1).map((f) => f.ships[slot])
      scene.draw(s, slot, !follow, order.target, false, history)
      for (const i of [0, 1]) pane.querySelector('[data-points="' + i + '"]').textContent = s.scores[i ^ swap]
      const focus = s.ships[slot]
      pane.querySelector('footer span').textContent =
        tick >= limit
          ? 'Full time'
          : (order.target < 0 ? 'Home' : 'Signal ' + (order.target + 1)) + (order.boost ? ' · Boost' : '')
      pane.querySelector('footer small').textContent = focus.banked + ' banked'
      return focus
    })
    $('#gap').textContent = metres(distance(...positions)) + ' apart'
    if (playing) raf = requestAnimationFrame(draw)
  }
  function button() {
    play.setAttribute('aria-label', playing ? 'Pause' : tick >= limit ? 'Replay' : 'Play')
    play.innerHTML = icon(playing ? 'pause' : tick >= limit ? 'refresh' : 'play')
  }
  function redraw() {
    cancelAnimationFrame(raf)
    button()
    last = performance.now()
    draw(last)
  }
  function seek(to) {
    tick = to
    playing = false
    redraw()
  }
  play.onclick = () => {
    if (tick >= limit) tick = 0
    playing = !playing
    redraw()
  }
  slider.oninput = () => seek(slider.valueAsNumber)
  $('.transport select').onchange = (e) => {
    rate = Number(e.target.value)
  }
  function focus(index) {
    ship.value = slot = index
    const { first, gap, when } = orderDifference(rounds, slot)
    const split = $('#split'),
      widest = $('#widest')
    split.disabled = first === null
    split.textContent =
      first === null ? 'Same orders throughout' : 'First different order · ' + time(first).slice(0, 5)
    split.onclick = () => seek(first)
    widest.textContent = 'Widest gap · ' + metres(gap)
    widest.disabled = gap === 0
    widest.onclick = () => seek(when)
    for (const { pane } of views) {
      const name = pane.querySelector('footer b')
      name.textContent = ships[slot].name
      name.style.color = palette[slot % 2]
    }
    redraw()
  }
  ship.onchange = () => focus(Number(ship.value))
  function camera(mode) {
    follow = mode === 'follow'
    for (const b of root.querySelectorAll('[data-view]')) {
      const selected = b.dataset.view === mode
      b.classList.toggle('chosen', selected)
      b.setAttribute('aria-pressed', String(selected))
      b.onclick = () => {
        camera(b.dataset.view)
        redraw()
      }
    }
  }
  camera(follow ? 'follow' : 'map')
  const observer = new ResizeObserver(() => {
    if (active && !playing) redraw()
  })
  for (const view of views) {
    const { canvas, scene } = view
    canvas.onclick = (event) => {
      if (follow || !scene.camera) return
      const [x, y] = scene.worldAt(event)
      const nearest = view.positions
        .map((p, i) => ({ i, d: distance(p, { x, y }) }))
        .sort((a, b) => a.d - b.d)[0]
      if (nearest.d * scene.camera.scale < 24) focus(nearest.i)
    }
    for (const image of scene.images)
      image.onload = () => {
        if (active && !playing) redraw()
      }
    observer.observe(canvas)
  }
  bindMomentCopy(root, route, () => ({ tick, ship: slot, view: follow ? 'follow' : 'map' }))
  focus(slot)
  if (start) $('.motion-player').scrollIntoView({ block: 'center', behavior: 'instant' })
  return () => {
    active = false
    cancelAnimationFrame(raf)
    observer.disconnect()
  }
}
