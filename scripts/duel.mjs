import { spawn } from 'node:child_process'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { circuits, movingGates } from '../web/circuits.js'
import { readEditorLayout } from './editor-layout.mjs'

const ORDER_BYTES = 4096
const POLICY_BYTES = 65536
const DEFAULT_TIMEOUT = 250
const MAX_DECISIONS_PER_HEAT = (180 * 60) / 15
const PASS_ENV = ['PATH', 'SystemRoot', 'WINDIR', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL']

const usage = `Usage: node scripts/duel.mjs [--track 1-6 | --track-file circuit.json] [--gates] [--timeout 250] [--output transcript.json] AGENT AGENT

An agent is a local executable, an .mjs file, a JSON array with the executable
path and its arguments, or a .json static policy. Timeout is in milliseconds.`

export function validateOrders(orders) {
  if (!Array.isArray(orders) || orders.length !== 3) {
    throw new Error('expected an array of three ship orders')
  }
  const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max
  for (const [index, order] of orders.entries()) {
    if (
      !order ||
      typeof order !== 'object' ||
      Array.isArray(order) ||
      Object.keys(order).length !== 4 ||
      !inRange(order.pace, 0, 1) ||
      !inRange(order.lane, -1, 1) ||
      typeof order.boost !== 'boolean' ||
      order.reset !== false
    ) {
      throw new Error(`invalid order for ship ${index}: expected pace, lane, boost, and reset=false`)
    }
  }
  return orders
}

export class ExecutablePilot {
  constructor(path, args = [], validate = validateOrders) {
    this.name = basename(path)
    this.validate = validate
    this.pending = null
    this.failure = null
    const env = Object.fromEntries(
      PASS_ENV.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]),
    )
    const isModule = extname(path).toLowerCase() === '.mjs'
    this.child = spawn(isModule ? process.execPath : path, isModule ? [path, ...args] : args, {
      env,
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
    this.closed = new Promise((resolveClose) => this.child.once('close', resolveClose))
    this.child.on('error', (error) => this.fail(error.message))
    this.child.on('exit', (code, signal) => this.fail(`exited (${signal ?? code})`))
    this.child.stdin.on('error', (error) => this.fail(error.message))
    this.child.stdout.on('error', (error) => this.fail(error.message))
    this.child.stdout.on('data', (chunk) => this.receive(chunk))
    this.child.stdout.on('end', () => this.fail('closed its output'))
  }

  fail(message) {
    this.failure ??= new Error(`${this.name}: ${message}`)
    if (this.pending) {
      clearTimeout(this.pending.timer)
      this.pending.reject(this.failure)
      this.pending = null
    }
  }

  order(observation, deadline) {
    if (this.failure) return Promise.reject(this.failure)
    if (this.pending) return Promise.reject(new Error(`${this.name}: already awaiting orders`))
    return new Promise((accept, reject) => {
      const timer = setTimeout(
        () => this.fail('order deadline exceeded'),
        Math.max(0, deadline - performance.now()),
      )
      this.pending = { accept, reject, timer, deadline, bytes: Buffer.alloc(0) }
      this.child.stdin.write(`${JSON.stringify(observation)}\n`)
    })
  }

  receive(chunk) {
    if (this.failure) return
    const pending = this.pending
    if (!pending) {
      this.fail('sent orders without an observation')
      return
    }
    if (performance.now() >= pending.deadline) {
      this.fail('order deadline exceeded')
      return
    }
    const newline = chunk.indexOf(10)
    const bytes = pending.bytes.length + (newline < 0 ? chunk.length : newline)
    if (bytes > ORDER_BYTES) {
      this.fail(`order line exceeds ${ORDER_BYTES} bytes`)
      return
    }
    if (newline < 0) {
      pending.bytes = Buffer.concat([pending.bytes, chunk], bytes)
      return
    }
    if (newline !== chunk.length - 1) {
      this.fail('sent extra output after its orders')
      return
    }
    try {
      const data = Buffer.concat([pending.bytes, chunk.subarray(0, newline)], bytes).toString('utf8')
      const orders = this.validate(JSON.parse(data))
      clearTimeout(pending.timer)
      this.pending = null
      pending.accept(orders)
    } catch (error) {
      this.fail(error.message)
    }
  }

  stop() {
    this.stopping ??= this.terminate()
    return this.stopping
  }

  async terminate() {
    this.fail('duel stopped')
    this.child.stdin.destroy()
    this.child.stdout.destroy()
    // A pilot can exit on its own or after SIGTERM. Once the OS has reaped it,
    // its numeric process group ID may no longer belong to this duel.
    const running = () => this.child.exitCode === null && this.child.signalCode === null
    if (!running()) return this.closed
    this.signal('SIGTERM')
    await Promise.race([this.closed, delay(150, undefined, { ref: false })])
    if (running()) this.signal('SIGKILL')
    await this.closed
  }

  signal(signal) {
    if (!this.child.pid) return
    try {
      if (process.platform === 'win32') this.child.kill(signal)
      else process.kill(-this.child.pid, signal)
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
}

export async function resolveLocalPilot(specification) {
  let command = [specification]
  if (specification.trimStart().startsWith('[')) {
    command = JSON.parse(specification)
    if (
      !Array.isArray(command) ||
      !command.length ||
      typeof command[0] !== 'string' ||
      !command[0] ||
      command.some((argument) => typeof argument !== 'string' || argument.includes('\0'))
    ) {
      throw new Error('expected a JSON array with an executable path followed by string arguments')
    }
  }

  const [executable, ...args] = command
  const path = resolve(executable)
  const details = await stat(path)
  if (!details.isFile()) throw new Error(`Expected a local file at ${path}`)
  return { name: basename(path), path, args, size: details.size }
}

async function loadAgent(specification, validatePolicy) {
  const { name, path, args, size } = await resolveLocalPilot(specification)
  if (extname(path).toLowerCase() === '.json' && !args.length) {
    if (size > POLICY_BYTES) throw new Error(`Policy exceeds ${POLICY_BYTES} bytes`)
    const policy = validatePolicy(JSON.parse(await readFile(path, 'utf8')))
    return { name: policy.name, policy }
  }
  if (!name.trim() || [...name].length > 64 || /\p{Cc}/u.test(name)) {
    throw new Error('Circuit pilot filenames must contain 1 to 64 characters without control characters')
  }
  return { name, path, args }
}

export async function withPilots(agents, validate, play) {
  const pilots = []
  const controller = new AbortController()
  const interrupt = (signal) => {
    const error = new Error(`Duel interrupted by ${signal}`)
    controller.abort(error)
    for (const pilot of pilots) pilot?.fail(error.message)
  }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    for (const agent of agents)
      pilots.push(agent.path ? new ExecutablePilot(agent.path, agent.args, validate) : null)
    return await play(pilots, controller.signal)
  } finally {
    try {
      await Promise.all(pilots.map((pilot) => pilot?.stop()))
    } finally {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
    }
  }
}

async function runDuel({ Heat, decide }, agents, track, timeout, record) {
  const totals = agents.map((agent) => ({ name: agent.name, points: 0 }))
  const heats = []
  await withPilots(agents, validateOrders, async (pilots, signal) => {
    for (const swap of [0, 1]) {
      const heat = new Heat(track, swap)
      const decisions = []
      try {
        let steps = 0
        while (!heat.done) {
          signal.throwIfAborted()
          if (++steps > MAX_DECISIONS_PER_HEAT) throw new Error('Race exceeded the simulated time limit')
          const observation = heat.observe()
          const deadline = performance.now() + timeout
          const orders = await Promise.all(
            agents.map(async (agent, team) => {
              if (agent.policy) return validateOrders(decide(agent.policy, observation, team))
              return pilots[team].order({ ...observation, team, heat: swap + 1 }, deadline)
            }),
          )
          if (record) decisions.push({ tick: observation.tick, orders })
          heat.step(orders)
        }
        const results = heat.results()
        for (const result of results) totals[result.team].points += result.points
        heats.push({ swap, finishTick: heat.observe().tick, results, decisions })
      } finally {
        heat.free()
      }
    }
  })
  const [a, b] = totals.map((team) => team.points)
  return { heats, teams: totals, winner: a === b ? null : a > b ? 0 : 1 }
}

export async function initEngine() {
  let engine
  let wasm
  try {
    ;[engine, wasm] = await Promise.all([
      import('../web/pkg/engine.js'),
      readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)),
    ])
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' || error.code === 'ENOENT') {
      throw new Error('Run npm run build to build the WebAssembly engine first')
    }
    throw error
  }
  engine.initSync({ module: wasm })
  return engine
}

