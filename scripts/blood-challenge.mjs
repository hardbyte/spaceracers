import { execFile } from 'node:child_process'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { freezeArena } from '../web/arena/frozen.js'
import { arenas } from '../web/arena/maps.js'
import { entries } from '../web/blood/entries.js'
import { challengeStandings } from '../web/blood/challenge.js'
import { readWasm, runBloodWorker } from './blood-duel.mjs'
import { initEngine } from './duel.mjs'

const script = new URL(import.meta.url)
const blood = new URL('../web/blood/', script)
const starterWasm = new URL('starter.wasm', blood)
const starterJson = new URL('starter.json', blood)
const execute = promisify(execFile)
const defaultTimeout = 60_000
const usage = `Usage: node scripts/blood-challenge.mjs FILE.wasm --output new-path.json [--timeout 60000]
       node scripts/blood-challenge.mjs --starter
       node scripts/blood-challenge.mjs --check [--rebuild]

Challenge each official Blood captain from both stations on every moving and
frozen arena. Timeout is the total match wall-clock limit in milliseconds.`

function outputExists(path) {
  return new Error(`Output already exists: ${path}`)
}

async function buildStarter() {
  const build = fileURLToPath(new URL('../blood/build.sh', script))
  const source = fileURLToPath(new URL('../blood/template/captain.blood', script))
  const directory = await mkdtemp(join(tmpdir(), 'spaceracers-blood-starter-'))
  try {
    const output = join(directory, 'starter.wasm')
    try {
      await execute(build, [source, output])
    } catch (error) {
      throw new Error(`Could not build the starter captain.\n${error.stderr || error.message}`, {
        cause: error,
      })
    }
    return await readWasm(output)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function recordChallenge(challenger) {
  await initEngine()
  const [{ playRound }, { pack }, { captain }] = await Promise.all([
    import('../web/arena/competition.js'),
    import('../web/blood/event.js'),
    import('../web/blood/runtime.js'),
  ])
  const official = await Promise.all(
    entries.map(async ({ id }) => ({ id, bytes: await readWasm(new URL(id + '.wasm', blood)) })),
  )

  function schedule(maps) {
    const matches = official.map(({ id, bytes }) => {
      const rounds = maps.flatMap((map, arena) =>
        [0, 1].map((swap) => {
          try {
            const crews = [captain(bytes), captain(challenger)]
            const { scores, decisions } = playRound(map, crews, swap)
            return { arena, swap, scores, orders: pack(decisions) }
          } catch (error) {
            throw new Error(`Challenger vs ${id}, ${map.name}, round ${swap + 1}: ${error.message}`, {
              cause: error,
            })
          }
        }),
      )
      return { teams: [id, 'challenger'], rounds }
    })
    return { arenas: maps, matches }
  }

  return {
    version: 1,
    mode: 'challenge',
    models: entries.map(({ id, model }) => [id, model]),
    moving: schedule(arenas),
    frozen: schedule(arenas.map(freezeArena)),
  }
}

async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      output: { type: 'string' },
      timeout: { type: 'string' },
      starter: { type: 'boolean' },
      check: { type: 'boolean' },
      rebuild: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  if ((values.starter && values.check) || (values.rebuild && !values.check)) throw new Error(usage)
  const official = values.starter || values.check
  if (
    official ? positionals.length || values.output !== undefined : positionals.length !== 1 || !values.output
  )
    throw new Error(usage)
  const timeout = Number(values.timeout ?? defaultTimeout)
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60_000) {
    throw new Error('Timeout must be an integer from 1 to 60000 ms')
  }
  if (!official) {
    const existing = await lstat(values.output).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (existing) throw outputExists(values.output)
  }

  const input =
    values.starter || values.rebuild
      ? await buildStarter()
      : await readWasm(official ? starterWasm : positionals[0])
  const { recording } = await runBloodWorker(script, input, [], timeout, 'Blood challenge')
  const json = JSON.stringify(recording) + '\n'
  if (values.check) {
    if (json !== (await readFile(starterJson, 'utf8'))) {
      throw new Error(
        'The Blood starter recording differs from the compiled captains. Regenerate with --starter.',
      )
    }
  } else if (values.starter) {
    await writeFile(starterWasm, input)
    await writeFile(starterJson, json)
  } else {
    try {
      await writeFile(values.output, json, { flag: 'wx' })
    } catch (error) {
      if (error.code === 'EEXIST') throw outputExists(values.output)
      throw error
    }
  }
  console.log(`Blood challenge · ${entries.length} captains · ${4 * entries.length * arenas.length} rounds`)
  if (!official) {
    for (const kind of ['moving', 'frozen']) {
      console.log(`\n${kind} obstacles · Cup entry vs your captain`)
      for (const { id, points, against } of challengeStandings(recording[kind])) {
        const opponent = entries.find((e) => e.id === id)
        console.log(`${opponent.label.padEnd(16)} ${points}–${against}  You`)
      }
    }
  }
}

if (isMainThread) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
} else {
  try {
    parentPort.postMessage({ recording: await recordChallenge(workerData) })
  } catch (error) {
    parentPort.postMessage({ error: error.message })
  }
}
