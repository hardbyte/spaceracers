import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { circuits } from '../web/circuits.js'
import { createLesson, cueDistance } from '../web/first-lap.js'
import { easyLane, stick } from '../web/steering.js'
import { initSync, sample, Simulation } from '../web/pkg/engine.js'

initSync({ module: await readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })

const course = { ...circuits[0], laps: 1 }
const definition = JSON.stringify(course)
const points = JSON.parse(sample(definition))
const lessonOnSolsticeRun = () => createLesson(points, course.width)

function flyLesson(steer) {
  const sim = new Simulation(definition, 1, 0)
  const lesson = lessonOnSolsticeRun()
  let ship = JSON.parse(sim.ships())[0]
  let pickups = 0
  try {
    while (ship.finished === null && sim.tick < 60 * 45) {
      const upcoming = lesson.next(ship)
      const [turn, throttle] = sim.laneInput(0, steer(upcoming, ship))
      // Drive and collect at 15 Hz, including all four physics ticks per frame.
      for (let step = 0; step < 4; step++) sim.step(0, turn, throttle, false, false)
      ship = JSON.parse(sim.ships())[0]
      if (lesson.collect(ship)) pickups++
    }
    assert.ok(ship.finished !== null, 'The pilot finishes the course')
    return { pickups, stars: lesson.stars }
  } finally {
    sim.free()
  }
}

test('holding the middle lane collects the first practice star', () => {
  const { pickups, stars } = flyLesson(() => 0)
  assert.equal(pickups, 1)
  assert.deepEqual(
    stars.filter((star) => star.collected).map((star) => star.lane),
    [0],
  )
})

test('a partial drag towards each upcoming lane can collect all five practice stars', () => {
  const { pickups, stars } = flyLesson((upcoming, ship) =>
    upcoming && upcoming.distance - ship.course_distance <= 720 ? upcoming.lane * 0.65 : 0,
  )
  assert.equal(pickups, 5)
  assert.deepEqual(
    stars.filter((star) => star.collected).map((star) => star.lane),
    [0, -1, 1, -1, 1],
  )
})

test('short slides after a delayed response to a cue still collect every star', () => {
  for (const frames of [0, 15, 30]) {
    // At 15 Hz give the pilot up to two seconds to react to each cue.
    const pending = Array(frames).fill(0)
    let target = 0
    const { pickups } = flyLesson((upcoming, ship) => {
      if (upcoming && upcoming.distance - ship.course_distance < cueDistance) target = upcoming.lane * 20
      pending.push(target)
      return easyLane(stick(pending.shift(), 0, 62))
    })
    assert.equal(pickups, 5, 'Reaction delay of ' + frames + ' frames')
  }
})

test('a swept pickup scores once and the next hint skips missed stars', () => {
  const lesson = lessonOnSolsticeRun()
  const [first, second, third, , last] = lesson.stars
  assert.equal(lesson.next({ course_distance: 0 }), first)
  assert.equal(lesson.collect({ x: first.x - 63, y: first.y }), false)
  assert.equal(lesson.collect({ x: first.x + 63, y: first.y }), true)
  assert.equal(lesson.collect(first), false)
  assert.equal(lesson.next({ course_distance: first.distance }), second)
  assert.equal(lesson.next({ course_distance: second.distance + 1 }), third)
  assert.equal(lesson.next({ course_distance: last.distance + 1 }), null)
})

test('a reset and a large unexplained position jump cannot sweep a star', () => {
  const lesson = lessonOnSolsticeRun()
  const [first] = lesson.stars
  assert.equal(lesson.collect({ x: first.x - 160, y: first.y }), false)
  assert.equal(lesson.collect({ x: first.x + 160, y: first.y }), false)
  assert.equal(lesson.collect({ x: first.x + 63, y: first.y }), false)
  assert.equal(lesson.collect({ x: first.x - 63, y: first.y, reset_held: true }), false)
  assert.equal(first.collected, false)
  assert.equal(lesson.collect(first), true)
})