async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      track: { type: 'string' },
      'track-file': { type: 'string' },
      gates: { type: 'boolean' },
      timeout: { type: 'string' },
      output: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  if (positionals.length !== 2) throw new Error(usage)
  const trackFile = values['track-file']
  if (values.track !== undefined && trackFile !== undefined)
    throw new Error('Use either --track or --track-file.')
  const number = Number(values.track ?? 1)
  const timeout = Number(values.timeout ?? DEFAULT_TIMEOUT)
  if (trackFile === undefined && (!Number.isInteger(number) || number < 1 || number > circuits.length))
    throw new Error('Track must be an integer from 1 to 6')
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 10000)
    throw new Error('Timeout must be from 1 to 10000 ms')

  const { validate } = await initEngine()
  const circuit =
    trackFile === undefined ? circuits[number - 1] : await readEditorLayout(trackFile, 'circuit', validate)
  const track = { ...circuit, laps: 1 }
  if (values.gates && !track.gates?.length) track.gates = movingGates(track)
  const canonical = JSON.parse(validate(JSON.stringify(track)))
  if (/\p{Cc}/u.test(canonical.name)) throw new Error('Circuit name must not contain control characters')
  const competition = await import('../web/league/competition.js')
  const agents = await Promise.all(
    positionals.map((specification) => loadAgent(specification, competition.validatePolicy)),
  )
  const duel = await runDuel(competition, agents, canonical, timeout, Boolean(values.output))
  const heats = duel.heats.map(({ swap, finishTick, results }) => ({ swap, finishTick, results }))
  const summary = { track: canonical.name, teams: duel.teams, winner: duel.winner, heats }
  if (values.output) {
    const transcript = { version: 1, track: canonical, ...duel }
    await writeFile(values.output, `${JSON.stringify(transcript, null, 2)}\n`)
  }
  console.log(JSON.stringify(summary, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
