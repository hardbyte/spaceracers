import assert from 'node:assert/strict'
import test from 'node:test'
import {
  designCode,
  defaultSkin,
  insigniaPath,
  pixels,
  readDesign,
  shipArt,
  validSkin,
} from '../web/ships.js'
import { encodePixels } from '../web/insignia.js'

test('eight by eight insignias retain each square through the hex representation', () => {
  for (let i = 0; i < 64; i++) {
    const cells = Array.from({ length: 64 }, (_, j) => j === i)
    const mask = encodePixels(cells)
    assert.equal(mask.length, 16)
    assert.deepEqual(pixels(mask), cells)
    assert.equal(insigniaPath(mask), `M${i % 8} ${i >> 3}h1v1h-1Z`)
  }
  assert.equal(encodePixels(Array(64).fill(true)), 'ffffffffffffffff')
})

test('portable designs contain only the hull, livery, colors and optional insignia', () => {
  assert.equal(designCode(defaultSkin), 'SR1-00-FFF3DF-FF621E')
  assert.deepEqual(readDesign(designCode(defaultSkin)), defaultSkin)
  for (let hull = 0; hull < 4; hull++)
    for (let pattern = 0; pattern < 4; pattern++) {
      const skin = { ...defaultSkin, insignia: '183c7e1818181818', hull, pattern }
      const code = designCode({ ...skin, name: 'Do not share' })
      assert.ok(!code.includes('Do not share'))
      assert.deepEqual(readDesign('  ' + code + ' '), skin)
      assert.match(shipArt(skin), /class="ship-insignia"/)
    }
})

test('invalid designs are rejected before display or import', () => {
  for (const bad of ['#303', 'f'.repeat(17), ['a'.repeat(16)], null, '0123456789abcdgg']) {
    const draft = { ...defaultSkin, insignia: bad }
    assert.ok(!validSkin(draft))
    assert.equal(shipArt(draft), shipArt(defaultSkin))
    assert.throws(() => designCode(draft))
  }
  for (const bad of [
    'SR1-04-000000-FFFFFF',
    'SR1-00-000000-FFFFFF-bad',
    'SR1-00-010203-04050G',
    'SR1-11-000000-FFFFFF-0000000000000000-00',
    '',
    'https://example.com',
  ]) {
    assert.equal(readDesign(bad), null)
  }
})
