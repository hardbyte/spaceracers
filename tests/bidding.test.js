import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { commandWithBids } from '../web/arena/bidding.js'
import { playRound, validateFleet } from '../web/arena/competition.js'
import { arenas } from '../web/arena/maps.js'
import { initSync } from '../web/pkg/engine.js'

const home = { target: -1, boost: false }

function observation() {
  return {
    team: 0,
    map: {
      seconds: 60,
      bases: [
        [1000, 1000],
        [6000, 1000],
      ],
      nodes: [
        { x: 2000, y: 1000, value: 5 },
        { x: 3000, y: 1000, value: 2 },
        { x: 4000, y: 1000, value: 1 },
      ],
    },
    state: {
      tick: 303,
      cooldowns: [83, 6, 0],
      ships: Array.from({ length: 6 }, (_, slot) => ({
        x: slot % 2 === 0 ? 1000 : 6000,
        y: 1000,
        vx: 0,
        vy: 0,
        angle: slot % 2 === 0 ? 0 : Math.PI,
        target: -1,
        cargo: 0,
        energy: 1,
      })),
    },
  }
}

function observeBids(input) {
  const calls = []
  commandWithBids((...args) => {
    calls.push(args)
    return 0
  }, input)
  return calls
}

test('the integer bid ABI counts only empty rivals and separates arrival from readiness', () => {
  const input = observation()
  const { ships } = input.state
  Object.assign(ships[0], { energy: 0.276, target: 0, vx: 700 })
  Object.assign(ships[1], { x: 2000, cargo: 2, target: 0 })
  Object.assign(ships[3], { x: 2300, vx: -400, target: 0 })
  Object.assign(ships[5], { x: 2500, target: 0 })
  const original = structuredClone(input)

  const calls = observeBids(input)
  assert.equal(calls.length, 9)
  const [ship, signal, value, eta, back, ready, rival, energy, remaining, staying, traffic] = calls[0]
  assert.deepEqual(
    [ship, signal, value, ready, energy, remaining, staying, traffic],
    [0, 0, 5, 14, 28, 549, 1, 2],
  )
  assert.equal(rival, 3)
  assert.equal(eta, 12)
  assert.ok(back > eta)
  assert.ok(calls.every((args) => args.length === 11 && args.every(Number.isInteger)))
  assert.ok(eta < calls[3][3], 'forward speed shortens the approach from the same position')
  assert.deepEqual(input, original)

  for (const slot of [1, 3, 5]) ships[slot].cargo = 1
  assert.ok(observeBids(input).every((args) => args[6] === 9999 && args[10] === 0))
})

test('swapping physical sides preserves ship indices and mirrors the observation', () => {
  const input = observation()
  Object.assign(input.state.ships[2], { x: 2700, vx: 350, target: 1, energy: 0.66 })
  Object.assign(input.state.ships[1], { x: 4400, vx: -680, target: 2 })
  const swapped = structuredClone(input)
  swapped.team = 1
  swapped.map.bases.reverse()
  swapped.state.ships = swapped.state.ships.map((_, slot, ships) => ships[slot ^ 1])

  assert.deepEqual(observeBids(swapped), observeBids(input))
  const bid = (ship, signal) => (ship === signal ? 15 : 0)
  assert.deepEqual(commandWithBids(bid, swapped), commandWithBids(bid, input))
  assert.notDeepEqual(observeBids({ ...input, team: 1 }), observeBids(input))
})

test('close arrivals use the pickup radius and return ETA uses the pickup location and the banking radius', () => {
  const input = observation()
  const { ships } = input.state
  Object.assign(ships[0], { x: 1852, vx: 0 })
  Object.assign(ships[2], { x: 1900, vx: 600 })
  Object.assign(ships[4], { x: 1950, vx: -600, angle: Math.PI })
  const [near, fast, returning] = observeBids(input).filter((args) => args[1] === 0)
  assert.deepEqual([near[3], fast[3], returning[3]], [0, 0, 0])
  assert.ok(fast[4] > near[4])
  assert.ok(near[4] > returning[4])

  const [initial] = observeBids(input)
  input.map.bases[0] = [1500, 1000]
  assert.ok(initial[4] > 0)
  assert.equal(observeBids(input)[0][4], 0)
})

test('the fleet maximizes joint score, treats boost as permission, and breaks ties by ship then signal', () => {
  const input = observation()
  const scores = [
    [110, 100, 0],
    [105, 1, 0],
    [1_000_001, 0, 11],
  ]
  assert.deepEqual(
    commandWithBids((ship, signal) => scores[ship][signal], input),
    [
      { target: 1, boost: false },
      { target: 0, boost: false },
      { target: 2, boost: false },
    ],
  )
  assert.deepEqual(
    commandWithBids(() => 1_999_999, input),
    [0, 1, 2].map((target) => ({ target, boost: true })),
  )
  assert.deepEqual(
    commandWithBids((_, signal) => (signal === 0 ? 999_999 : 1_000_000), input),
    [{ target: 0, boost: false }, home, home],
  )
  const tied = [
    [0, 1, 3],
    [1, 4, 6],
    [0, 0, 0],
  ]
  assert.deepEqual(
    commandWithBids((ship, signal) => tied[ship][signal], input),
    [{ target: 1, boost: false }, { target: 2, boost: false }, home],
  )
})

