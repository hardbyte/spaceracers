import { icon, escapeHTML as esc, toast } from './ui.js'
import { profile, player, saveProfile } from './storage.js'
import { bots, shipArt } from './ships.js'
import { courses, startClassic } from './classic.js'
import { startRace } from './race.js'
import { arenaPicker, arenaStage } from './arena/setup.js'
import { playArena, fleet } from './arena/play.js'

// The static distribution has no room API. A query parameter enables the
// same peer transport for local rehearsals against the native development host.
let peerMode =
  document.documentElement.dataset.network === 'peer' ||
  new URLSearchParams(location.search).get('network') === 'peer'
const api = new URL(document.documentElement.dataset.server || './', location.href)

export function multiplayer({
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
  onDispose,
}) {
  let socket, timer, heartbeat, room, race
  const $ = (selector) => root.querySelector(selector)
  function send(event) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event))
  }
  function drop() {
    clearTimeout(timer)
    clearInterval(heartbeat)
    race = null
    room = null
    if (socket) {
      socket.onclose = null
      socket.onmessage = null
      socket.close()
      socket = null
    }
  }
  function leave() {
    drop()
    browser()
  }
  function browser() {
    show(
      'online',
      `<section class="page">${header('Multiplayer', false)}
      <div class="layout online-layout">
        <div class="panel room-options">
          <label class="field"><span class="eyebrow">Pilot name</span><input type="text" maxlength="20" value="${esc(profile.name)}" id="callsign"></label>
          <button class="btn primary" id="create">${icon('plus')} Create room</button>
          <button class="btn" id="create-arena">${icon('salvage')} Host Salvage</button>
          <div class="divider">or join by code</div>
          <form class="row" id="join">
            <input type="text" aria-label="Room code" placeholder="A4F7HQ" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="6" minlength="6" required value="${esc(code || '')}">
            <button class="btn">Join ${icon('arrow')}</button>
          </form>
          ${
            document.documentElement.dataset.network === 'peer'
              ? ''
              : `<button class="btn" id="network-mode">
            ${icon(peerMode ? 'globe' : 'people')}${peerMode ? 'Use game server' : 'Use browser hosting'}
          </button>`
          }
        </div>
        ${
          peerMode
            ? `<div class="panel stack peer-info">
          <div class="eyebrow">Browser multiplayer</div>
          <h2>Invite your crew</h2>
          <p>Create a room and share the six-character code or invite link. Your browser hosts the match, so keep this tab open until the finish.</p>
          <p>Invite up to seven friends for a race, or five for Salvage. Anyone with the code can join before you start.</p>
          <p class="muted">PeerJS helps players connect over WebRTC. Your network address may be visible to other pilots. Some networks block direct connections.</p>
        </div>`
            : `<div class="panel"><div class="panel-head"><h2>Public rooms</h2><button class="icon-btn" aria-label="Refresh rooms" id="refresh">${icon('refresh')}</button></div>
        <div id="rooms" aria-live="polite"></div></div>`
        }
      </div>
    </section>`,
      home,
    )
    const list = $('#rooms')
    let request = 0
    async function refresh() {
      const n = ++request
      list.textContent = 'Checking for open rooms…'
      try {
        const res = await fetch(new URL('rooms', api), {
          cache: 'no-store',
          signal: AbortSignal.timeout(6000),
        })
        if (!res.ok) throw new Error()
        const rooms = await res.json()
        if (!list.isConnected || n !== request) return
        list.innerHTML = rooms.length
          ? rooms
              .map(
                (r) => `<button class="room-row" data-code="${esc(r.code)}">
          <span><b>${esc(r.trackName)}</b><small>${esc(r.code)} · ${r.classic ? 'Classic' : (r.arena ? 'Salvage · ' : '') + r.bots + ' AI'}</small></span>
          <span>${icon('people')} ${r.players}/${r.capacity} ${icon('right')}</span></button>`,
              )
              .join('')
          : `<div class="empty">${icon('globe')}<b>No open rooms</b><p>Create a public room or join a friend by code.</p></div>`
      } catch {
        if (n === request) list.textContent = 'Room list unavailable. Check the connection and refresh.'
      }
    }
    const name = $('#callsign')
    if ($('#network-mode'))
      $('#network-mode').onclick = () => {
        const value = name.value
        peerMode = !peerMode
        const url = new URL(location.href)
        if (peerMode) url.searchParams.set('network', 'peer')
        else url.searchParams.delete('network')
        history.replaceState(null, '', url)
        browser()
        $('#callsign').value = value
      }
    function identity() {
      if (!name.value.trim()) {
        name.focus()
        toast('Enter a pilot name.')
        return false
      }
      profile.name = name.value.trim()
      saveProfile()
      return true
    }
    $('#create').onclick = () => {
      if (identity())
        setup({
          exit: browser,
          peerMode,
          createClassic: (classic, isPublic) => connect({ type: 'createClassic', classic, public: isPublic }),
          create: (track, isPublic, count) =>
            connect({ type: 'create', track, public: isPublic, bots: count }),
        })
    }
    $('#create-arena').onclick = () => {
      if (identity()) chooseArena()
    }
    function join(value) {
      if (identity()) connect({ type: 'join', code: value.toUpperCase() })
    }
    if (list)
      list.onclick = (e) => {
        const item = e.target.closest('[data-code]')
        if (item) join(item.dataset.code)
      }
    $('#join').onsubmit = (e) => {
      e.preventDefault()
      join(e.target.querySelector('input').value.trim())
    }
    if (list) {
      $('#refresh').onclick = refresh
      refresh()
    }
    if (code) {
      code = null
      name.focus()
      name.select()
    }
  }
  function chooseArena(initial) {
    arenaPicker({
      root,
      show,
      header,
      controls,
      exit: browser,
      onDispose,
      initial,
      peerMode,
      create: (arena, isPublic) => connect({ type: 'createArena', arena, public: isPublic }),
    })
  }
  async function connect(command) {
    show('online', `<section class="page">${header('Connecting…', false)}</section>`, leave)
    const url = new URL('ws', api)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const fail = (message) => {
      leave()
      toast(message)
    }
    const waiting = $('.page')
    try {
      if (peerMode) {
        const { openPeerSocket } = await import('./peer.js')
        if (!waiting.isConnected) return
        socket = openPeerSocket(command)
      } else socket = new WebSocket(url)
    } catch {
      if (!waiting.isConnected) return
      return fail(
        peerMode
          ? 'Could not start browser multiplayer. Check your connection.'
          : 'Multiplayer needs an active Space Racers server.',
      )
    }
    timer = setTimeout(() => fail('Connection timed out. Try again.'), peerMode ? 20000 : 8000)
    socket.onopen = () => {
      send({ ...command, player: player() })
      heartbeat = setInterval(() => send({ type: 'ping', time: performance.now() }), 2500)
    }
    socket.onclose = (event) => {
      if (room) code = room.code
      if (peerMode) return fail(event?.reason || 'The host disconnected or closed the room.')
      fail(
        room && room.phase !== 'lobby'
          ? 'Connection lost. You can rejoin if the host reopens the lobby.'
          : 'Lost the server connection. Check your connection and try again.',
      )
    }
    socket.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.type === 'error') {
        if (!room) return fail(msg.message)
        toast(msg.message)
      }
      if (msg.type === 'lobby') {
        clearTimeout(timer)
        room = msg
        if (room.phase === 'lobby') {
          race = null
          lobby()
        } else if (!race && (room.phase === 'countdown' || room.phase === 'racing')) {
          show(room.classic ? 'classic' : 'race', '')
          race = room.classic
            ? startClassic({
                root,
                index: courses.findIndex((c) => c.id === room.classic),
                exit: leave,
                online: { room, send },
              })
            : room.arena
              ? playArena({ root, map: room.arena, exit: leave, online: { room, send } })
              : startRace({
                  root,
                  track: room.track,
                  mode: 'online',
                  me: room.players.findIndex((p) => p.id === room.you),
                  racers: [...room.players, ...bots(room.bots)],
                  exit: leave,
                  online: { room, send },
                })
          onDispose(race.close)
        } else race?.receive(msg)
      } else race?.receive(msg)
    }
  }
  function lobby() {
    const host = room.you === room.host,
      capacity = room.arena ? 6 : 8 - room.bots
    const grid = room.arena ? fleet(room.players) : [...room.players, ...bots(room.bots)]
    show(
      'lobby',
      `<section class="page">${header('Race lobby', false)}
      <div class="layout">
        <div class="stage"></div>
        <div class="panel stack">
          <div class="row spread">
            <div><div class="eyebrow">${peerMode ? 'Browser' : room.public ? 'Public' : 'Private'} room</div><strong class="room-code">${esc(room.code)}</strong></div>
            <button id="invite" class="btn">${icon('copy')} Copy link</button>
          </div>
          <div class="eyebrow">Pilots · ${room.players.length} / ${capacity}</div>
          <div class="grid-list">${grid
            .map(
              (p, i) => `<div class="grid-entry">
            ${shipArt(p.skin)}<b>${esc(p.name)}${p.id === room.you ? ' (you)' : ''}</b>
            <span class="eyebrow">${room.arena ? (i % 2 ? 'Blue ' : 'Red ') : ''}${p.bot ? 'AI' : p.id === room.host ? 'Host' : ''}</span></div>`,
            )
            .join('')}</div>
          ${host ? `<button class="btn primary" id="start">Start ${room.arena ? 'round' : 'race'} ${icon('double')}</button>` : '<p class="muted">Waiting for the host to start…</p>'}
          <button id="leave" class="btn">Leave room</button>
        </div>
      </div>${controls()}
    </section>`,
      leave,
    )
    $('.stage').replaceWith(
      room.classic
        ? classicStage(
            courses.findIndex((c) => c.id === room.classic),
            false,
          )
        : room.arena
          ? arenaStage(room.arena)
          : courseStage(room.track),
    )
    $('#invite').onclick = async () => {
      const url = new URL(location.href)
      url.hash = ''
      if (peerMode) url.searchParams.set('network', 'peer')
      url.searchParams.set('room', room.code)
      try {
        await navigator.clipboard.writeText(url.toString())
        toast('Invite link copied')
      } catch {
        window.prompt('Copy the invite link', url.toString())
      }
    }
    $('#leave').onclick = leave
    if (host) $('#start').onclick = () => send({ type: 'start' })
  }
  if (initialArena) chooseArena(initialArena)
  else browser()
}
