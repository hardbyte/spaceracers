import { entries } from './entries.js'
import { commandWithBids } from '../arena/bidding.js'

// A function's JS .length says nothing about the Wasm value types. Import
// it into this tiny module so the engine also checks the full signature.
// (module (import "c" "bid" (func (param i32 i32 i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32))))
const signature = new WebAssembly.Module(
  Uint8Array.from([
    0,
    97,
    115,
    109,
    1,
    0,
    0,
    0,
    1,
    16,
    1,
    0x60,
    11,
    ...Array(11).fill(0x7f),
    1,
    0x7f,
    2,
    9,
    1,
    1,
    99,
    3,
    98,
    105,
    100,
    0,
    0,
  ]),
)

// Official modules are reviewed and compiled ahead of time. Only the local
// CLI accepts third-party Wasm and executes it in a time-limited worker.
export function captain(bytes) {
  if (!bytes?.byteLength || bytes.byteLength > 256 * 1024)
    throw new Error('A Blood captain must be a Wasm module no larger than 256 KiB.')
  const module = new WebAssembly.Module(bytes)
  if (WebAssembly.Module.imports(module).length)
    throw new Error('A Blood captain may not import host functions or memory.')
  const { bid, __wasm_call_ctors: initialize } = new WebAssembly.Instance(module, {}).exports
  if (typeof bid !== 'function' || bid.length !== 11)
    throw new Error('A Blood captain must export an 11-argument bid function.')
  try {
    new WebAssembly.Instance(signature, { c: { bid } })
  } catch (error) {
    throw new Error('Blood bids require 11 i32 arguments and one i32 result.', { cause: error })
  }
  initialize?.()
  return { bid, command: (observation) => commandWithBids(bid, observation) }
}

export async function loadCaptain(id) {
  const entry = entries.find((t) => t.id === id)
  if (!entry) throw new Error('Unknown Blood captain.')
  const response = await fetch(new URL(entry.id + '.wasm', import.meta.url))
  if (!response.ok) throw new Error('Cannot load ' + entry.label + ' from the Blood Cup.')
  const bytes = await response.arrayBuffer()
  return { ...entry, ...captain(bytes), name: 'Blood Cup' }
}
