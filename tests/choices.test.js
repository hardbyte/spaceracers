import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { choices } from '../web/arena/choices.js'
import { playRound, Round, validateFleet } from '../web/arena/competition.js'
import { arenas } from '../web/arena/maps.js'
import { initSync } from '../web/pkg/engine.js'

initSync({ module: readFileSync(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })

const wideArena = {
  name: 'Wide Workshop',
  theme: 1,
  width: 18000,
  height: 12000,
  seconds: 60,
  bases: [
    [900, 6000],
    [17100, 6000],
  ],
  nodes: [
    { x: 2600, y: 5600, value: 2 },
    { x: 9000, y: 2200, value: 5 },
    { x: 15400, y: 6400, value: 2 },
  ],
  walls: [{ a: [5500, 1300], b: [5500, 5600], radius: 100, travel: [0, 600], period: 12, phase: 0.25 }],
}

function opening(map, team) {
  const round = new Round(map)
  try {
    return { map: round.map, team, state: round.observe() }
  } finally {
    round.free()
  }
}

function checkPlans(observation, plans) {
  assert.ok(plans.length >= 1 && plans.length <= 4)
  assert.equal(plans[0].value, 'nearby')
  assert.equal(new Set(plans.map(({ value }) => value)).size, plans.length)
  assert.equal(new Set(plans.map(({ orders }) => JSON.stringify(orders))).size, plans.length)
  for (const { value, description, orders } of plans) {
    assert.match(value, /^[a-z][a-z_]+$/)
    assert.ok(description.length > 10)
    assert.deepEqual(validateFleet(orders, observation.map), orders)
    const targets = orders.map(({ target }) => target).filter((target) => target >= 0)
    assert.equal(new Set(targets).size, targets.length)
    for (const [index, order] of orders.entries())
      if (observation.state.ships[observation.team + 2 * index].cargo) assert.equal(order.target, -1)
  }
}

test('every stock arena and both teams get deterministic distinct legal plans without input changes', () => {
  for (const map of arenas) {
    for (const team of [0, 1]) {
      const observation = opening(map, team)
      const original = structuredClone(observation)
      const plans = choices(observation)
      checkPlans(observation, plans)
      assert.deepEqual(choices(observation), plans)
      assert.deepEqual(observation, original)
    }
  }
})

test('with few reachable signals the fleet allocates each once and keeps loaded ships banking', () => {
  const observation = opening(wideArena, 0)
  const { state } = observation
  state.tick = 51 * 60
  state.ships[0].x = 2500
  state.ships[0].cargo = 3
  state.ships[0].target = 0
  state.ships[0].energy = 1
  state.cooldowns = [0, 14 * 60, 14 * 60]
  const plans = choices(observation)
  checkPlans(observation, plans)
  for (const { orders } of plans) {
    assert.deepEqual(orders[0], { target: -1, boost: true })
    assert.deepEqual(
      orders.map(({ target }) => target).filter((target) => target >= 0),
      [0],
    )
  }

  state.tick = observation.map.seconds * 60 - 30
  assert.equal(choices(observation).length, 1)
  assert.ok(choices(observation)[0].orders.every(({ target }) => target === -1))

  state.tick = 0
  for (const slot of [0, 2, 4]) state.ships[slot].cargo = 2
  assert.equal(choices(observation).length, 1)
  assert.ok(choices(observation)[0].orders.every(({ target }) => target === -1))
})

test('the plans bank points on both physical sides across stock and custom layouts', () => {
  const observed = new Set()
  const pilot = (preference) => ({
    command(observation) {
      const plans = choices(observation)
      for (const { value } of plans) observed.add(value)
      return (plans.find(({ value }) => value === preference) ?? plans[0]).orders
    },
  })
  const crews = [pilot('nearby'), pilot('high_value')]
  for (const map of [...arenas, wideArena]) {
    for (const swap of [0, 1]) {
      const { scores } = playRound(map, crews, swap)
      const minimum = map === wideArena ? 1 : 10
      assert.ok(
        scores.every((score) => score >= minimum),
        `${map.name}, swap ${swap}, banked ${scores}`,
      )
    }
  }
  assert.deepEqual([...observed].sort(), ['contest', 'continue', 'high_value', 'nearby'])
})
