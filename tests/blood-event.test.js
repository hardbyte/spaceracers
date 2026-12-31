import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { replayRound, Round, validateFleet } from '../web/arena/competition.js'
import { arenas } from '../web/arena/maps.js'
import { entries } from '../web/blood/entries.js'
import { pack, replayBids, standings, totals, unpack, verifyEvent } from '../web/blood/event.js'
import { captain, loadCaptain } from '../web/blood/runtime.js'
import { initSync } from '../web/pkg/engine.js'

const base = new URL('../web/blood/', import.meta.url)
const read = (name) => readFileSync(new URL(name, base))
const event = JSON.parse(read('results.json'))
initSync({ module: read('../pkg/engine_bg.wasm') })

function bidder(arity, hostImport) {
  const section = (id, bytes) => [id, bytes.length, ...bytes]
  return Uint8Array.from([
    0,
    0x61,
    0x73,
    0x6d,
    1,
    0,
    0,
    0,
    ...section(1, [1, 0x60, arity, ...Array(arity).fill(0x7f), 1, 0x7f]),
    ...(hostImport ? section(2, [1, 1, 0x68, 1, 0x66, ...hostImport]) : []),
    ...section(3, [1, 0]),
    ...section(7, [1, 3, 0x62, 0x69, 0x64, 0, hostImport?.[0] === 0 ? 1 : 0]),
    ...section(10, [1, 4, 0, 0x41, 0, 0x0b]),
  ])
}

test('all official Wasm entrants load through the browser loader and issue legal orders on each station', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.protocol, 'file:')
    return new Response(readFileSync(url))
  })
  const round = new Round(arenas[0])
  try {
    for (const entry of entries) {
      const loaded = await loadCaptain(entry.id)
      assert.equal(loaded.label, entry.label)
      assert.equal(loaded.model, entry.model)
      assert.equal(loaded.bid.length, 11)
      assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(read(`${entry.id}.wasm`))), [])
      for (const team of [0, 1]) {
        const orders = loaded.command({ team, map: round.map, state: round.observe() })
        assert.deepEqual(validateFleet(orders, round.map), orders, entry.label)
      }
    }
    const unknown = `${entries[0].id}/absent`
    await assert.rejects(loadCaptain(unknown), /Unknown Blood captain/)
    assert.equal(fetch.mock.callCount(), entries.length)
  } finally {
    round.free()
  }
})

test('the runtime rejects forbidden host imports, wrong bid arity, malformed bytes and oversized modules', () => {
  assert.equal(captain(bidder(11)).bid(), 0)
  const wrongType = bidder(11)
  wrongType[wrongType.indexOf(0x7f)] = 0x7e // Valid Wasm with an i64 first parameter
  assert.ok(WebAssembly.validate(wrongType))
  assert.throws(() => captain(wrongType), /11 i32 arguments/)
  for (const bytes of [bidder(11, [0, 0]), bidder(11, [2, 0, 1])]) {
    assert.ok(WebAssembly.validate(bytes))
    assert.throws(() => captain(bytes), /may not import host/)
  }
  for (const arity of [10, 12]) {
    const bytes = bidder(arity)
    assert.ok(WebAssembly.validate(bytes))
    assert.throws(() => captain(bytes), /11-argument bid function/)
  }
  assert.throws(() => captain(Uint8Array.of(0)), WebAssembly.CompileError)
  assert.throws(() => captain(new Uint8Array(0)), /no larger than 256 KiB/)
  assert.throws(() => captain(new Uint8Array(256 * 1024 + 1)), /no larger than 256 KiB/)
})

test('compact orders round trip by second, station and ship, including boost on either endpoint', () => {
  const map = { seconds: 2, nodes: Array(30).fill(null) }
  const high = map.nodes.length - 1
  const decisions = [
    [
      [
        { target: -1, boost: false },
        { target: -1, boost: true },
        { target: high, boost: true },
      ],
      [
        { target: 0, boost: true },
        { target: 1, boost: false },
        { target: 2, boost: true },
      ],
    ],
    [
      [
        { target: high, boost: false },
        { target: 0, boost: false },
        { target: 1, boost: true },
      ],
      [
        { target: 8, boost: false },
        { target: 3, boost: true },
        { target: 9, boost: false },
      ],
    ],
  ]
  const encoded = [0, 1, 61, 3, 4, 7, 60, 2, 5, 18, 9, 20]
  assert.deepEqual(pack(decisions), encoded)
  assert.deepEqual(unpack(map, encoded), decisions)
})

