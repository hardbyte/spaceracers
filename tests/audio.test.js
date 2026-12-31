import assert from 'node:assert/strict'
import test from 'node:test'

let instance = 0

// AudioParam rejects non-finite values/times in browsers. Keep that contract in
// this device double, rather than silently accepting the original regression.
async function setup(t, configurations) {
  const contexts = []
  const clocks = new Map()
  class Device {
    constructor() {
      this.config = configurations.shift() || {}
      if (this.config.constructorFails) throw new Error('Device unavailable')
      this.sampleRate = this.config.sampleRate ?? 44_100
      this.currentTime = this.config.time ?? 0
      this.state = 'running'
      this.destination = {}
      this.events = []
      this.nodes = []
      contexts.push(this)
    }
    node(kind) {
      if (this.config.fail === kind) throw new Error(`Failed to create ${kind}`)
      const parameter = () => ({
        value: 0,
        ...Object.fromEntries(
          [
            'setTargetAtTime',
            'setValueAtTime',
            'linearRampToValueAtTime',
            'exponentialRampToValueAtTime',
          ].map((method) => [
            method,
            (...values) => {
              assert.ok(values.every(Number.isFinite), `${method} requires finite values: ${values}`)
              this.events.push({ method, values })
            },
          ]),
        ),
      })
      const node = {
        gain: parameter(),
        frequency: parameter(),
        Q: parameter(),
        pan: parameter(),
        delayTime: parameter(),
        threshold: parameter(),
        knee: parameter(),
        ratio: parameter(),
        attack: parameter(),
        release: parameter(),
        detune: parameter(),
        connect() {},
        disconnect() {},
        start(time = 0) {
          assert.ok(Number.isFinite(time))
          this.started = true
        },
        stop(time = 0) {
          assert.ok(Number.isFinite(time))
          this.stopped = true
        },
      }
      this.nodes.push(node)
      return node
    }
    createGain() {
      return this.node('gain')
    }
    createDynamicsCompressor() {
      return this.node('compressor')
    }
    createBiquadFilter() {
      return this.node('filter')
    }
    createStereoPanner() {
      return this.node('panner')
    }
    createDelay() {
      return this.node('delay')
    }
    createOscillator() {
      return this.node('oscillator')
    }
    createBufferSource() {
      return this.node('bufferSource')
    }
    createBuffer() {
      return { getChannelData: () => new Float32Array(8) }
    }
    resume() {
      this.state = 'running'
      return Promise.resolve()
    }
    suspend() {
      this.state = 'suspended'
      return Promise.resolve()
    }
    close() {
      this.state = 'closed'
      this.nodes.filter((node) => node.started).forEach((node) => node.stop())
      return Promise.resolve()
    }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: Device })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'AudioContext', previous)
    else delete globalThis.AudioContext
  })
  t.mock.method(globalThis, 'setInterval', (callback) => {
    const id = clocks.size + 1
    clocks.set(id, callback)
    return id
  })
  t.mock.method(globalThis, 'clearInterval', (id) => clocks.delete(id))
  const { audio } = await import(`../web/audio.js?device-test=${++instance}`)
  t.after(() => audio.sleep())
  return { audio, contexts, tick: () => [...clocks.values()].forEach((callback) => callback()) }
}

function gameActions(audio) {
  audio.configure({ music: 0.7, sfx: 0.8 })
  for (const scene of ['race', 'pause', 'results', 'menu']) audio.scene(scene)
  audio.drive(0.8, 1, true)
  for (const cue of [
    'move',
    'select',
    'back',
    'error',
    'tick',
    'go',
    'boost',
    'crash',
    'lap',
    'finish',
    'save',
  ])
    audio.play(cue)
}

test('a missing or partially created audio device cannot obstruct game actions, and can be retried', async (t) => {
  const { audio, contexts } = await setup(t, [
    { constructorFails: true },
    { sampleRate: NaN },
    { fail: 'bufferSource' },
    {},
  ])
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.doesNotThrow(() => audio.unlock())
    assert.equal(audio.ctx, null, 'Publish no context until its entire graph is ready')
    assert.equal(Object.hasOwn(audio, 'master'), false, 'Failed graph nodes are not retained')
    assert.doesNotThrow(() => gameActions(audio))
  }
  assert.ok(
    contexts.every((context) => context.state === 'closed'),
    'Close every failed device',
  )
  assert.equal(
    contexts[1].nodes.filter((node) => node.started && node.stopped).length,
    3,
    'Close even sources started before a later engine node fails',
  )
  audio.unlock()
  assert.equal(audio.ctx, contexts.at(-1), 'The next gesture can create a fresh, complete graph')
  assert.doesNotThrow(() => gameActions(audio))
  assert.ok(audio.ctx.events.length > 0, 'A working device still schedules audio')
})

test('non-finite audio clocks skip scheduling and recover without a gesture or a note backlog', async (t) => {
  const { audio, contexts, tick } = await setup(t, [{ time: NaN }])
  audio.unlock()
  const device = contexts[0]
  for (const time of [NaN, Infinity, -Infinity, -1]) {
    device.currentTime = time
    assert.doesNotThrow(() => gameActions(audio))
    assert.doesNotThrow(tick)
    assert.equal(device.events.length, 0, 'No AudioParam automation uses an invalid clock')
  }
  device.currentTime = 12
  tick()
  assert.ok(device.events.length > 0, 'The existing timer resumes after the clock becomes finite')
  assert.ok(audio.step > 0 && audio.step <= 2, 'Recovery schedules only the short lookahead window')
  assert.ok(Number.isFinite(audio.next) && audio.next > device.currentTime)
  const before = device.events.length
  device.currentTime = NaN
  assert.doesNotThrow(() => gameActions(audio))
  tick()
  assert.equal(device.events.length, before, 'A later clock failure is safe too')
  assert.equal(audio.master.gain.value, 0, 'Mute the graph while its clock is unavailable')
  device.currentTime = 20
  tick()
  assert.ok(device.events.length > before, 'A second recovery also restores audio')
  const nodes = device.nodes.length
  audio.tone(79, NaN, 0.2, 0.1)
  audio.hiss(Infinity, 0.2, 0.1)
  assert.equal(device.nodes.length, nodes, 'Invalid scheduled times never allocate notes')
})
