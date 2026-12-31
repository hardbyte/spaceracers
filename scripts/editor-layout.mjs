import { constants } from 'node:fs'
import { open } from 'node:fs/promises'

// Match the in-game editors' import limit and check the opened file itself.
const MAX_LAYOUT_BYTES = 100_000

export async function readEditorLayout(path, kind, validate) {
  try {
    const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    try {
      const details = await file.stat()
      if (!details.isFile()) throw new Error('Expected a regular file')
      if (details.size > MAX_LAYOUT_BYTES) throw new Error('File exceeds 100000 bytes')
      const buffer = Buffer.alloc(MAX_LAYOUT_BYTES + 1)
      let size = 0
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null)
        if (!bytesRead) break
        size += bytesRead
      }
      if (size > MAX_LAYOUT_BYTES) throw new Error('File exceeds 100000 bytes')
      const json = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))
      return JSON.parse(validate(json))
    } finally {
      await file.close()
    }
  } catch (error) {
    throw new Error(`Cannot load ${kind} JSON from ${path}. ${error.message}`, { cause: error })
  }
}
