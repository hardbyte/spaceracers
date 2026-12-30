import { createHash } from 'node:crypto'
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const project = fileURLToPath(new URL('..', import.meta.url))
const executable = `spacerace-server${process.platform === 'win32' ? '.exe' : ''}`
const sealName = '.spaceracers-bundle.json'

function inspect(path) {
  return lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
}

async function requireFile(path, help) {
  if (!(await inspect(path))?.isFile()) throw Error(`Missing regular file: ${path}. ${help}`)
}

async function seal(directory) {
  const entries = []
  async function inventory(path, prefix = '') {
    const names = await readdir(path, { withFileTypes: true })
    names.sort((a, b) => (a.name > b.name) - (a.name < b.name))
    for (const entry of names) {
      if (!prefix && entry.name === sealName) continue
      const full = join(path, entry.name)
      const key = prefix + entry.name
      if (entry.isDirectory()) {
        entries.push([key, 'directory'])
        await inventory(full, `${key}/`)
      } else if (entry.isFile()) {
        entries.push([
          key,
          createHash('sha256')
            .update(await readFile(full))
            .digest('hex'),
        ])
      } else {
        throw Error(`Bundle contains a link or unsupported file: ${full}`)
      }
    }
  }
  await inventory(directory)
  return `${JSON.stringify({ format: 1, entries }, null, 2)}\n`
}

async function assertGenerated(directory) {
  const marker = join(directory, sealName)
  const help = 'Move the existing folder to keep its contents, then run the bundler again.'
  if (!(await inspect(marker))?.isFile() || (await readFile(marker, 'utf8')) !== (await seal(directory))) {
    throw Error(`Refusing to replace ${directory} because it is unrecognized or has local changes. ${help}`)
  }
}

function readme() {
  const command = process.platform === 'win32' ? `.\\${executable}` : `./${executable}`
  return (
    `Space Racers\n\nRun ${command}, then open http://127.0.0.1:5000 in your browser.\n` +
    `Keep the web directory next to the executable. Press Ctrl+C in the terminal to stop the server.\n\n` +
    `Set BIND_ADDR to choose a different listen address, or WEB_ROOT to serve another web directory.\n`
  )
}

/** Package the host platform's release build and return its directory. */
export async function bundle({ root = project, binary } = {}) {
  const web = resolve(root, 'web')
  const output = resolve(root, 'output')
  const destination = join(output, `spaceracers-${process.platform}-${process.arch}`)
  const server = resolve(
    root,
    binary ??
      process.env.SERVER_BINARY ??
      resolve(root, process.env.CARGO_TARGET_DIR ?? 'target', 'release', executable),
  )
  await requireFile(server, 'Run cargo build --release --locked --bin spacerace-server first.')
  const wasm = join(web, 'pkg', 'engine_bg.wasm')
  for (const file of [join(web, 'index.html'), join(web, 'app.js'), join(web, 'pkg', 'engine.js'), wasm]) {
    await requireFile(file, 'Run npm run build to generate the browser engine.')
  }
  const module = await readFile(wasm)
  if (module.length <= 8 || !WebAssembly.validate(module)) {
    throw Error(`Invalid WebAssembly module: ${wasm}. Run npm run build again.`)
  }

  await mkdir(output, { recursive: true })
  if (!(await lstat(output)).isDirectory()) throw Error(`Output must be a real directory: ${output}`)
  const existing = await inspect(destination)
  if (existing && !existing.isDirectory())
    throw Error(`Bundle destination must be a real directory: ${destination}`)
  if (existing) await assertGenerated(destination)

  const staging = await mkdtemp(join(output, '.spaceracers-stage-'))
  const candidate = join(staging, 'bundle')
  const previous = join(staging, 'previous')
  let preserveStaging = false
  try {
    await mkdir(candidate)
    await cp(web, join(candidate, 'web'), {
      recursive: true,
      filter: async (path) => {
        const name = basename(path)
        if (name.startsWith('.') || name === 'node_modules' || name.endsWith('.d.ts')) return false
        const entry = await lstat(path)
        if (!entry.isDirectory() && !entry.isFile()) throw Error(`Unsupported web asset: ${path}`)
        return true
      },
    })
    await copyFile(server, join(candidate, executable))
    if (process.platform !== 'win32') await chmod(join(candidate, executable), 0o755)
    await writeFile(join(candidate, 'README.txt'), readme())
    await writeFile(join(candidate, sealName), await seal(candidate))

    if (existing) await rename(destination, previous)
    try {
      // Recheck the parked bundle to catch edits made while the new one was staged.
      if (existing) await assertGenerated(previous)
      await rename(candidate, destination)
    } catch (error) {
      if (existing) {
        try {
          await rename(previous, destination)
        } catch (rollbackError) {
          preserveStaging = true
          throw new AggregateError(
            [error, rollbackError],
            `Could not replace the bundle. The previous bundle is at ${previous}.`,
          )
        }
      }
      throw error
    }
    return destination
  } finally {
    if (!preserveStaging) await rm(staging, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    console.log(`Release bundle ready at ${await bundle()}`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
