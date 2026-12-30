import { copyFile, mkdir } from 'node:fs/promises'

// Ship the pinned client with the game. No remote JavaScript is evaluated.
const vendor = new URL('../web/peer-vendor/', import.meta.url)
const peer = new URL('../node_modules/peerjs/', import.meta.url)
await mkdir(vendor, { recursive: true })
await copyFile(new URL('dist/peerjs.min.js', peer), new URL('peerjs.min.js', vendor))
await copyFile(new URL('LICENSE', peer), new URL('LICENSE.txt', vendor))
