import { startClassic, courses } from './classic.js'
import { showTouch } from './controls.js'
import init from './pkg/engine.js'
import { designDialog, drawInsignia, studio } from './insignia.js'
import { audio } from './audio.js'
import { profile, saveProfile, player, loadTracks, saveTracks, record } from './storage.js'
import { circuits, themes, movingGates } from './circuits.js'
import { pathOf, lengthOf, plot, sky } from './graphics.js'
import { bots, defaultSkin, colors, hulls, patterns, shipArt } from './ships.js'
import { icon, escapeHTML as esc, toast, time } from './ui.js'
import { openEditor } from './editor.js'
import { startRace } from './race.js'
import { multiplayer } from './online.js'
import { arenaPicker } from './arena/setup.js'

const root = document.getElementById('view')
const modal = document.getElementById('modal')
const $ = (selector) => root.querySelector(selector)
let back,
  dispose,
  custom = [],
  menuIndex = 0,
  courseIndex = 0,
  engineReady = false

function show(name, html, goBack) {
  dispose?.()
  dispose = null
  back = goBack
  modal.close()
  document.body.dataset.screen = name
  root.innerHTML = html
  root.scrollTop = 0
  root.onkeydown = null
  root.onclick = null
  root.oninput = null
  root.onchange = null
  audio.scene(name === 'race' || name === 'classic' ? 'race' : 'menu')
}

function pilot() {
  return `<button class="pilot" aria-label="Edit pilot name" title="Edit pilot name">${shipArt(profile.skin)}<span>${esc(profile.name)}</span>${icon('edit')}</button>`
}
function button(action, label, glyph, cls = 'icon-btn') {
  return `<button data-action="${action}" class="${cls}" aria-label="${label}" title="${label}">${icon(glyph)}</button>`
}
function header(title, withPilot = true) {
  return `<header class="page-head">${button('back', 'Back', 'back')}<h1>${title}</h1>${withPilot ? pilot() : ''}</header>`
}
function controls(keyboard = false) {
  if (showTouch() && !keyboard)
    return `<div class="control-guide touch-guide">${icon('ship')}${
      profile.steering === 'buttons'
        ? 'Hold Thrust and use the arrows to steer.'
        : profile.camera === 'fixed'
          ? 'Drag where you want to fly. Lift to slow.'
          : 'Hold and slide to steer on circuits. Drag where you want to fly in Classic and Salvage.'
    }</div>`
  return `<div class="control-guide">
    <span><kbd>W</kbd> Thrust</span><span><kbd>A</kbd><kbd>D</kbd> Steer</span><span><kbd>S</kbd> Brake</span>
    <span><kbd>Space</kbd> Boost</span><span><kbd>R</kbd> Reset</span><span><kbd>Esc</kbd> Menu</span>
  </div>`
}

function dialog(title, body) {
  modal.innerHTML = `<div class="panel-head"><h2 id="dialog-title">${title}</h2>${button('close', 'Close', 'close')}</div>${body}`
  modal.querySelector('[data-action=close]').onclick = () => modal.close()
  modal.showModal()
}
function rename() {
  dialog(
    'Pilot name',
    `<form class="stack">
    <label class="field"><span class="eyebrow">Shown to other racers</span>
    <input type="text" maxlength="20" value="${esc(profile.name)}" autocomplete="off" name="name" required autofocus></label>
    <button class="btn primary">Save name</button></form>`,
  )
  const field = modal.querySelector('input')
  field.select()
  modal.querySelector('form').onsubmit = (e) => {
    e.preventDefault()
    const next = field.value.trim()
    if (!next) return field.focus()
    profile.name = next
    saveProfile()
    root.querySelectorAll('.pilot span').forEach((n) => (n.textContent = next))
    modal.close()
    audio.play('save')
  }
}

