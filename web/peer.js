const ROOM_ID = 'spaceracers-v1-room-'
const GUEST_ID = 'spaceracers-v1-guest-'
const LABEL = 'spaceracers-v1'
const ROOM_CODE = /^[A-HJ-NP-Z2-9]{6}$/
const GUEST_PEER = /^spaceracers-v1-guest-[0-9a-f]{32}$/
const CONNECT_TIMEOUT = 12_000
const IDLE_TIMEOUT = 30_000
const MAX_CHANNELS = 12
const MAX_PENDING = 32
const COMMAND_BYTES = 32 * 1024
const EVENT_BYTES = 64 * 1024
const SOFT_BUFFER_LIMIT = 64 * 1024
const HARD_BUFFER_LIMIT = 256 * 1024
const SIGNAL_ERROR = 'Could not reach the room signaling service. Try again.'
const HOST_ERROR = 'The connection to the room host closed. Rejoin by code if the lobby is open.'
const WORKER_ERROR = 'Could not run the room on this device. Try hosting again.'
const PLAYER_COMMANDS = new Set(['start', 'input', 'rematch', 'leave', 'ping'])
const encoder = new TextEncoder()
let peerScript

function loadPeer() {
  if (window.Peer) return Promise.resolve(window.Peer)
  peerScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = new URL('./peer-vendor/peerjs.min.js', import.meta.url).href
    const timer = setTimeout(fail, 8000)
    function fail() {
      clearTimeout(timer)
      script.remove()
      reject(new Error(SIGNAL_ERROR))
    }
    script.onerror = fail
    script.onload = () => {
      if (!window.Peer) return fail()
      clearTimeout(timer)
      resolve(window.Peer)
    }
    document.head.append(script)
  }).catch((error) => {
    peerScript = undefined
    throw error
  })
  return peerScript
}

function parse(text, limit) {
  if (typeof text !== 'string' || text.length > limit || encoder.encode(text).length > limit) return null
  try {
    const value = JSON.parse(text)
    if (typeof value?.type === 'string') return value
  } catch {
    // WebRTC accepts arbitrary data, so malformed payloads are handled at the boundary.
  }
  return null
}

function withinRate(channel) {
  const now = performance.now()
  if (now - channel.windowStart >= 1000) {
    channel.windowStart = now
    channel.received = 0
  }
  return ++channel.received <= 120
}

function channelState() {
  const now = performance.now()
  return { windowStart: now, lastReceived: now, received: 0 }
}

function write(conn, text, replaceable = false) {
  if (!conn.open || conn.dataChannel?.readyState !== 'open') return false
  const buffered = conn.dataChannel.bufferedAmount
  if (buffered > HARD_BUFFER_LIMIT) return false
  if (replaceable && (buffered > SOFT_BUFFER_LIMIT || conn.bufferSize)) return true
  try {
    conn.send(text)
    return conn.open && !conn.bufferSize
  } catch {
    return false
  }
}

class RoomSocket {
  readyState = 0
  onopen = null
  onmessage = null
  onclose = null

  constructor() {
    this.timeout = setTimeout(() => this.finish('Connection timed out. Try again.'), CONNECT_TIMEOUT)
    window.addEventListener('pagehide', this.pageHide)
  }

  pageHide = () => this.finish('The room connection closed when you left the page.')

  open() {
    if (this.readyState !== 0) return
    this.readyState = 1
    this.onopen?.()
  }

  deliver(text) {
    this.onmessage?.({ data: text })
  }

  close() {
    this.finish('')
  }

  finish(reason) {
    if (this.readyState === 3) return
    this.readyState = 3
    clearTimeout(this.timeout)
    clearInterval(this.heartbeat)
    window.removeEventListener('pagehide', this.pageHide)
    this.cleanup()
    queueMicrotask(() => this.onclose?.({ reason }))
  }
}

class HostSocket extends RoomSocket {
  channels = new Map()
  nextKey = 1
  local = { pending: 0 }
  collisions = 0

  constructor(command) {
    super()
    this.createType = command.type
    try {
      this.worker = new Worker(new URL('./host-worker.js', import.meta.url), { type: 'module' })
      this.worker.onmessage = ({ data }) => this.receive(data)
      this.worker.onerror = (event) => {
        event.preventDefault()
        this.finish(WORKER_ERROR)
      }
      this.worker.onmessageerror = () => this.finish(WORKER_ERROR)
    } catch {
      this.finish(WORKER_ERROR)
    }
  }

  cleanup() {
    clearTimeout(this.reconnectTimer)
    this.worker?.terminate()
    for (const channel of this.channels.values()) this.remove(channel)
    this.peer?.destroy()
  }

