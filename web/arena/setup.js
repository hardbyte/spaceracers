import { icon, escapeHTML as esc } from '../ui.js'
import { loadArenas, saveArenas, profile } from '../storage.js'
import { sky } from '../graphics.js'
import { entries } from '../blood/entries.js'
import { arenas } from './maps.js'
import { plotArena, previewWalls } from './render.js'
import { captains } from './captains.js'
import { openArenaEditor } from './editor.js'
import { playArena } from './play.js'

export function arenaStage(map, selectable = false) {
  const stage = document.createElement('div')
  stage.className = 'stage arena-stage'
  const arrow = (key, label) =>
    selectable
      ? `<button data-dir="${key}" class="icon-btn" aria-label="${label} arena">${icon(key)}</button>`
      : ''
  const moving = map.walls.filter((w) => w.travel.some(Boolean)).length
  stage.innerHTML = `<div class="stage-info">${arrow('left', 'Previous')}
    <div class="stage-name"><div class="eyebrow">Salvage · 3 vs 3</div><h2>${esc(map.name)}</h2></div>${arrow('right', 'Next')}</div>
    <canvas class="preview" width="850" height="475" aria-label="Arena preview"></canvas>
    <div class="stage-stats">
      <div class="stat"><span class="eyebrow">Width</span><b>${+(map.width / 1000).toFixed(2)} km</b></div>
      <div class="stat"><span class="eyebrow">Moving</span><b>${moving} hazards</b></div>
      <div class="stat"><span class="eyebrow">Time</span><b>${Math.floor(map.seconds / 60)}:${String(map.seconds % 60).padStart(2, '0')}</b></div>
    </div>`
  const bg = sky(map.theme, 920, 650)
  bg.className = 'stage-bg'
  stage.prepend(bg)
  const canvas = stage.querySelector('.preview')
  const cooldowns = map.nodes.map(() => 0)
  let start,
    last = -Infinity
  function preview(now) {
    if (!stage.isConnected) return
    start ??= now
    if (now - last > 40) {
      plotArena(canvas, map, { ships: [], cooldowns, walls: previewWalls(map, (now - start) * 0.06) })
      last = now
    }
    if (!profile.reduced) requestAnimationFrame(preview)
  }
  requestAnimationFrame(preview)
  return stage
}

export function arenaPicker({
  root,
  show,
  header,
  controls,
  exit,
  onDispose,
  create,
  host,
  initial,
  initialCaptain,
  peerMode,
}) {
  const $ = (s) => root.querySelector(s)
  let selected = initial || arenas[0],
    opponent = entries.some(({ id }) => `blood/${id}` === initialCaptain) ? initialCaptain : 'auto',
    listed = false
  function launch(map, back, test = false, rival = captains.find((c) => c.id === opponent)) {
    show('race', '')
    const session = playArena({
      root,
      map,
      exit: back,
      test,
      opponent: rival,
      restart: () => launch(map, back, test, rival),
    })
    onDispose(session.close)
  }
  function edit() {
    show('arena-editor', '')
    const cleanup = openArenaEditor({
      root,
      maps: loadArenas(),
      presets: arenas,
      save: (maps) => {
        if (!saveArenas(maps)) return false
        selected = maps.at(-1) || arenas[0]
        return true
      },
      test: (map, resume) => {
        onDispose(null)
        launch(
          map,
          () => {
            show('arena-editor', '')
            onDispose(cleanup)
            resume()
          },
          true,
        )
      },
      exit: draw,
    })
    onDispose(cleanup)
  }
  function draw() {
    const all = [...arenas, ...loadArenas()]
    let index = Math.max(
      0,
      all.findIndex((m) => JSON.stringify(m) === JSON.stringify(selected)),
    )
    show(
      'salvage',
      `<section class="page">
      ${header(create ? 'Host Salvage' : 'Salvage')}
      <div class="layout">
        <div class="stage"></div>
        <div class="panel stack salvage-panel">
          <div><h2>Bring cores home</h2>
            <p>Collect a gold core and fly it back to your station. Numbers show its value. Only banked cores count.</p></div>
          <label class="field"><span class="eyebrow">Arena</span>
          <select id="field">${all.map((m, i) => `<option value="${i}">${i >= arenas.length ? 'Custom · ' : ''}${esc(m.name)}</option>`).join('')}</select></label>
          ${
            create
              ? `${peerMode ? '<p class="tip">Invite friends by code. Keep this tab open to host the match. PeerJS connects pilots over WebRTC.</p>' : `<label class="option">List in public rooms<input id="listed" type="checkbox" ${listed ? 'checked' : ''}></label>`}
            <p>Up to six pilots. Players alternate teams as they join. Autopilots fill the remaining slots.</p>`
              : `<label class="field"><span class="eyebrow">Rival captain</span>
            <select id="captain"><option value="auto">Onboard AI</option>${captains.map((c) => `<option value="${c.id}">${esc(c.label)} · ${esc(c.name)}</option>`).join('')}
              <optgroup label="Blood Cup">${entries.map(({ id, label }) => `<option value="blood/${esc(id)}">${esc(label)} · Blood Cup</option>`).join('')}</optgroup></select></label>
            <p class="tip">Press M or tap the map to send your ship to a target. Steering takes back control.</p>`
          }
          <button class="btn primary" id="salvage-start">${icon(create ? 'globe' : 'play')} ${create ? 'Create room' : 'Launch squad'}</button>
          ${
            create
              ? ''
              : `<p class="tip" id="salvage-launch-status" role="status" hidden></p><div class="arena-options">
            <button class="btn" id="salvage-online">${icon('people')} Host room</button>
            <button class="btn" id="salvage-edit">${icon('edit')} Arena editor</button>
          </div>`
          }
        </div>
      </div>${controls()}</section>`,
      exit,
    )
    const start = $('#salvage-start')
    const status = $('#salvage-launch-status')
    let pending
    function resetLaunch() {
      if (!status) return
      pending = null
      start.disabled = false
      status.hidden = true
      status.textContent = ''
    }
    function change(i) {
      resetLaunch()
      index = (i + all.length) % all.length
      selected = all[index]
      $('#field').value = index
      $('.stage').replaceWith(arenaStage(selected, true))
    }
    change(index)
    $('#field').onchange = (e) => change(+e.target.value)
    root.onclick = (e) => {
      const dir = e.target.closest('[data-dir]')?.dataset.dir
      if (dir) change(index + (dir === 'left' ? -1 : 1))
    }
    if (create) {
      if (!peerMode)
        $('#listed').onchange = (e) => {
          listed = e.target.checked
        }
      start.onclick = () => create(selected, listed)
    } else {
      $('#captain').value = opponent
      $('#captain').onchange = (e) => {
        opponent = e.target.value
        resetLaunch()
      }
      start.onclick = async () => {
        if (!opponent.startsWith('blood/')) return launch(selected, draw)
        const id = opponent.slice('blood/'.length)
        const request = Symbol()
        pending = request
        start.disabled = true
        status.hidden = false
        status.textContent = 'Loading Blood Cup captain…'
        const current = () => pending === request && start.isConnected
        let rival
        try {
          const { loadCaptain } = await import('../blood/runtime.js')
          if (!current()) return
          rival = await loadCaptain(id)
        } catch {
          if (current()) {
            resetLaunch()
            status.hidden = false
            status.textContent = 'Could not load the Blood Cup captain. Try launching again.'
          }
          return
        }
        if (current()) launch(selected, draw, false, rival)
      }
      $('#salvage-online').onclick = () => host(selected)
      $('#salvage-edit').onclick = edit
    }
  }
  draw()
}