function settings() {
  const range = (name, label) => `<label class="field">
    <span class="row spread"><span>${label}</span><output>${Math.round(profile[name] * 100)}%</output></span>
    <input type="range" min="0" max="100" name="${name}" value="${Math.round(profile[name] * 100)}">
  </label>`
  dialog(
    'Settings',
    `<form class="stack">
    ${range('music', 'Music')}${range('sfx', 'Sound effects')}
    <label class="option">Camera<select name="camera"><option value="chase">Chase</option><option value="fixed">North up</option></select></label>
    <label class="option">Touch controls<select name="touch"><option value="auto">Automatic</option><option value="on">Always on</option><option value="off">Off</option></select></label>
    <label class="option">Touch steering<select name="steering" aria-describedby="steer-info"><option value="drag">Easy steer</option><option value="direct">Direct drag</option><option value="buttons">Buttons</option></select></label>
    <p class="muted" id="steer-info"></p>
    <label class="option">Reduce motion<input type="checkbox" name="reduced" ${profile.reduced ? 'checked' : ''}></label>
    <details class="key-guide" ${showTouch() ? '' : 'open'}>
      <summary>Keyboard and gamepad</summary>
      ${controls(true)}
      <p class="muted">Arrow keys also work. On a gamepad, steer with the left stick and use the triggers to fly and brake. A boosts.</p>
    </details>
    ${document.fullscreenEnabled ? `<button class="btn" type="button" id="full">${icon('full')} Toggle fullscreen</button>` : ''}
    <button class="btn primary">Done</button>
  </form>`,
  )
  const form = modal.querySelector('form')
  for (const name of ['touch', 'camera', 'steering']) form.elements[name].value = profile[name]
  function explain() {
    const steering = form.elements.steering
    steering.disabled = profile.touch === 'off'
    form.querySelector('#steer-info').textContent = steering.disabled
      ? 'Touch controls are off.'
      : profile.steering === 'buttons'
        ? 'Use separate left, right and thrust buttons.'
        : 'Drag to point your ship on maps. ' +
          (profile.camera === 'fixed'
            ? 'Choose Chase for left and right steering on circuits.'
            : profile.steering === 'drag'
              ? 'In Chase, hold to fly and slide to pick a lane. Your ship follows the bends.'
              : 'In Chase, hold to fly and slide to turn without assistance.')
  }
  explain()
  form.oninput = (e) => {
    const el = e.target
    if (el.type === 'range') {
      profile[el.name] = el.valueAsNumber / 100
      el.closest('label').querySelector('output').value = el.value + '%'
      profile.muted = false
      syncSound()
    } else profile[el.name] = el.type === 'checkbox' ? el.checked : el.value
    explain()
    audio.configure(profile)
    saveProfile()
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    modal.close()
  }
  const full = form.querySelector('#full')
  if (full)
    full.onclick = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
        else await document.documentElement.requestFullscreen()
      } catch {
        full.textContent = 'Fullscreen unavailable'
      }
    }
}

function syncSound() {
  const ctl = $('[data-action=sound]')
  if (ctl) {
    ctl.innerHTML = icon(profile.muted ? 'muted' : 'sound')
    ctl.title = profile.muted ? 'Unmute' : 'Mute'
    ctl.setAttribute('aria-label', ctl.title)
  }
  const song = $('.song')
  if (song)
    song.innerHTML = `${icon('music')} ${profile.music && !profile.muted ? 'Orbital Drift' : 'Music off'}`
}

const entries = [
  ['flag', 'Quick race', () => setup()],
  ['people', 'Multiplayer', online],
  ['salvage', 'Salvage', salvage],
  ['ship', 'Ship hangar', hangar],
  ['track', 'Track editor', editor],
  ['trophy', 'Agent league', () => location.assign('league/')],
]
function home() {
  show(
    'home',
    `<section class="home">
    <div class="home-top">${pilot()}${button('sound', 'Mute', 'sound')}${button('settings', 'Settings', 'settings')}</div>
    <h1 class="title"><img src="art/wordmark.svg" alt="Space Racers"></h1>
    <nav class="main-menu" aria-label="Main menu">${entries
      .map(
        ([glyph, label], i) =>
          `<button class="choice${i === menuIndex ? ' active' : ''}" data-option="${i}">${icon(glyph)}<span>${label}</span>${icon('double')}</button>`,
      )
      .join('')}
    </nav>
    <footer class="home-foot">
      <div class="hints"><span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span><span><kbd>Enter</kbd> Select</span></div>
      <button class="song" title="Toggle music"></button>
    </footer>
  </section>`,
  )
  syncSound()
  const choices = [...root.querySelectorAll('.choice')]
  const select = (i) => {
    if (i === menuIndex) return
    choices[menuIndex].classList.remove('active')
    menuIndex = i
    choices[i].classList.add('active')
    audio.play('move')
  }
  choices.forEach((choice, i) => {
    choice.onpointerenter = () => select(i)
    choice.onfocus = () => select(i)
    choice.onclick = () => {
      select(i)
      if (!engineReady && !['ship', 'trophy'].includes(entries[i][0]))
        return toast('The race engine is still loading.')
      entries[i][2]()
    }
  })
  $('[data-action=settings]').onclick = settings
  $('[data-action=sound]').onclick = () => {
    profile.muted = !profile.muted
    audio.configure(profile)
    saveProfile()
    syncSound()
  }
  $('.song').onclick = () => {
    if (profile.muted || !profile.music) {
      profile.muted = false
      profile.music = profile.previousMusic || 0.34
    } else {
      profile.previousMusic = profile.music
      profile.music = 0
    }
    audio.configure(profile)
    saveProfile()
    syncSound()
  }
}

