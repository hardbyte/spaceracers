import init, { Relay } from './pkg/engine.js'

const STEP = 1000 / 60
const MAX_CATCH_UP = 4
const MAX_QUEUED_EVENTS = 512
const ids = new Map()
const keys = new Map()
const processed = new Map()
const entropy = new Uint32Array(1)
let relay, deadline
let timer = null
let events = []
let waiting = false

function connect(key) {
  const id = relay.connect()
  if (id) {
    ids.set(key, id)
    keys.set(id, key)
  }
  return id
}

function command(id, text) {
  relay.message(id, text, performance.now(), crypto.getRandomValues(entropy)[0])
}

function collect() {
  for (const [id, text] of JSON.parse(relay.drain())) {
    const key = keys.get(id)
    if (key === undefined) continue
    const event = JSON.parse(text)
    const snapshot =
      !event.done &&
      (((event.type === 'state' || event.type === 'classicState') && event.tick > 0) ||
        (event.type === 'arenaState' && event.state.tick > 0))
    if (snapshot && waiting) {
      const previous = events.findIndex(([otherKey, , replaceable]) => otherKey === key && replaceable)
      if (previous >= 0) events.splice(previous, 1)
    }
    events.push([key, text, snapshot])
    if (events.length > MAX_QUEUED_EVENTS) throw new Error('Room output queue is full')
  }
}

function flush() {
  if (waiting || (!events.length && !processed.size)) return
  waiting = true
  self.postMessage({ type: 'batch', events, processed: [...processed] })
  events = []
  processed.clear()
}

function fail() {
  clearTimeout(timer)
  self.postMessage({ type: 'error' })
  self.close()
}

function tick() {
  timer = null
  try {
    const now = performance.now()
    const due = Math.max(0, Math.floor((now - deadline) / STEP) + 1)
    for (let index = 0; index < Math.min(due, MAX_CATCH_UP) && relay.active; index++) {
      relay.advance(now)
      collect()
    }
    // Keep the simulation cadence after timer drift without replaying a long suspension.
    deadline += due * STEP
    if (relay.active) timer = setTimeout(tick, Math.max(0, deadline - performance.now()))
    flush()
  } catch {
    fail()
  }
}

try {
  await init()
  relay = new Relay()
  if (!connect(0)) throw new Error('Could not allocate a local room connection')
  self.onmessage = ({ data: { type, key, text } }) => {
    try {
      if (type === 'resume') {
        waiting = false
      } else if (type === 'disconnect') {
        const id = ids.get(key)
        if (id) {
          ids.delete(key)
          keys.delete(id)
          relay.disconnect(id)
        }
      } else if (type === 'retry') {
        command(ids.get(0), '{"type":"leave"}')
        collect()
        command(ids.get(0), text)
      } else if (type === 'command' || type === 'join') {
        const id = type === 'join' ? connect(key) : ids.get(key)
        if (id) command(id, text)
        else if (type === 'join') {
          events.push([key, '{"type":"error","message":"Room connection limit reached."}', false])
        }
        processed.set(key, (processed.get(key) ?? 0) + 1)
      }
      collect()
      flush()
      if (relay.active && timer === null) {
        deadline = performance.now() + STEP
        timer = setTimeout(tick, STEP)
      } else if (!relay.active && timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    } catch {
      fail()
    }
  }
  self.postMessage({ type: 'ready' })
} catch {
  fail()
}
