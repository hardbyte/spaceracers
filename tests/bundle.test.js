import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { bundle } from '../scripts/bundle.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const executable = `spacerace-server${process.platform === 'win32' ? '.exe' : ''}`
const bundleName = `spaceracers-${process.platform}-${process.arch}`
const sampleWasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 0, 2, 1, 97])

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'spaceracers-bundle-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function fixture(t) {
  const root = await temporary(t)
  const binary = join(root, 'target', 'release', executable)
  await mkdir(join(root, 'target', 'release'), { recursive: true })
  await mkdir(join(root, 'web', 'pkg'), { recursive: true })
  await writeFile(binary, 'sample executable')
  await writeFile(join(root, 'web', 'index.html'), '<title>Fixture</title>')
  await writeFile(join(root, 'web', 'app.js'), 'export {}')
  await writeFile(join(root, 'web', 'pkg', 'engine.js'), 'export {}')
  await writeFile(join(root, 'web', 'pkg', 'engine_bg.wasm'), sampleWasm)
  await writeFile(join(root, 'web', 'pkg', 'engine.d.ts'), 'export {}')
  await writeFile(join(root, '.env'), 'never distributed')
  return { root, binary }
}

test('writes only the runtime, gives launch instructions, and refreshes its previous bundle', async (t) => {
  const { root, binary } = await fixture(t)
  const output = join(root, 'output')
  await mkdir(output)
  const sibling = join(output, 'unrelated.txt')
  await writeFile(sibling, 'preserve sibling files')
  const oldAsset = join(root, 'web', 'removed.js')
  await writeFile(oldAsset, '// removed in a later build')

  const first = await bundle({ root, binary })
  assert.equal(first, join(output, bundleName))
  assert.deepEqual((await readdir(first)).sort(), [
    '.spaceracers-bundle.json',
    'README.txt',
    executable,
    'web',
  ])
  assert.deepEqual((await readdir(join(first, 'web', 'pkg'))).sort(), ['engine.js', 'engine_bg.wasm'])
  assert.deepEqual(await readFile(join(first, 'web', 'pkg', 'engine_bg.wasm')), sampleWasm)
  assert.match(await readFile(join(first, 'README.txt'), 'utf8'), /127\.0\.0\.1:5000/)
  if (process.platform !== 'win32') assert.ok((await stat(join(first, executable))).mode & 0o111)

  await rm(oldAsset)
  await writeFile(join(root, 'web', 'app.js'), 'export const updated = true')
  assert.equal(await bundle({ root, binary }), first)
  assert.equal(await bundle({ root, binary }), first)
  assert.equal(await readFile(join(first, 'web', 'app.js'), 'utf8'), 'export const updated = true')
  assert.ok(!existsSync(join(first, 'web', 'removed.js')))
  assert.equal(await readFile(sibling, 'utf8'), 'preserve sibling files')
  assert.deepEqual((await readdir(output)).sort(), [bundleName, 'unrelated.txt'].sort())
})

test('preserves user-created or edited files inside an existing bundle', async (t) => {
  const options = await fixture(t)
  const destination = await bundle(options)
  const own = join(destination, 'notes.txt')
  await writeFile(own, 'keep this note')
  await assert.rejects(bundle(options), /has local changes/)
  assert.equal(await readFile(own, 'utf8'), 'keep this note')

  await rm(own)
  const index = join(destination, 'web', 'index.html')
  await writeFile(index, 'user-edited index')
  await assert.rejects(bundle(options), /has local changes/)
  assert.equal(await readFile(index, 'utf8'), 'user-edited index')
})

test('rejects invalid or missing Wasm without publishing an incomplete bundle', async (t) => {
  const options = await fixture(t)
  const wasm = join(options.root, 'web', 'pkg', 'engine_bg.wasm')
  await writeFile(wasm, 'not WebAssembly')
  await assert.rejects(bundle(options), /Invalid WebAssembly module/)
  await rm(wasm)
  await assert.rejects(bundle(options), /engine_bg\.wasm/)
  assert.ok(!existsSync(join(options.root, 'output')))
})