function hangar() {
  let skin = { ...profile.skin }
  const apply = (next) => {
    skin = next
    paint()
  }
  show(
    'hangar',
    `<section class="page">${header('Ship hangar', false)}
    <div class="layout">
      <div class="stage hangar-stage">
        <div class="stage-info">
          ${button('prev', 'Previous hull', 'left')}
          <div class="stage-name"><div class="eyebrow" id="hull-no"></div><h2></h2></div>
          ${button('next', 'Next hull', 'right')}
        </div>
        <div class="ship-preview"></div>
        <div class="hulls">${hulls.map((h, i) => `<button data-hull="${i}" aria-label="${h}"></button>`).join('')}</div>
      </div>
      <div class="panel stack cosmetics">
        ${['color', 'accent']
          .map(
            (
              k,
              i,
            ) => `<div class="field"><div class="row spread"><label class="eyebrow" for="${k}">${i ? 'Accent' : 'Body color'}</label><input id="${k}" type="color" title="Custom ${k}"></div>
          <div class="swatches">${colors.map((c) => `<button data-key="${k}" data-color="${c}" style="--swatch:${c}" aria-label="Set ${k} to ${c}"></button>`).join('')}</div></div>`,
          )
          .join('')}
        <div class="field"><div class="eyebrow">Livery</div>
          <div class="patterns">${patterns.map((p, i) => `<button data-pattern="${i}">${p}</button>`).join('')}</div>
        </div>
        <div class="patterns emblem-tools">
          <button data-action="insignia">${icon('edit')} Insignia</button>
          <button data-action="code">${icon('copy')} Ship code</button>
        </div>
        <div class="row">${button('reset', 'Restore defaults', 'refresh')}<button class="btn primary stretch" data-action="save">${icon('check')} Equip ship</button></div>
      </div>
    </div></section>`,
    home,
  )
  function paint() {
    $('.ship-preview').innerHTML = shipArt(skin)
    $('.stage-name h2').textContent = hulls[skin.hull]
    $('#hull-no').textContent = `Chassis 0${skin.hull + 1} / 04`
    for (const k of ['color', 'accent']) $('#' + k).value = skin[k]
    root.querySelectorAll('[data-hull],[data-pattern],[data-color]').forEach((el) => {
      const d = el.dataset
      if (d.hull != null) el.innerHTML = shipArt({ ...skin, hull: +d.hull })
      const active =
        d.hull != null
          ? +d.hull === skin.hull
          : d.pattern != null
            ? +d.pattern === skin.pattern
            : d.color === skin[d.key]
      el.classList.toggle('selected', active)
      el.setAttribute('aria-pressed', String(active))
      if (d.color) el.innerHTML = active ? icon('check') : ''
    })
  }
  $('.hangar-stage').prepend(skyElement(0))
  root.oninput = (e) => {
    skin[e.target.id] = e.target.value
    paint()
  }
  root.onclick = (e) => {
    const b = e.target.closest('button')
    if (!b) return
    const { action, color, key, pattern, hull } = b.dataset
    if (action === 'save') {
      profile.skin = { ...skin }
      saveProfile()
      audio.play('save')
      home()
      return
    }
    if (action === 'insignia') {
      dialog('Insignia', studio())
      return drawInsignia(modal, skin, apply)
    }
    if (action === 'code') return designDialog(modal, dialog, skin, apply)
    if (action === 'reset') skin = { ...defaultSkin }
    if (action === 'prev' || action === 'next') skin.hull = (skin.hull + (action === 'prev' ? 3 : 1)) % 4
    if (color) skin[key] = color
    if (pattern != null) skin.pattern = +pattern
    if (hull != null) skin.hull = +hull
    paint()
  }
  paint()
}