test('loaded ships return home and only empty ships bid', () => {
  const input = observation()
  Object.assign(input.state.ships[0], { cargo: 3, x: 2500, energy: 1 })
  Object.assign(input.state.ships[2], { cargo: 4, x: 2500, energy: 0 })
  assert.deepEqual(
    commandWithBids((ship) => {
      assert.equal(ship, 2)
      return 0
    }, input),
    [{ target: -1, boost: true }, home, home],
  )
})

test('invalid callback types and bid scores fail visibly', () => {
  const input = observation()
  assert.throws(() => commandWithBids(undefined, input), /export a bid function/)
  for (const invalid of [-1, 2_000_000, 1.5, NaN, Infinity, '4', null, 1n, undefined]) {
    assert.throws(() => commandWithBids(() => invalid, input), /Invalid bid for ship 0, signal 0/)
  }
})

test('the replay observer receives the inputs and decoded scores without changing flight orders', () => {
  const input = observation()
  input.state.ships[0].cargo = 2
  const inspected = []
  const calls = []
  const bid = (...args) => {
    calls.push(args)
    const [, target] = args
    return target === 0 ? 1_000_010 : 0
  }
  const orders = commandWithBids(bid, input, (entry) => inspected.push(entry))
  assert.equal(inspected.length, 6)
  assert.deepEqual(
    inspected.map(({ ship, target, value, eta, back, ready, rival, energy, remaining, staying, traffic }) => [
      ship,
      target,
      value,
      eta,
      back,
      ready,
      rival,
      energy,
      remaining,
      staying,
      traffic,
    ]),
    calls,
  )
  assert.deepEqual(
    inspected.slice(0, 2).map(({ score, boost }) => ({ score, boost })),
    [
      { score: 10, boost: true },
      { score: 0, boost: false },
    ],
  )
  assert.deepEqual(orders, commandWithBids(bid, input))
})

test('all 90 pairs bid on a 30-signal map and the result matches exhaustive search', () => {
  const input = observation()
  input.map.nodes = Array.from({ length: 30 }, (_, signal) => ({
    x: 1700 + (signal % 6) * 600,
    y: 800 + Math.floor(signal / 6) * 600,
    value: 1 + (signal % 5),
  }))
  input.state.cooldowns = Array(30).fill(0)
  let calls = 0
  const score = (ship, signal) => (signal === 30 ? 0 : (ship * 7 + signal * 11 + signal ** 2) % 31)
  const result = commandWithBids((ship, signal) => {
    calls++
    return score(ship, signal)
  }, input)
  assert.equal(calls, 90)

  let best = -1
  let expected
  for (let a = 0; a <= 30; a++) {
    for (let b = 0; b <= 30; b++) {
      for (let c = 0; c <= 30; c++) {
        const signals = [a, b, c].filter((signal) => signal < 30)
        if (new Set(signals).size !== signals.length) continue
        const scores = [score(0, a), score(1, b), score(2, c)]
        if ([a, b, c].some((signal, ship) => signal < 30 && scores[ship] === 0)) continue
        const total = scores.reduce((sum, value) => sum + value, 0)
        if (total <= best) continue
        best = total
        expected = [a, b, c].map((signal) => (signal === 30 ? -1 : signal))
      }
    }
  }
  assert.deepEqual(
    result.map(({ target }) => target),
    expected,
  )
})

test('an 11-argument Wasm bidder banks points in the real simulator on either side', () => {
  initSync({ module: readFileSync(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })
  // (func (export "bid") (param i32 i32 i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32)
  //   local.get 2 i32.const 1000 i32.mul local.get 3 i32.sub local.get 4 i32.sub)
  const binary = Buffer.from(
    '0061736d01000000' +
      '011001600b7f7f7f7f7f7f7f7f7f7f7f017f' +
      '03020100' +
      '070701036269640000' +
      '0a10010e00200241e8076c20036b20046b0b',
    'hex',
  )
  const { bid } = new WebAssembly.Instance(new WebAssembly.Module(binary)).exports
  assert.equal(bid.length, 11)
  assert.equal(bid(0, 0, 5, 20, 35, 0, 9999, 100, 600, 0, 0), 4945)
  const pilot = { command: (input) => validateFleet(commandWithBids(bid, input), input.map) }
  const idle = { command: () => [home, home, home] }
  for (const swap of [0, 1]) {
    const { scores } = playRound(arenas[0], [pilot, idle], swap)
    assert.ok(scores[swap] > 0, `the bidder banked points on side ${swap}`)
  }
})