test(
  'refuses to write through a symlinked output directory',
  { skip: process.platform === 'win32' },
  async (t) => {
    const options = await fixture(t)
    const outside = await temporary(t)
    await symlink(outside, join(options.root, 'output'), 'dir')
    await assert.rejects(bundle(options), /real directory/)
    assert.deepEqual(await readdir(outside), [])
  },
)

const builtServer = ['release', 'debug']
  .map((profile) => resolve(repo, 'target', profile, executable))
  .find((path) => existsSync(path))

async function runServer(t, binary, cwd, webRoot) {
  const env = { ...process.env, BIND_ADDR: '127.0.0.1:0' }
  if (webRoot) env.WEB_ROOT = webRoot
  else delete env.WEB_ROOT
  const processServer = spawn(binary, [], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] })
  const output = createInterface({ input: processServer.stdout })
  const stop = async () => {
    output.close()
    if (processServer.pid && processServer.exitCode === null && processServer.signalCode === null) {
      const exited = once(processServer, 'exit')
      processServer.kill()
      await exited
    }
  }
  try {
    const url = await Promise.race([
      once(output, 'line', { signal: t.signal }).then(
        ([line]) => line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0],
      ),
      once(processServer, 'exit', { signal: t.signal }).then(([code]) => {
        throw Error(`Packaged server exited with code ${code}.`)
      }),
    ])
    assert.ok(url, 'Server reports the loopback address selected by BIND_ADDR.')
    return { url, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

test(
  'a relocated package serves its own game and Wasm from an unrelated working directory',
  {
    skip: !builtServer && 'Build spacerace-server to run the packaged-server test.',
    // The isolation check copies the entire site three times before starting both hosts.
    timeout: 45_000,
  },
  async (t) => {
    const root = await temporary(t)
    const web = join(root, 'web')
    await cp(join(repo, 'web'), web, { recursive: true })
    const index = join(web, 'index.html')
    await writeFile(index, `${await readFile(index, 'utf8')}\n<!-- packaged-server fixture -->\n`)
    const pack = await bundle({ root, binary: builtServer })
    const unpacked = join(root, 'unpacked')
    await cp(pack, unpacked, { recursive: true })
    await rm(web, { recursive: true })
    const cwd = await temporary(t)
    const packaged = await runServer(t, join(unpacked, executable), cwd)
    try {
      const html = await fetch(packaged.url, { signal: t.signal })
      assert.equal(html.status, 200)
      assert.match(await html.text(), /packaged-server fixture/)

      const wasm = await fetch(`${packaged.url}/pkg/engine_bg.wasm`, { signal: t.signal })
      assert.equal(wasm.status, 200)
      assert.match(wasm.headers.get('content-type'), /^application\/wasm\b/)
      const bytes = Buffer.from(await wasm.arrayBuffer())
      assert.ok(WebAssembly.validate(bytes))
      assert.deepEqual(bytes, await readFile(join(unpacked, 'web', 'pkg', 'engine_bg.wasm')))
      assert.equal((await fetch(`${packaged.url}/league/`, { signal: t.signal })).status, 200)
      for (const name of ['carbon.wasm', 'carbon.blood', 'results.json', 'frozen.json']) {
        const response = await fetch(`${packaged.url}/blood/${name}`, { signal: t.signal })
        assert.equal(response.status, 200, name)
        if (name.endsWith('.wasm')) assert.match(response.headers.get('content-type'), /^application\/wasm\b/)
        assert.deepEqual(
          Buffer.from(await response.arrayBuffer()),
          await readFile(join(repo, 'web', 'blood', name)),
        )
      }
    } finally {
      await packaged.stop()
    }
    const override = await temporary(t)
    await writeFile(join(override, 'index.html'), '<title>Explicit WEB_ROOT</title>')
    const overriddenServer = await runServer(t, join(unpacked, executable), cwd, override)
    try {
      const overridden = await fetch(overriddenServer.url, { signal: t.signal })
      assert.equal(overridden.status, 200)
      assert.match(await overridden.text(), /Explicit WEB_ROOT/)
    } finally {
      await overriddenServer.stop()
    }
  },
)