  send(text) {
    if (this.readyState !== 1) return
    const command = parse(text, COMMAND_BYTES)
    if (!command) return this.deliver(JSON.stringify({ type: 'error', message: 'Invalid room command.' }))
    if (!this.registered) {
      if (command.type !== this.createType || this.creation) return
      this.creation = JSON.stringify({ ...command, public: false })
      this.enqueue(this.local, 0, this.creation)
    } else if (PLAYER_COMMANDS.has(command.type)) {
      this.enqueue(this.local, 0, text)
    }
  }

  enqueue(channel, key, text, join = false) {
    if (channel.pending >= MAX_PENDING) {
      if (key === 0) return this.finish(WORKER_ERROR)
      return this.remove(channel)
    }
    channel.pending++
    this.worker.postMessage({ type: join ? 'join' : 'command', key, text })
  }

  receive(data) {
    if (this.readyState === 3) return
    if (data.type === 'error') return this.finish(WORKER_ERROR)
    if (data.type === 'ready') return this.open()
    if (data.type !== 'batch') return
    for (const [key, count] of data.processed) {
      const channel = key === 0 ? this.local : this.channels.get(key)
      if (channel) channel.pending -= count
    }
    for (const [key, text, snapshot] of data.events) {
      if (this.readyState === 3) return
      if (key === 0) this.localEvent(text)
      else this.remoteEvent(key, text, snapshot)
    }
    if (this.readyState !== 3) this.worker.postMessage({ type: 'resume' })
  }

  localEvent(text) {
    if (this.registered) {
      this.deliver(text)
      if (text === '{"type":"left"}') this.close()
      return
    }
    const event = JSON.parse(text)
    if (event.type === 'error') return this.deliver(text)
    if (event.type === 'lobby') this.register(event.code, text)
  }

  async register(code, lobby) {
    try {
      const Peer = await loadPeer()
      if (this.readyState === 3) return
      const peer = new Peer(ROOM_ID + code)
      this.peer = peer
      this.code = code
      peer.on('open', (id) => {
        if (this.peer !== peer || this.readyState === 3 || id !== ROOM_ID + code) return
        clearTimeout(this.reconnectTimer)
        this.reconnectDelay = 1000
        if (this.registered) return
        this.registered = true
        this.creation = null
        clearTimeout(this.timeout)
        this.heartbeat = setInterval(() => this.expireChannels(), 5000)
        this.deliver(lobby)
      })
      peer.on('connection', (conn) => this.accept(peer, conn))
      peer.on('call', (call) => call.close())
      peer.on('close', () => {
        if (this.peer === peer) this.finish(SIGNAL_ERROR)
      })
      peer.on('disconnected', () => {
        if (this.peer !== peer || !this.registered || this.readyState !== 1) return
        // An established data channel can continue through a signaling outage.
        const delay = this.reconnectDelay
        this.reconnectDelay = Math.min(delay * 2, 15_000)
        this.reconnectTimer = setTimeout(() => {
          if (this.readyState === 1 && peer.disconnected) peer.reconnect()
        }, delay)
      })
      peer.on('error', ({ type }) => {
        if (this.peer !== peer || this.readyState === 3) return
        if (!this.registered && type === 'unavailable-id' && this.collisions++ < 2) {
          this.peer = null
          this.worker.postMessage({ type: 'retry', text: this.creation })
        } else if (!this.registered) {
          this.finish(
            type === 'browser-incompatible' ? 'This browser does not support WebRTC.' : SIGNAL_ERROR,
          )
        }
      })
    } catch {
      this.finish(SIGNAL_ERROR)
    }
  }

  accept(peer, conn) {
    if (
      this.peer !== peer ||
      this.readyState !== 1 ||
      !this.registered ||
      this.channels.size >= MAX_CHANNELS ||
      conn.label !== LABEL ||
      conn.serialization !== 'raw' ||
      !conn.reliable ||
      !GUEST_PEER.test(conn.peer) ||
      [...this.channels.values()].some((channel) => channel.conn.peer === conn.peer)
    ) {
      conn.close()
      return
    }
    const key = this.nextKey++
    const channel = { ...channelState(), conn, key, pending: 0, stage: 'pending' }
    this.channels.set(key, channel)
    channel.timeout = setTimeout(() => this.remove(channel), CONNECT_TIMEOUT)
    conn.on('data', (text) => this.command(channel, text))
    conn.on('close', () => this.remove(channel))
    conn.on('error', () => this.remove(channel))
  }

  command(channel, text) {
    if (!this.channels.has(channel.key)) return
    if (!withinRate(channel)) return this.remove(channel)
    const command = parse(text, COMMAND_BYTES)
    if (!command) return this.remove(channel)
    channel.lastReceived = performance.now()
    if (channel.stage === 'pending') {
      if (
        command.type !== 'join' ||
        typeof command.code !== 'string' ||
        command.code.trim().toUpperCase() !== this.code
      ) {
        return this.closeAfterMessage(
          channel,
          JSON.stringify({ type: 'error', message: 'Join using the room code.' }),
        )
      }
      channel.stage = 'joining'
      this.enqueue(channel, channel.key, JSON.stringify({ ...command, code: this.code }), true)
    } else if (channel.stage === 'joined') {
      if (!PLAYER_COMMANDS.has(command.type)) return this.remove(channel)
      this.enqueue(channel, channel.key, JSON.stringify(command))
    }
  }

