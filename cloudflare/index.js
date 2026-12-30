import { DurableObject } from 'cloudflare:workers'
import { initSync, Relay } from '../web/pkg/engine.js'
import engine from '../web/pkg/engine_bg.wasm'

initSync({ module: engine })

const STEP = 1000 / 60
const MAX_MESSAGE = 32768
const MAX_RATE = 120
const HEARTBEAT = 15000
const random = new Uint32Array(1)

// A single room directory, just like the native server. The object never
// stores profiles or inputs on disk. Losing the host browser cannot end a
// match, but a server restart closes any games still in flight.
export class RaceHub extends DurableObject {
  #relay = new Relay()
  #clients = new Map()
  #epoch = Date.now()
  #next = 0
  #timer
  #sweep

  #time() {
    return Math.max(0, Date.now() - this.#epoch)
  }

  fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/rooms')
      return new Response(this.#relay.rooms(), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': new URL(this.env.SITE_URL).origin,
        },
      })
    if (pathname !== '/ws' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return new Response('WebSocket required', { status: 426 })

    const id = this.#relay.connect()
    if (!id) return new Response('Too many pilots', { status: 503 })
    const [client, server] = Object.values(new WebSocketPair())
    server.accept()
    const now = this.#time()
    const peer = { socket: server, seen: now, since: now, count: 0 }
    this.#clients.set(id, peer)
    const leave = () => this.#drop(id)
    server.addEventListener('close', leave)
    server.addEventListener('error', leave)
    server.addEventListener('message', (event) => {
      if (!this.#clients.has(id)) return
      const now = this.#time()
      if (now - peer.since >= 1000) {
        peer.count = 0
        peer.since = now
      }
      if (++peer.count > MAX_RATE) return this.#drop(id, 1008, 'Too many messages')
      if (typeof event.data !== 'string' || event.data.length > MAX_MESSAGE)
        return this.#drop(id, 1009, 'Expected a small JSON command')
      peer.seen = now
      // The Rust layer validates byte count, shape, permissions and inputs.
      const seed = crypto.getRandomValues(random)[0]
      this.#relay.message(id, event.data, now, seed)
      this.#flush()
      if (!this.#timer && this.#relay.active) {
        this.#next = now + STEP
        this.#schedule()
      }
    })
    this.#sweep ??= setInterval(() => {
      const now = this.#time()
      for (const [id, peer] of this.#clients) {
        if (now - peer.seen > 3 * HEARTBEAT) this.#drop(id, 1001, 'Idle connection')
      }
    }, HEARTBEAT)
    return new Response(null, { status: 101, webSocket: client })
  }

  #drop(id, code = 1000, reason = '') {
    const peer = this.#clients.get(id)
    if (!peer) return
    this.#clients.delete(id)
    this.#relay.disconnect(id)
    if (peer.socket.readyState < 2) peer.socket.close(code, reason)
    if (!this.#clients.size) {
      clearInterval(this.#sweep)
      this.#sweep = undefined
    }
    this.#flush()
  }

  #flush() {
    const failed = []
    for (const [id, text] of JSON.parse(this.#relay.drain())) {
      const socket = this.#clients.get(id)?.socket
      if (!socket) continue
      try {
        if (socket.bufferedAmount > 512 * 1024) failed.push(id)
        else socket.send(text)
      } catch {
        failed.push(id)
      }
    }
    // Finish delivering this batch before disconnects trigger fresh lobby events.
    for (const id of failed) this.#drop(id, 1011, 'Slow connection')
  }

  #schedule() {
    this.#timer = setTimeout(
      () => {
        this.#timer = undefined
        const now = this.#time()
        // Delay spikes should never trigger an unbounded catch-up loop.
        if (this.#next < now - STEP * 6) this.#next = now - STEP * 6
        while (this.#next <= now && this.#relay.active) {
          this.#relay.advance(this.#next)
          this.#next += STEP
        }
        this.#flush()
        if (this.#relay.active) this.#schedule()
      },
      Math.max(1, Math.ceil(this.#next - this.#time())),
    )
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    if (origin && origin !== new URL(env.SITE_URL).origin && origin !== url.origin)
      return new Response('Unknown origin', { status: 403 })
    if (request.method === 'OPTIONS' && url.pathname === '/rooms') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': new URL(env.SITE_URL).origin,
          'Access-Control-Allow-Methods': 'GET',
          'Access-Control-Max-Age': '600',
        },
      })
    }
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
    if (url.pathname === '/') return Response.redirect(env.SITE_URL, 302)
    if (url.pathname === '/health') return Response.json({ service: 'spaceracers', protocol: 2 })
    if (url.pathname !== '/rooms' && url.pathname !== '/ws') return new Response(null, { status: 404 })
    if (url.pathname === '/ws' && request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return new Response('WebSocket required', { status: 426 })
    return env.HUB.getByName('rooms-v2', { locationHint: 'oc' }).fetch(request)
  },
}