function skyElement(theme) {
  const bg = sky(theme, 920, 650)
  bg.className = 'stage-bg'
  return bg
}
function courseStage(track, selectable = false) {
  const stage = document.createElement('div')
  stage.className = 'stage course'
  const path = pathOf(track)
  const stats = [
    ['Length', (lengthOf(path) / 1000).toFixed(2) + ' km'],
    ['Boost pads', track.boosts.length],
    ['Theme', themes[track.theme].name],
  ]
  stage.innerHTML = `<div class="stage-info">
    ${selectable ? button('prev', 'Previous circuit', 'left') : ''}
    <div class="stage-name"><div class="eyebrow">${selectable ? (courseIndex >= circuits.length ? 'Custom circuit' : `Circuit 0${courseIndex + 1}`) : `${track.laps} lap${track.laps === 1 ? '' : 's'}`}</div><h2>${esc(track.name)}</h2></div>
    ${selectable ? button('next', 'Next circuit', 'right') : ''}</div>
    <canvas class="preview" width="760" height="385" aria-label="${esc(track.name)} layout"></canvas>
    <div class="stage-stats">${stats.map(([k, v]) => `<div class="stat"><span class="eyebrow">${k}</span><b>${v}</b></div>`).join('')}</div>`
  stage.prepend(skyElement(track.theme))
  plot(stage.querySelector('.preview'), track, path)
  return stage
}

function classicStage(index, selectable = true) {
  const course = courses[index]
  const stage = document.createElement('div')
  stage.className = 'stage original-stage'
  stage.innerHTML = `
    <div class="stage-info">
      ${selectable ? button('prev', 'Previous map', 'left') : ''}
      <div class="stage-name"><div class="eyebrow">${course.retreat ? 'NICTA · 2015' : 'SpaceRaceRS'}</div><h2>${esc(course.name)}</h2></div>
      ${selectable ? button('next', 'Next map', 'right') : ''}
    </div>
    <img class="map-preview" src="classic-assets/${course.skin}" alt="${esc(course.name)} map">
    <div class="stage-stats"><div class="stat"><span class="eyebrow">Format</span><b>Point to point</b></div>
    <div class="stat"><span class="eyebrow">Vehicle</span><b>${course.vehicle || 'Spaceship'}</b></div></div>`
  return stage
}

