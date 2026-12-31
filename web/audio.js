// Original procedural score and sound design. No downloads, samples, or dependencies.
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, Number(value) || 0))
const hz = (note) => 440 * 2 ** ((note - 69) / 12)

class GameAudio {
  constructor() {
    this.ctx = null
    this.settings = { music: 0.65, sfx: 0.8, muted: false }
    this.currentScene = 'menu'
    this.timer = null
    this.step = 0
    this.next = 0
    this.lastCue = new Map()
    this.voices = new Set()
    this.driving = { speed: 0, throttle: 0, boosting: false }
    this.hidden = typeof document !== 'undefined' && document.hidden
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => this.visibility())
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => this.sleep())
      window.addEventListener('pageshow', () => this.visibility())
    }
  }

  unlock() {
    try {
      if (!this.ctx) this.create()
      if (!this.ctx || this.hidden) return
      const resumed = this.ctx.resume()
      if (resumed?.catch) resumed.catch(() => {})
      this.startClock()
      this.levels()
    } catch {
      // Audio is optional, including in browsers without Web Audio support.
    }
  }

  create() {
    const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!AudioContext || this.ctx) return
    let c
    try {
      c = new AudioContext({ latencyHint: 'interactive' })
      if (!Number.isFinite(c.sampleRate) || c.sampleRate <= 0) throw new Error('Audio device unavailable')
      const master = c.createGain()
      master.gain.value = 0
      const limiter = c.createDynamicsCompressor()
      limiter.threshold.value = -12
      limiter.knee.value = 12
      limiter.ratio.value = 5
      limiter.attack.value = 0.004
      limiter.release.value = 0.18
      const musicBus = c.createGain()
      const sfxBus = c.createGain()
      musicBus.connect(limiter)
      sfxBus.connect(limiter)
      limiter.connect(master)
      master.connect(c.destination)

      const noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate)
      const data = noise.getChannelData(0)
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1

      // A quiet stereo echo adds depth without masking the steering cues.
      const echo = c.createDelay(1)
      echo.delayTime.value = (3 * 60) / 126 / 4
      const feedback = c.createGain()
      feedback.gain.value = 0.29
      const echoFilter = c.createBiquadFilter()
      echoFilter.type = 'lowpass'
      echoFilter.frequency.value = 3100
      const echoLevel = c.createGain()
      echoLevel.gain.value = 0.24
      echo.connect(echoFilter)
      echoFilter.connect(feedback)
      feedback.connect(echo)
      echoFilter.connect(echoLevel)
      echoLevel.connect(musicBus)
      const engine = this.createEngine(c, sfxBus, noise)
      const now = c.currentTime
      if (c.state === 'closed') throw new Error('Audio device closed')
      // Commit only a complete graph. Failed device/node creation can be retried
      // on the next gesture without exposing a half-initialized context to scenes.
      Object.assign(this, {
        ctx: c,
        master,
        musicBus,
        sfxBus,
        noise,
        echo,
        ...engine,
        next: Number.isFinite(now) && now >= 0 ? now + 0.07 : null,
      })
    } catch {
      try {
        c?.close()?.catch(() => {})
      } catch {
        /* The unavailable audio device may also reject closing. */
      }
    }
  }

  time() {
    const t = this.ctx?.currentTime
    return this.ctx?.state !== 'closed' && Number.isFinite(t) && t >= 0 ? t : null
  }

  configure(values = {}) {
    if ('music' in values) this.settings.music = clamp(values.music)
    if ('sfx' in values) this.settings.sfx = clamp(values.sfx)
    if ('muted' in values) this.settings.muted = Boolean(values.muted)
    this.levels()
  }

  levels() {
    const t = this.time()
    if (t === null) return
    this.master.gain.setTargetAtTime(this.settings.muted || this.hidden ? 0 : 0.72, t, 0.03)
    const sceneLevel = { menu: 0.72, race: 1, pause: 0.16, results: 0.8 }[this.currentScene] ?? 0.7
    this.musicBus.gain.setTargetAtTime(this.settings.music * sceneLevel * 0.7, t, 0.3)
    this.sfxBus.gain.setTargetAtTime(this.settings.sfx * 0.8, t, 0.025)
    this.updateEngine()
  }

  scene(name) {
    if (!['menu', 'race', 'pause', 'results'].includes(name)) return
    const changed = this.currentScene !== name
    this.currentScene = name
    if (changed && name === 'race' && this.ctx) {
      // Put each new grid start on a fresh musical downbeat.
      this.stopVoices('music')
      this.step = 0
      const t = this.time()
      this.next = t === null ? null : t + 0.08
    }
    this.levels()
  }

  startClock() {
    if (this.timer || !this.ctx || this.hidden) return
    this.timer = setInterval(() => {
      if (this.ctx.state !== 'running' || this.hidden) return
      const now = this.time()
      if (now === null) {
        this.next = null
        this.master.gain.value = 0
        return
      }
      // Recover from a blocked main thread without playing a backlog of notes.
      if (!Number.isFinite(this.next) || this.next < now - 0.1) {
        this.next = now + 0.04
        this.levels()
      }
      while (this.next < now + 0.14) {
        this.score(this.step++, this.next)
        this.next += 60 / 126 / 4
      }
    }, 30)
  }

  sleep() {
    if (!this.ctx) return
    clearInterval(this.timer)
    this.timer = null
    this.stopVoices()
    this.master.gain.value = 0
    this.ctx.suspend().catch(() => {})
  }

  visibility() {
    this.hidden = typeof document !== 'undefined' && document.hidden
    if (this.hidden) this.sleep()
    else if (this.ctx) this.unlock()
  }

  stopVoices(group) {
    for (const voice of this.voices) {
      if (group && voice.group !== group) continue
      try {
        voice.source.stop()
      } catch {
        /* Already finished. */
      }
    }
  }

  track(source, nodes, group = 'sfx') {
    const voice = { source, group }
    this.voices.add(voice)
    source.onended = () => {
      for (const node of [source, ...nodes]) node.disconnect()
      this.voices.delete(voice)
    }
  }

  tone(note, time, duration, volume, options = {}) {
    if (this.time() === null || !Number.isFinite(time) || time < 0 || this.voices.size > 160) return
    const c = this.ctx
    const osc = c.createOscillator()
    osc.type = options.type || 'sine'
    osc.frequency.setValueAtTime(options.frequency || hz(note), time)
    if (options.endFrequency)
      osc.frequency.exponentialRampToValueAtTime(options.endFrequency, time + duration)
    if (options.detune) osc.detune.value = options.detune
    const envelope = c.createGain()
    const attack = Math.min(options.attack ?? 0.008, duration * 0.3)
    const release = Math.min(options.release ?? 0.08, duration * 0.6)
    envelope.gain.setValueAtTime(0, time)
    envelope.gain.linearRampToValueAtTime(volume, time + attack)
    envelope.gain.setValueAtTime(
      volume * (options.sustain ?? 0.65),
      time + Math.max(attack, duration - release),
    )
    envelope.gain.exponentialRampToValueAtTime(0.0001, time + duration)
    const filter = c.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.setValueAtTime(options.cutoff || 9000, time)
    filter.Q.value = options.resonance || 0.6
    if (options.filterEnd) filter.frequency.exponentialRampToValueAtTime(options.filterEnd, time + duration)
    const pan = c.createStereoPanner()
    pan.pan.value = options.pan || 0
    osc.connect(filter)
    filter.connect(envelope)
    envelope.connect(pan)
    pan.connect(options.music ? this.musicBus : this.sfxBus)
    if (options.echo) pan.connect(this.echo)
    this.track(osc, [filter, envelope, pan], options.music ? 'music' : 'sfx')
    osc.start(time)
    osc.stop(time + duration + 0.02)
  }

  hiss(time, duration, volume, cutoff = 6000, options = {}) {
    if (this.time() === null || !Number.isFinite(time) || time < 0 || this.voices.size > 160) return
    const c = this.ctx
    const source = c.createBufferSource()
    source.buffer = this.noise
    const filter = c.createBiquadFilter()
    filter.type = options.type || 'highpass'
    filter.frequency.setValueAtTime(cutoff, time)
    filter.Q.value = options.q || 0.7
    if (options.filterEnd) filter.frequency.exponentialRampToValueAtTime(options.filterEnd, time + duration)
    const gain = c.createGain()
    gain.gain.setValueAtTime(0, time)
    gain.gain.linearRampToValueAtTime(volume, time + 0.003)
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration)
    source.connect(filter)
    filter.connect(gain)
    gain.connect(options.music ? this.musicBus : this.sfxBus)
    this.track(source, [filter, gain], options.music ? 'music' : 'sfx')
    source.start(time, Math.random() * 0.5)
    source.stop(time + duration + 0.02)
  }

  score(step, time) {
    // A 16-bar original arrangement: restrained menu, full percussion on track.
    const race = this.currentScene === 'race'
    const bar = Math.floor(step / 16)
    const s = step % 16
    const phrase = bar % 16
    const beat = 60 / 126
    const chords = [
      [50, 57, 60, 64, 69],
      [46, 53, 57, 60, 65],
      [48, 55, 62, 64, 67],
      [45, 52, 55, 60, 64],
    ]
    const chord = chords[Math.floor(bar / 2) % 4]
    const root = chord[0]
    const music = { music: true }
    if (s === 0 && bar % 2 === 0) {
      chord.slice(1).forEach((note, i) => {
        for (const detune of [-7, 7]) {
          this.tone(note + 12, time, beat * 8.1, 0.016, {
            ...music,
            type: 'sawtooth',
            detune,
            cutoff: race ? 1800 : 1050,
            attack: 0.5,
            release: 1.3,
            sustain: 0.5,
            pan: (i - 1.5) * 0.28,
          })
        }
      })
    }
    const bassPattern = [0, -1, 0, 12, -1, 0, 7, -1, 0, -1, 12, 0, -1, 7, 12, -1]
    const bass = bassPattern[s]
    if (bass !== -1 && (race || s % 4 === 0)) {
      this.tone(root - 12 + bass, time, beat * 0.42, race ? 0.115 : 0.075, {
        ...music,
        type: 'sawtooth',
        cutoff: 800,
        filterEnd: 110,
        release: 0.1,
      })
      this.tone(root - 12 + bass, time, beat * 0.4, 0.035, { ...music, type: 'sine' })
    }
    if (s % 2 === 0) {
      const arp = [1, 3, 2, 4, 2, 3, 1, 4][s / 2]
      this.tone(chord[arp] + 12, time, beat * 0.55, race ? 0.035 : 0.023, {
        ...music,
        type: 'triangle',
        cutoff: 3600,
        echo: true,
        pan: s % 4 ? 0.34 : -0.34,
        release: 0.16,
      })
    }
    // The second half opens into a syncopated, answering lead phrase.
    const melodies = [
      [
        [0, 81, 2],
        [3, 76, 1],
        [6, 79, 2],
        [10, 76, 1],
        [12, 74, 3],
      ],
      [
        [2, 77, 2],
        [6, 81, 2],
        [9, 84, 1],
        [12, 81, 2],
        [15, 77, 1],
      ],
      [
        [0, 79, 3],
        [5, 76, 2],
        [8, 74, 2],
        [11, 79, 1],
        [14, 76, 2],
      ],
      [
        [0, 76, 2],
        [4, 79, 1],
        [7, 76, 2],
        [10, 72, 2],
        [14, 71, 2],
      ],
    ]
    if ((race && phrase >= 8) || (this.currentScene === 'results' && phrase % 4 >= 2)) {
      for (const [position, note, length] of melodies[Math.floor(bar / 2) % 4]) {
        if (position === s)
          this.tone(note, time, (length * beat) / 4 + 0.16, 0.039, {
            ...music,
            type: 'sawtooth',
            cutoff: 2600,
            filterEnd: 700,
            echo: true,
            release: 0.15,
            pan: -0.12,
          })
      }
    }
    if (!race && this.currentScene !== 'results') return
    const breakdown = phrase === 7 || phrase === 15
    if ([0, 6, 8, 11].includes(s) && !(breakdown && s > 8)) {
      this.tone(0, time, 0.23, 0.36, { ...music, frequency: 145, endFrequency: 42, release: 0.2 })
      this.hiss(time, 0.035, 0.045, 2600, music)
    }
    if (s === 4 || s === 12 || (breakdown && s === 15)) {
      this.hiss(time, 0.15, 0.17, 1300, { ...music, type: 'highpass' })
      this.tone(0, time, 0.13, 0.08, { ...music, frequency: 195, endFrequency: 115 })
      this.hiss(time + 0.012, 0.08, 0.06, 3600, music)
    }
    if (s % 2 === 0 || (phrase % 4 === 3 && s > 11)) {
      this.hiss(time, s === 10 ? 0.17 : 0.045, s % 4 ? 0.055 : 0.035, 7500, music)
    }
    if (phrase % 4 === 0 && s === 0) this.hiss(time, 0.8, 0.075, 8500, music)
  }

  createEngine(c, sfxBus, noise) {
    const engine = c.createGain()
    engine.gain.value = 0
    engine.connect(sfxBus)
    const engineFilter = c.createBiquadFilter()
    engineFilter.type = 'lowpass'
    engineFilter.Q.value = 1.1
    engineFilter.connect(engine)
    const engineOscillators = [0, 0.13, 0.5].map((offset, i) => {
      const osc = c.createOscillator()
      osc.type = i === 2 ? 'sine' : 'sawtooth'
      osc.frequency.value = 50 * (1 + offset)
      const gain = c.createGain()
      gain.gain.value = i === 2 ? 0.2 : 0.12
      osc.connect(gain)
      gain.connect(engineFilter)
      osc.start()
      return osc
    })
    const wind = c.createBufferSource()
    wind.buffer = noise
    wind.loop = true
    const windFilter = c.createBiquadFilter()
    windFilter.type = 'bandpass'
    windFilter.frequency.value = 1600
    windFilter.Q.value = 0.4
    const windGain = c.createGain()
    windGain.gain.value = 0
    wind.connect(windFilter)
    windFilter.connect(windGain)
    windGain.connect(sfxBus)
    wind.start()
    return { engine, engineFilter, engineOscillators, wind, windFilter, windGain }
  }

  drive(speed, throttle, boosting) {
    this.driving.speed = clamp(speed)
    this.driving.throttle = clamp(throttle, -1, 1)
    this.driving.boosting = Boolean(boosting)
    this.updateEngine()
  }

  updateEngine() {
    if (!this.ctx || !this.engine) return
    const { speed, throttle, boosting } = this.driving
    const t = this.time()
    if (t === null) return
    const active = this.currentScene === 'race' && !this.hidden
    const thrust = Math.max(0, throttle)
    const pitch = 43 + speed * 122 + thrust * 19 + (boosting ? 42 : 0)
    this.engineOscillators.forEach((osc, i) => {
      osc.frequency.setTargetAtTime(pitch * [1, 1.013, 0.5][i], t, 0.09)
    })
    this.engineFilter.frequency.setTargetAtTime(
      180 + speed * 1350 + (boosting ? 1600 : thrust * 300),
      t,
      0.12,
    )
    this.engine.gain.setTargetAtTime(
      active ? 0.13 + speed * 0.18 + thrust * 0.18 + (boosting ? 0.17 : 0) : 0,
      t,
      0.09,
    )
    this.windGain.gain.setTargetAtTime(active ? speed ** 2 * 0.14 + (boosting ? 0.045 : 0) : 0, t, 0.13)
    this.windFilter.frequency.setTargetAtTime(700 + speed * 2000 + (boosting ? 1500 : 0), t, 0.16)
  }

  play(name) {
    if (!this.ctx || this.hidden || this.ctx.state !== 'running') return
    const now = this.time()
    if (now === null) return
    const t = now + 0.005
    const cooldown = { move: 0.045, crash: 0.24, boost: 0.3, error: 0.2 }[name] || 0.06
    if (t - (this.lastCue.get(name) ?? -100) < cooldown) return
    this.lastCue.set(name, t)
    switch (name) {
      case 'move':
        this.tone(79, t, 0.055, 0.09, { type: 'sine', endFrequency: hz(83) })
        break
      case 'select':
      case 'save':
        ;[76, 83, 88].forEach((n, i) =>
          this.tone(n, t + i * 0.055, 0.18, 0.1, { type: 'triangle', pan: (i - 1) * 0.2 }),
        )
        break
      case 'back':
        this.tone(76, t, 0.12, 0.1, { type: 'triangle', endFrequency: hz(64) })
        break
      case 'error':
        ;[0, 0.11].forEach((delay) => this.tone(42, t + delay, 0.09, 0.12, { type: 'square', cutoff: 750 }))
        break
      case 'tick':
        this.tone(81, t, 0.14, 0.17, { type: 'sine' })
        this.tone(93, t, 0.075, 0.045, { type: 'triangle' })
        break
      case 'go':
        ;[81, 88, 93].forEach((n) => this.tone(n, t, 0.65, 0.1, { type: 'triangle', release: 0.4 }))
        this.hiss(t, 0.4, 0.1, 3800, { type: 'bandpass', filterEnd: 9000 })
        break
      case 'boost':
        this.hiss(t, 0.75, 0.28, 650, { type: 'bandpass', q: 0.8, filterEnd: 6500 })
        this.tone(0, t, 0.6, 0.07, { type: 'sawtooth', frequency: 85, endFrequency: 720, cutoff: 1800 })
        break
      case 'crash':
        this.hiss(t, 0.38, 0.35, 1300, { type: 'lowpass', filterEnd: 180 })
        this.tone(0, t, 0.28, 0.28, { type: 'sine', frequency: 110, endFrequency: 28 })
        break
      case 'lap':
        ;[74, 81, 86, 88].forEach((n, i) =>
          this.tone(n, t + i * 0.085, 0.32, 0.115, { type: 'triangle', release: 0.23, pan: i * 0.15 - 0.2 }),
        )
        break
      case 'finish':
        ;[74, 77, 81, 86, 89, 93].forEach((n, i) =>
          this.tone(n, t + i * 0.11, 0.8, 0.085, {
            type: 'triangle',
            release: 0.5,
            pan: ((i % 3) - 1) * 0.25,
          }),
        )
        this.hiss(t, 1, 0.12, 6500)
        break
    }
  }
}

export const audio = new GameAudio()
