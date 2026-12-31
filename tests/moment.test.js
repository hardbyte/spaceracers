import assert from 'node:assert/strict'
import test from 'node:test'
import { momentLink, readMomentHash, validateMoment } from '../web/league/moment.js'

test('an official moment preserves replay identity, ship slot and camera', () => {
  for (const [route, view] of [
    ['#race/sol/terra/5', 'chase'],
    ['#salvage/astra/sol/3', 'map'],
    ['#motion/sol/terra/2', 'follow'],
    ['#blood/astra/luna/3', 'map'],
    ['#blood-motion/astra/luna/3', 'follow'],
    ['#starter/moving/carbon/1', 'map'],
    ['#starter/frozen/opus55/6', 'follow'],
    ['#command/1', 'follow'],
  ]) {
    const moment = { tick: 1234, ship: 5, view }
    const link = momentLink('https://example.test/some/repo/league/index.html', route, moment)
    assert.equal(
      link,
      `https://example.test/some/repo/league/index.html${route}?tick=1234&ship=5&view=${view}`,
    )
    assert.deepEqual(readMomentHash(new URL(link).hash), { route, moment })
  }
})

test('copy captures the nearest replay tick and discards page queries and extra data', () => {
  const link = momentLink(
    'https://pilot:secret@example.test/repo/league/?arbitrary=private#cup',
    '#command/0',
    {
      tick: 59.51,
      ship: 0,
      view: 'map',
      recording: 'private',
    },
  )
  assert.equal(link, 'https://example.test/repo/league/#command/0?tick=60&ship=0&view=map')
})

test('only canonical official replay routes can generate moments', () => {
  const location = 'https://example.test/league/'
  const moment = { tick: 0, ship: 0, view: 'map' }
  for (const route of [
    '#practice/0',
    '#scrimmage/0',
    '#race/secret/terra/5',
    '#salvage/terra/terra/1',
    '#blood/sol/sol/1',
    '#blood/astra/missing/1',
    '#blood-motion/astra/missing/1',
    '#blood-motion/astra/astra/1',
    '#blood-motion/astra/luna/1/extra',
    '#blood-motion',
    '#motion/astra/luna/1',
    '#salvage/astra/luna/1',
    '#race/sol/terra/0?data=private',
    '#command/1/local-data',
    '#command/01',
  ]) {
    assert.equal(momentLink(location, route, moment), null)
  }
  for (const tick of [Infinity, NaN, -0.5, '10', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(momentLink(location, '#command/0', { ...moment, tick }), null)
  }
})

test('motion links preserve the tournament when both events use the same captain IDs', () => {
  const href = 'https://example.test/league/'
  const moment = { tick: 240, ship: 3, view: 'follow' }
  for (const route of ['#motion/astra/sol/2', '#blood-motion/astra/sol/2']) {
    const link = momentLink(href, route, moment)
    assert.deepEqual(readMomentHash(new URL(link).hash), { route, moment })
  }
  assert.equal(validateMoment('#blood-motion/astra/sol/2', { ...moment, view: 'chase' }, 400, 6), null)
})

test('invalid fragment values fall back to the replay without applying a moment', () => {
  const route = '#race/sol/terra/0'
  for (const query of [
    'tick=-1&ship=1&view=map',
    'tick=0.5&ship=1&view=map',
    'tick=9007199254740992&ship=1&view=map',
    'tick=0&ship=&view=map',
    'tick=0&ship=1&view=follow',
    'tick=0&tick=1&view=map',
    'tick=0&ship=1&view=map&extra=1',
    'tick=0&ship=1',
  ]) {
    assert.deepEqual(readMomentHash(`${route}?${query}`), { route, moment: null })
  }
  assert.deepEqual(readMomentHash(route), { route, moment: null })
  const local = '#scrimmage/0?tick=0&ship=1&view=map'
  assert.equal(readMomentHash(local).moment, null)
  for (const route of ['#challenge/moving/astra/0', '#starter/cup/astra/0', '#starter/frozen/bogus/1'])
    assert.equal(readMomentHash(`${route}?tick=60&ship=0&view=map`).moment, null)
})

test('recording bounds allow the exact final tick and reject unknown ship slots', () => {
  const route = '#salvage/sol/terra/2'
  const finish = { tick: 7200, ship: 5, view: 'follow' }
  assert.deepEqual(validateMoment(route, finish, 7200, 6), finish)
  assert.equal(validateMoment(route, { ...finish, tick: 7201 }, 7200, 6), null)
  assert.equal(validateMoment(route, { ...finish, ship: 6 }, 7200, 6), null)
  assert.equal(validateMoment(route, { ...finish, ship: -1 }, 7200, 6), null)
  assert.equal(validateMoment(undefined, finish, 7200, 6), null)
  assert.equal(validateMoment('#scrimmage/0', finish, 7200, 6), null)
})