function setup(host, initialClassic = -1) {
  const all = [...circuits, ...custom]
  courseIndex = Math.min(courseIndex, all.length - 1)
  let track = { ...all[courseIndex] },
    opponents = host ? 0 : 5,
    mode = initialClassic >= 0 ? 2 : 0,
    originalIndex = Math.max(0, initialClassic),
    classic = initialClassic >= 0
  const modes = host
    ? host.peerMode
      ? [['lock', 'Invite only']]
      : [
          ['lock', 'Private'],
          ['globe', 'Public'],
        ]
    : [
        ['flag', 'Race'],
        ['clock', 'Time trial'],
        ['track', 'Classic'],
      ]
  const stepper = (key, label) => `<div class="option"><span class="eyebrow">${label}</span>
    <div class="stepper">${button(key + '-', 'Fewer ' + label, 'minus')}<b id="${key}"></b>${button(key + '+', 'More ' + label, 'plus')}</div></div>`
  function draw() {
    show(
      'setup',
      `<section class="page grid-setup">${header(host ? 'Create room' : 'Quick race')}
      <div class="layout"><div class="stage"></div>
      <div class="panel race-options">
        <div class="stack">
          <div class="segment">${modes.map(([g, l], i) => `<button data-mode="${i}">${icon(g)}${l}</button>`).join('')}</div>
          ${!host && showTouch() ? '<button class="btn first-lap" data-action="learn">' + icon('ship') + 'Try your first lap</button>' : ''}
          ${
            host
              ? `<div class="segment" role="group" aria-label="Race format">
            <button data-format="race">${icon('flag')}Circuit</button>
            <button data-format="classic">${icon('track')}Classic</button>
          </div>`
              : ''
          }
          <label class="field"><span class="eyebrow">Circuit</span><select id="course"></select></label>
          ${stepper('laps', 'Laps')}${stepper('bots', 'AI rivals')}
          <label class="option"><span class="eyebrow">Moving gates</span><input type="checkbox" id="gates"></label>
          <div id="best" class="muted"></div>
        </div>
        <button class="btn primary" data-action="launch">${host ? 'Create room' : 'Start race'} ${icon('double')}</button>
      </div></div>${controls()}</section>`,
      host?.exit || home,
    )
    function change(index) {
      const original = classic,
        list = original ? courses : all
      if (index != null) {
        const next = (index + list.length) % list.length
        if (original) originalIndex = next
        else {
          courseIndex = next
          track = { ...list[next] }
        }
      }
      $('.stage').replaceWith(original ? classicStage(originalIndex) : courseStage(track, true))
      $('#course').innerHTML = list
        .map(
          (t, i) => `<option value="${i}">${i >= circuits.length ? 'Custom · ' : ''}${esc(t.name)}</option>`,
        )
        .join('')
      $('#course').value = original ? originalIndex : courseIndex
      options()
    }
    function options() {
      const trial = !host && mode === 1,
        original = classic
      const learn = $('[data-action=learn]')
      if (learn) learn.hidden = original || trial
      root.querySelectorAll('[data-format]').forEach((el) => {
        const selected = (el.dataset.format === 'classic') === classic
        el.classList.toggle('selected', selected)
        el.setAttribute('aria-pressed', String(selected))
      })
      root.querySelectorAll('[data-mode]').forEach((el, i) => {
        el.classList.toggle('selected', i === mode)
        el.setAttribute('aria-pressed', String(i === mode))
      })
      for (const [key, n, min, max] of [
        ['laps', track.laps, 1, 5],
        ['bots', opponents, host ? 0 : 1, host ? 6 : 7],
      ]) {
        $('#' + key).textContent = n
        $('[data-action="' + key + '-"]').disabled = n === min
        $('[data-action="' + key + '+"]').disabled = n === max
      }
      $('#bots').closest('.option').hidden = trial || original
      $('#laps').closest('.option').hidden = original
      $('#gates').closest('.option').hidden = original || courseIndex >= circuits.length
      $('#gates').checked = Boolean(track.gates?.length)
      const best = trial ? record(track) : null
      $('#best').textContent = host
        ? mode === 1
          ? 'Listed in public rooms.'
          : host.peerMode
            ? 'Your browser hosts this room. Keep the tab open.'
            : 'Invite friends with a room code.'
        : trial
          ? best
            ? 'Best ghost · ' + time(best.tick)
            : 'Set a time to race your ghost.'
          : original
            ? (courses[originalIndex].description || 'Race the clock on the original SpaceRaceRS maps.') +
              ' Fly from blue to green.'
            : ''
      if (host && classic)
        $('#best').textContent +=
          ' Race from blue to green. All pilots start together and can pass through each other.'
      $('#best').hidden = !$('#best').textContent
    }
    change()
    root.onchange = (e) => {
      if (e.target.id === 'course') change(+e.target.value)
      if (e.target.id === 'gates') {
        if (e.target.checked) track.gates = movingGates(track)
        else delete track.gates
        change()
      }
    }
    root.onclick = (e) => {
      const b = e.target.closest('button')
      if (!b) return
      const { action } = b.dataset
      if (action === 'learn') return firstLap(draw)
      if (b.dataset.mode != null) {
        mode = +b.dataset.mode
        if (!host) classic = mode === 2
        return change()
      }
      if (b.dataset.format) {
        classic = b.dataset.format === 'classic'
        return change()
      }
      if (action === 'next' || action === 'prev')
        return change((classic ? originalIndex : courseIndex) + (action === 'next' ? 1 : -1))
      if (action === 'laps+' || action === 'laps-') track.laps += action === 'laps+' ? 1 : -1
      if (action === 'bots+' || action === 'bots-') opponents += action === 'bots+' ? 1 : -1
      if (action === 'launch') {
        if (host)
          return classic
            ? host.createClassic(courses[originalIndex].id, mode === 1)
            : host.create(track, mode === 1, opponents)
        if (classic) return classicTrial(originalIndex, draw)
        return solo(track, mode === 1 ? 'trial' : 'race', mode === 1 ? 0 : opponents, draw)
      }
      options()
    }
  }
  draw()
}