test('unpack rejects malformed order arrays and out-of-range codes', () => {
  const map = { seconds: 1, nodes: Array(3).fill(null) }
  for (const data of [null, [], Array(5).fill(0), Array(7).fill(0), new Uint8Array(6)]) {
    assert.throws(() => unpack(map, data), /six orders per second/)
  }
  for (const value of [undefined, null, '5', true, -1, 0.5, 8, NaN, Infinity]) {
    assert.throws(() => unpack(map, [0, 1, 2, 3, 7, value]), /Invalid Blood Cup order/)
  }
  assert.throws(() => unpack(map, Array(6)), /Invalid Blood Cup order/)
})

test('the official event covers every pairing, every arena and both station assignments', () => {
  const matches = verifyEvent(event)
  assert.equal(matches.length, (entries.length * (entries.length - 1)) / 2)
  let rounds = 0
  let turns = 0
  const stationBalance = new Map(entries.map(({ id }) => [id, [0, 0]]))
  for (const match of matches) {
    for (const [arena, map] of arenas.entries()) {
      const pair = match.rounds.filter((round) => round.arena === arena)
      assert.deepEqual(
        pair.map(({ swap }) => swap),
        [0, 1],
      )
      for (const round of pair) {
        rounds++
        const reconstructed = unpack(map, round.orders)
        assert.equal(reconstructed.length, map.seconds)
        assert.deepEqual(pack(reconstructed), round.orders)
        turns += reconstructed.length
        match.teams.forEach((id, index) => stationBalance.get(id)[index ^ round.swap]++)
      }
    }
  }
  assert.equal(rounds, matches.length * arenas.length * 2)
  assert.equal(turns, matches.length * 2 * arenas.reduce((sum, { seconds }) => sum + seconds, 0))
  for (const sides of stationBalance.values()) {
    assert.deepEqual(sides, Array(2).fill((entries.length - 1) * arenas.length))
  }

  assert.deepEqual(
    totals([
      { swap: 0, scores: [8, 3] },
      { swap: 1, scores: [2, 5] },
    ]),
    [13, 5],
  )
})

test('event verification rejects a mismatched edition, missing or reversed rounds and invalid scores', () => {
  for (const [mutate, message] of [
    [
      (data) => {
        data.models.pop()
      },
      /arena or model list differs/,
    ],
    [
      (data) => {
        data.arenas[0].name += ' altered'
      },
      /arena or model list differs/,
    ],
    [
      (data) => {
        data.matches.pop()
      },
      /arena or model list differs/,
    ],
    [
      (data) => {
        data.matches[0].teams.reverse()
      },
      /Incomplete Blood Cup schedule/,
    ],
    [
      (data) => {
        data.matches[0].rounds.pop()
      },
      /Incomplete Blood Cup schedule/,
    ],
    [
      (data) => {
        data.matches[0].rounds[1].swap = 0
      },
      /Invalid Blood Cup result/,
    ],
    [
      (data) => {
        data.matches[0].rounds[0].scores[0] = -1
      },
      /Invalid Blood Cup result/,
    ],
    [
      (data) => {
        data.matches[0].rounds[0].scores[0] = 0.5
      },
      /Invalid Blood Cup result/,
    ],
  ]) {
    const altered = structuredClone(event)
    mutate(altered)
    assert.throws(() => verifyEvent(altered), message)
  }
})

