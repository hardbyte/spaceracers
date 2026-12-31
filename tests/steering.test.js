import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { circuits, movingGates } from '../web/circuits.js'
import { classicMap, ClassicSimulation, initSync, Simulation } from '../web/pkg/engine.js'
import { stick, aim } from '../web/steering.js'

initSync({ module: await readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })

test('a resting thumb is neutral and a continuous drag can reach either side', () => {
  assert.deepEqual(stick(2, 4, 36), { x: 0, y: 0, power: 0 })
  const partial = stick(20, 0, 36)
  assert.ok(partial.x > 0 && partial.x < 0.5)
  assert.equal(stick(-20, 0, 36).x, -partial.x)
  assert.equal(stick(170, 0, 36).x, 1)
  assert.equal(stick(-174, 0, 36).x, -1)
  const full = stick(60, -80, 36)
  assert.equal(full.power, 1)
  assert.ok(Math.abs(Math.hypot(full.x, full.y) - 1) < 1e-6)
})

test('north-up steering uses the short turn and slows for a reversal without reversing the ship', () => {
  const ship = { angle: Math.PI - 0.1, vx: -200, vy: 0 }
  const left = aim(ship, stick(-40, -1, 32))
  assert.ok(left.turn > 0 && left.turn < 0.5)
  assert.ok(left.throttle > 0.9)
  assert.ok(aim(ship, stick(40, 0, 32)).throttle < 0)
  ship.vx = 0
  assert.equal(aim(ship, stick(40, 0, 32)).throttle, 0)
  assert.deepEqual(aim(ship, stick(0, 0, 32)), { turn: 0, throttle: 0 })
})

test('short thumb drags navigate both restored channels at a controllable speed', async () => {
  const routes = JSON.parse(
    await readFile(new URL('../spacerace-core/tests/fixtures/retreat-routes.json', import.meta.url)),
  )
  for (const [id, route] of Object.entries(routes)) {
    const trial = new ClassicSimulation(classicMap(id))
    try {
      let ship = JSON.parse(trial.state())
      let next = 0
      while (!ship.finished && ship.tick < 95 * 60) {
        const [x, y] = route[next]
        if (Math.hypot(y - ship.y, x - ship.x) < 12 && next < route.length - 1) next++
        const bearing = Math.atan2(route[next][1] - ship.y, route[next][0] - ship.x)
        // A small displacement beyond the dead zone, updated at 15 Hz.
        const drag = stick(8.24 * Math.cos(bearing), 8.24 * Math.sin(bearing), 34)
        const { turn, throttle } = aim(ship, drag, true)
        for (let i = 0; i < 4; i++) {
          trial.step(turn, throttle, false)
          ship = JSON.parse(trial.state())
          assert.ok(!ship.collision, id + ' struck a wall')
          assert.ok(Math.hypot(ship.vx, ship.vy) < 55, id + ' drifted beyond a gentle pace')
        }
      }
      assert.ok(ship.finished, id + ' missed the finish')
    } finally {
      trial.free()
    }
  }
})

test('lane steering produces ordinary bounded inputs without advancing time or boosting', () => {
  const race = new Simulation(JSON.stringify(circuits[0]), 1, 1)
  try {
    assert.deepEqual([...race.laneInput(1, 0)], [0, 0])
    assert.deepEqual([...race.laneInput(8, 0)], [0, 0])
    assert.deepEqual(race.laneInput(0, NaN), race.laneInput(0, 0))
    assert.deepEqual(race.laneInput(0, 1), race.laneInput(0, 2))
    assert.ok(race.laneInput(0, -1)[0] < 0)
    assert.ok(race.laneInput(0, 1)[0] > 0)
    assert.equal(race.tick, 0)
  } finally {
    race.free()
  }
})

for (const circuit of circuits) {
  test('a thumb can complete ' + circuit.name + ' at 15 control updates per second', () => {
    for (const run of ['hold', 'gates', 'weave', 'edge']) {
      const track = { ...circuit, laps: 1, gates: run === 'hold' ? [] : movingGates(circuit) }
      const race = new Simulation(JSON.stringify(track), 1, ['weave', 'edge'].includes(run) ? 5 : 0)
      try {
        const lane = () => (run === 'weave' ? Math.sin(race.tick / 32) : run === 'edge' ? 1 : 0)
        let finished = false
        while (!finished && race.tick < 60 * 100) {
          const [turn, throttle] = race.laneInput(0, lane())
          assert.ok(Math.abs(turn) <= 1 && Math.abs(throttle) <= 1)
          for (let i = 0; i < 4; i++) race.step(0, turn, throttle, false, false)
          if (race.tick % 60 === 0) finished = JSON.parse(race.ships())[0].finished != null
        }
        assert.ok(finished, run + ' did not finish')
        assert.deepEqual([...race.laneInput(0, 1)], [0, 0])
      } finally {
        race.free()
      }
    }
  })
}