  remoteEvent(key, text, snapshot) {
    const channel = this.channels.get(key)
    if (!channel || channel.stage === 'closing') return
    if (channel.stage === 'joining') {
      const event = JSON.parse(text)
      if (event.type === 'error') return this.closeAfterMessage(channel, text)
      if (event.type !== 'lobby') return
      channel.stage = 'joined'
      clearTimeout(channel.timeout)
    }
    if (text === '{"type":"left"}') return this.closeAfterMessage(channel, text)
    if (!write(channel.conn, text, snapshot)) this.remove(channel)
  }

  closeAfterMessage(channel, text) {
    channel.stage = 'closing'
    if (!write(channel.conn, text)) return this.remove(channel)
    clearTimeout(channel.timeout)
    channel.timeout = setTimeout(() => this.remove(channel), 1500)
  }

  remove(channel) {
    if (!this.channels.delete(channel.key)) return
    clearTimeout(channel.timeout)
    channel.conn.close()
    if (this.readyState === 1 && channel.stage !== 'pending') {
      this.worker.postMessage({ type: 'disconnect', key: channel.key })
    }
  }

  expireChannels() {
    const now = performance.now()
    for (const channel of this.channels.values()) {
      if (now - channel.lastReceived >= IDLE_TIMEOUT) this.remove(channel)
    }
  }
}

class GuestSocket extends RoomSocket {
  incoming = channelState()

  constructor(command) {
    super()
    this.code = typeof command.code === 'string' ? command.code.trim().toUpperCase() : ''
    this.connect()
  }

  async connect() {
    if (!ROOM_CODE.test(this.code)) return this.finish('Enter a valid six-character room code.')
    try {
      const Peer = await loadPeer()
      if (this.readyState === 3) return
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      )
      const peer = new Peer(GUEST_ID + id.join(''))
      this.peer = peer
      peer.on('connection', (conn) => conn.close())
      peer.on('call', (call) => call.close())
      peer.on('error', ({ type }) => {
        if (this.conn?.open) return
        const reason =
          type === 'peer-unavailable'
            ? 'Room not found. Check the room code and ask the host to keep their room open.'
            : type === 'browser-incompatible'
              ? 'This browser does not support WebRTC.'
              : SIGNAL_ERROR
        this.finish(reason)
      })
      peer.on('open', () => {
        if (this.readyState !== 0 || this.conn) return
        const conn = peer.connect(ROOM_ID + this.code, { label: LABEL, serialization: 'raw', reliable: true })
        if (!conn) return this.finish(SIGNAL_ERROR)
        this.conn = conn
        conn.on('open', () => this.open())
        conn.on('data', (text) => this.receive(text))
        conn.on('close', () => this.finish(HOST_ERROR))
        conn.on('error', () => this.finish('Could not connect directly to the room host. Try again.'))
        this.heartbeat = setInterval(() => {
          if (performance.now() - this.incoming.lastReceived >= IDLE_TIMEOUT) this.finish(HOST_ERROR)
        }, 5000)
      })
    } catch {
      this.finish(SIGNAL_ERROR)
    }
  }

  send(text) {
    if (this.readyState !== 1) return
    const command = parse(text, COMMAND_BYTES)
    if (!command) return this.finish('Invalid room command.')
    if (!this.sentJoin) {
      if (command.type !== 'join') return
      this.sentJoin = true
      text = JSON.stringify({ ...command, code: this.code })
    } else if (!PLAYER_COMMANDS.has(command.type)) {
      return
    }
    if (!write(this.conn, text, command.type === 'input')) this.finish(HOST_ERROR)
  }

  receive(text) {
    if (this.readyState !== 1) return
    const event = withinRate(this.incoming) && parse(text, EVENT_BYTES)
    if (!event || (event.type === 'lobby' && event.code !== this.code)) {
      return this.finish('The host sent an invalid room message.')
    }
    this.incoming.lastReceived = performance.now()
    if (event.type === 'lobby') {
      this.joined = true
      clearTimeout(this.timeout)
    }
    if (this.joined || event.type === 'error') this.deliver(text)
    if (event.type === 'left') this.close()
  }

  cleanup() {
    this.conn?.close()
    this.peer?.destroy()
  }
}

/** A WebSocket-like transport for a single browser-hosted room. */
export function openPeerSocket(command) {
  return command.type === 'join' ? new GuestSocket(command) : new HostSocket(command)
}