test('event verification rejects highlight metadata inconsistent with the round', () => {
  const altered = structuredClone(event)
  const rounds = altered.matches.flatMap((match) => match.rounds)
  const win = rounds.find(({ scores }) => scores[0] !== scores[1])
  const { lead, deficit } = win
  const end = arenas[win.arena].seconds * 60
  for (const invalid of [
    undefined,
    null,
    { ...lead, tick: 0 },
    { ...lead, tick: 7 },
    { ...lead, tick: end + 6 },
    { ...lead, slot: -1 },
    { ...lead, slot: 6 },
    { ...lead, slot: lead.slot ^ 1 },
    { ...lead, draw: true },
  ]) {
    win.lead = invalid
    assert.throws(() => verifyEvent(altered), /Invalid Blood Cup deciding moment/)
  }
  win.lead = lead
  for (const invalid of [-1, 0.5, '1', Math.min(...win.scores) + 1]) {
    win.deficit = invalid
    assert.throws(() => verifyEvent(altered), /Invalid Blood Cup comeback margin/)
  }
  win.deficit = deficit
  const draw = rounds.find(({ scores }) => scores[0] === scores[1])
  draw.deficit = 1
  assert.throws(() => verifyEvent(altered), /Invalid Blood Cup comeback margin/)
  draw.deficit = 0
  draw.lead = null
  assert.equal(verifyEvent(altered), altered.matches)
})

test('standings sum actual station results per map and preserve head-to-head points', () => {
  const matches = verifyEvent(event)
  const all = standings(matches)
  const byArena = arenas.map((_, arena) => standings(matches, arena))
  assert.deepEqual(
    all.map(({ points }) => points),
    all.map(({ points }) => points).sort((a, b) => b - a),
  )
  for (const row of all) {
    const split = byArena.map((table) => table.find(({ id }) => id === row.id))
    for (const field of ['points', 'wins', 'draws', 'losses']) {
      assert.equal(
        row[field],
        split.reduce((sum, arena) => sum + arena[field], 0),
      )
    }
    assert.equal(row.wins + row.draws + row.losses, (entries.length - 1) * arenas.length * 2)
    assert.equal(Object.keys(row.versus).length, entries.length - 1)
    for (const [opponent, series] of Object.entries(row.versus)) {
      const index = series.match.teams.indexOf(row.id)
      for (const [arena, { versus }] of split.entries()) {
        const [first, second] = series.match.rounds.filter((round) => round.arena === arena)
        const ours = first.scores[index] + second.scores[index ^ 1]
        const theirs = first.scores[index ^ 1] + second.scores[index]
        assert.deepEqual([versus[opponent].for, versus[opponent].against], [ours, theirs])
      }
      assert.equal(
        series.for,
        split.reduce((sum, arena) => sum + arena.versus[opponent].for, 0),
      )
    }
    assert.equal(
      row.points,
      Object.values(row.versus).reduce((sum, series) => sum + series.for, 0),
    )
  }
})

test('replay verifies an actual swapped round and rejects a different order with the same final score', () => {
  const match = event.matches.find(({ rounds }) =>
    rounds.some(({ swap, scores }) => swap === 1 && scores.every((score) => score > 0)),
  )
  const record = match.rounds.find(({ swap, scores }) => swap === 1 && scores.every((score) => score > 0))
  const crews = match.teams.map((id) => captain(read(`${id}.wasm`)))
  const map = arenas[record.arena]
  const round = replayBids(record, crews)
  assert.equal(round.swap, 1)
  assert.equal(round.decisions.length, map.seconds)
  assert.equal(round.frames.length, 10 * map.seconds + 1)
  assert.equal(round.frames.at(-1).tick, map.seconds * 60)
  assert.deepEqual(round.frames.at(-1).scores, record.scores)
  assert.deepEqual(pack(round.decisions), record.orders)

  const second = map.seconds - 1
  const start = round.frames[second * 10]
  const orders = record.orders.slice()
  // Boost cannot engage while parked in the home arrival radius, so flipping permission cannot affect points.
  const slot = start.ships.findIndex(({ x, y, vx, vy }, gameSlot) => {
    const station = gameSlot % 2
    const ship = gameSlot >> 1
    const [homeX, homeY] = map.bases[station]
    return (
      round.decisions[second][station][ship].target === -1 &&
      Math.hypot(x - homeX, y - homeY) < 180 &&
      Math.hypot(vx, vy) < 45
    )
  })
  assert.ok(slot >= 0, 'the actual replay has a home order for a parked ship in the last second')
  orders[second * 6 + (slot % 2) * 3 + (slot >> 1)] ^= 1
  const altered = { ...record, orders }
  const physics = replayRound(map, { ...altered, decisions: unpack(map, orders) }, record.swap)
  assert.deepEqual(physics.frames.at(-1).scores, record.scores)
  assert.throws(() => replayBids(altered, crews), /compiled captain disagrees with the recorded orders/)
})