function firstLap(exit) {
  solo({ ...circuits[0], laps: 1 }, 'learn', 0, exit)
}

function classicTrial(index, exit) {
  show('classic', '')
  dispose = startClassic({ root, index, exit }).close
}

function solo(track, mode, count, exit) {
  const racers = [{ ...player(), connected: true }, ...bots(count)]
  const launch = () => {
    show('race', '')
    const race = startRace({ root, track, mode, racers, me: 0, exit, restart: launch })
    dispose = race.close
  }
  launch()
}

function salvage(id) {
  arenaPicker({
    root,
    initialCaptain: typeof id === 'string' ? 'blood/' + id : undefined,
    show,
    header,
    exit: home,
    controls,
    host: (map) => online(null, map),
    onDispose: (fn) => {
      dispose = fn
    },
  })
}

function online(code, initialArena) {
  multiplayer({
    root,
    show,
    header,
    home,
    setup,
    courseStage,
    classicStage,
    controls,
    code,
    initialArena,
    onDispose: (fn) => {
      dispose = fn
    },
  })
}

function editor() {
  show('editor', '')
  const cleanup = openEditor({
    root,
    tracks: custom,
    save: (tracks) => {
      if (!saveTracks(tracks)) return false
      custom = structuredClone(tracks)
      return true
    },
    exit: home,
    test: (track, resume) => {
      dispose = null
      solo(track, 'test', 0, () => {
        show('editor', '')
        dispose = cleanup
        resume()
      })
    },
  })
  dispose = cleanup
}

document.addEventListener('pointerdown', () => audio.unlock(), { capture: true })
document.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b || b.disabled) return
  if (b.classList.contains('pilot')) rename()
  if (b.dataset.action === 'back') {
    audio.play('back')
    back?.()
  } else if (!b.closest('.editor') && !b.closest('.touch-controls')) audio.play('select')
})
document.addEventListener('keydown', (e) => {
  if (!e.repeat) audio.unlock()
  if (modal.open || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
  if (e.key === 'Escape' && back) {
    e.preventDefault()
    audio.play('back')
    back()
    return
  }
  if (document.body.dataset.screen !== 'home') return
  if (['ArrowUp', 'ArrowDown', 'w', 's', 'W', 'S'].includes(e.key)) {
    e.preventDefault()
    const sign = e.key === 'ArrowUp' || e.key.toLowerCase() === 'w' ? -1 : 1
    root
      .querySelectorAll('.choice')
      [(menuIndex + sign + entries.length) % entries.length].focus({ preventScroll: true })
  }
  if (e.key === 'Enter' && !e.repeat && !e.target.closest('button')) $('.choice.active').click()
})
modal.addEventListener('click', (e) => {
  if (e.target !== modal) return
  const box = modal.getBoundingClientRect()
  if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
    modal.close()
})

audio.configure(profile)
home()
try {
  await init()
  custom = loadTracks()
  engineReady = true
  const invite = new URL(location.href).searchParams.get('room')
  const classic = courses.findIndex((c) => location.hash === '#classic/' + c.id)
  if (invite && /^[a-z0-9]{6}$/i.test(invite)) {
    const url = new URL(location.href)
    url.searchParams.delete('room')
    history.replaceState(null, '', url)
    online(invite.toUpperCase())
  } else if (classic >= 0) classicTrial(classic, () => setup(null, classic))
  else if (location.hash === '#first-lap') firstLap(() => setup())
  else if (location.hash === '#salvage') salvage()
  else if (/^#salvage\/[a-z0-9-]+$/.test(location.hash)) salvage(location.hash.split('/')[1])
  else if (location.hash === '#multiplayer') online()
} catch (err) {
  console.error(err)
  toast('Could not load the race engine. Reload to try again.')
}
