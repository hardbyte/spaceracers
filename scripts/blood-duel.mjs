import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Worker } from 'node:worker_threads'
import { arenas } from '../web/arena/maps.js'
import { initEngine } from './duel.mjs'
import { readEditorLayout } from './editor-layout.mjs'

const MAX_WASM_BYTES = 256 * 1024
const DEFAULT_TIMEOUT = 15_000

const usage = `Usage: node scripts/blood-duel.mjs SIDE_A SIDE_B [--map 1-4 | --map-file arena.json] --output transcript.json [--timeout 15000]

Each side is an official Blood captain ID or a local .wasm file. The default map
is 1. Timeout is the wall-clock limit in milliseconds for both rounds combined.
Choose a new output path for the Race lab recording.`

export async function readWasm(path) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const details = await file.stat()
    if (!details.isFile()) throw new Error('Expected a regular file')
    if (details.size > MAX_WASM_BYTES) throw new Error('Wasm files are limited to 256 KiB')
    const bytes = Buffer.alloc(MAX_WASM_BYTES + 1)
    let size = 0
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > MAX_WASM_BYTES) throw new Error('Wasm files are limited to 256 KiB')
    return Uint8Array.from(bytes.subarray(0, size))
  } finally {
    await file.close()
  }
}

async function loadSide(specification) {
  let name, path
  if (extname(specification).toLowerCase() === '.wasm') {
    name = basename(specification)
    path = resolve(specification)
  } else {
    const { entries } = await import('../web/blood/entries.js')
    const entry = entries.find(({ id }) => id === specification)
    if (!entry) {
      throw new Error(
        `Unknown Blood captain "${specification}". Use a .wasm file or one of: ${entries.map(({ id }) => id).join(', ')}`,
      )
    }
    name = entry.label
    path = new URL(`../web/blood/${entry.id}.wasm`, import.meta.url)
  }
  if (!name?.trim() || name.length > 128 || /\p{Cc}/u.test(name)) {
    throw new Error('Team names must contain 1 to 128 characters without control characters')
  }
  try {
    return { name, bytes: await readWasm(path) }
  } catch (error) {
    throw new Error(`Cannot read ${name}: ${error.message}`, { cause: error })
  }
}

export async function runBloodWorker(script, workerData, transferList, timeout, label) {
  const worker = new Worker(script, { workerData, transferList, execArgv: [] })
  let timer
  try {
    return await new Promise((accept, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeout} ms`)), timeout)
      worker.once('message', ({ error, ...result }) => {
        if (error) reject(new Error(error))
        else accept(result)
      })
      worker.once('error', reject)
      worker.once('exit', (code) => reject(new Error(`${label} worker exited before completing (${code})`)))
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}

async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      map: { type: 'string' },
      'map-file': { type: 'string' },
      output: { type: 'string' },
      timeout: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  if (positionals.length !== 2 || !values.output) throw new Error(usage)
  const mapFile = values['map-file']
  if (values.map !== undefined && mapFile !== undefined) throw new Error('Use either --map or --map-file')
  const number = Number(values.map ?? 1)
  const timeout = Number(values.timeout ?? DEFAULT_TIMEOUT)
  if (mapFile === undefined && (!Number.isInteger(number) || number < 1 || number > arenas.length)) {
    throw new Error(`Map must be an integer from 1 to ${arenas.length}`)
  }
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60_000) {
    throw new Error('Timeout must be an integer from 1 to 60000 ms')
  }

  const { validateArena } = await initEngine()
  const map =
    mapFile === undefined
      ? JSON.parse(validateArena(JSON.stringify(arenas[number - 1])))
      : await readEditorLayout(mapFile, 'arena', validateArena)
  const sides = await Promise.all(positionals.map(loadSide))
  const { rounds } = await runBloodWorker(
    new URL('./blood-worker.mjs', import.meta.url),
    { map, sides },
    sides.map(({ bytes }) => bytes.buffer),
    timeout,
    'Blood duel',
  )
  const teams = sides.map(({ name }) => name)
  const text = `${JSON.stringify({ version: 1, mode: 'salvage', teams, map, rounds })}\n`
  const { replaySalvage } = await import('../web/arena/competition.js')
  const replay = replaySalvage(text)
  try {
    await writeFile(values.output, text, { flag: 'wx' })
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Output already exists: ${values.output}`, { cause: error })
    throw error
  }

  const scores = [0, 0]
  for (const { swap, scores: roundScores } of replay.rounds) {
    for (const side of [0, 1]) scores[side ^ swap] += roundScores[side]
  }
  const [a, b] = scores
  const summary = {
    mode: 'salvage',
    map: replay.map.name,
    teams,
    scores,
    winner: a === b ? null : a > b ? 0 : 1,
    rounds: replay.rounds.map(({ swap, scores }) => ({ swap, scores })),
  }
  console.log(JSON.stringify(summary, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
