// Prepare a static deployment from the tested browser build. The game server
// origin is fixed at build time, never supplied by an invitation URL.
import { cp, lstat, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = join(root, 'output')
const web = join(root, 'web')
const endpoint = process.env.ROOM_SERVER
const url = endpoint && new URL(endpoint)
if (
  url &&
  ((url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/')
) {
  throw new Error('ROOM_SERVER must be a bare HTTPS origin or a loopback HTTP origin.')
}
for (const name of ['pkg/engine.js', 'pkg/engine_bg.wasm', 'peer-vendor/peerjs.min.js']) {
  if (!(await lstat(join(web, name))).isFile())
    throw new Error('Build the browser engine with npm run build first.')
}
await mkdir(output, { recursive: true })
const site = await mkdtemp(join(output, 'site-'))
await cp(web, site, {
  recursive: true,
  filter: async (path) => {
    if (basename(path).startsWith('.') || path.endsWith('.d.ts')) return false
    const info = await lstat(path)
    if (!info.isFile() && !info.isDirectory()) throw new Error('Unexpected web asset: ' + path)
    return true
  },
})
const index = join(site, 'index.html')
const contents = await readFile(index, 'utf8')
const attr = url ? `data-server="${url.origin}/"` : 'data-network="peer"'
if (!contents.includes('<html lang="en">')) throw new Error('Missing root HTML tag.')
await writeFile(index, contents.replace('<html lang="en">', `<html lang="en" ${attr}>`))
const revision = process.env.GITHUB_SHA
if (revision && /^[0-9a-f]{40}$/.test(revision))
  await writeFile(join(site, 'revision.json'), JSON.stringify({ revision }) + '\n')
console.log(site)
