import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { initSync, Relay } from '../web/pkg/engine.js'
import { circuits, movingGates } from '../web/circuits.js'
import { arenas } from '../web/arena/maps.js'
import { defaultSkin } from '../web/ships.js'

initSync({ module: await readFile(new URL('../web/pkg/engine_bg.wasm', import.meta.url)) })

test('one Wasm host keeps full circuit, Classic and Salvage rooms isolated when all three hosts leave', () => {
  const relay = new Relay()
  const rooms = [
    {
      name: 'Circuit',
      count: 8,
      event: 'state',
      setup: { type: 'create', track: { ...circuits[0], gates: movingGates(circuits[0]) }, bots: 0 },
    },
    { name: 'Classic', count: 8, event: 'classicState', setup: { type: 'createClassic', classic: 'aga' } },
    { name: 'Salvage', count: 6, event: 'arenaState', setup: { type: 'createArena', arena: arenas[0] } },
  ]
  let now = 0
  // The transport intentionally supplies one repeated seed. Every open room still needs its own code.
  const send = (id, command) => relay.message(id, JSON.stringify(command), now, 42)
  const drain = () => JSON.parse(relay.drain()).map(([id, msg]) => [id, JSON.parse(msg)])
  try {
    for (const room of rooms) {
      room.members = []
      for (let i = 0; i <= room.count; i++) {
        const id = relay.connect()
        assert.notEqual(id, 0)
        const player = {
          name: room.name + ' ' + (i + 1),
          skin: { ...defaultSkin, insignia: id.toString(16).padStart(16, '0') },
        }
        send(
          id,
          i === 0 ? { ...room.setup, player, public: true } : { type: 'join', player, code: room.code },
        )
        const events = drain()
        if (i === room.count) {
          assert.equal(events.length, 1)
          assert.equal(events[0][0], id)
          assert.match(events[0][1].message, /room is full/i)
          relay.disconnect(id)
          continue
        }
        room.members.push(id)
        assert.equal(events.length, room.members.length)
        room.code ??= events[0][1].code
        for (const [dest, lobby] of events) {
          assert.equal(lobby.type, 'lobby')
          assert.equal(lobby.code, room.code)
          assert.equal(lobby.you, dest)
          assert.deepEqual(
            lobby.players.map((p) => p.id),
            room.members,
          )
          assert.deepEqual(lobby.players[i].skin, player.skin)
        }
      }
    }
    assert.equal(new Set(rooms.map((r) => r.code)).size, 3)
    assert.deepEqual(JSON.parse(relay.rooms()), [], 'Full rooms disappear from the public directory')
    assert.equal(relay.active, false)
    for (const room of rooms) send(room.members[0], { type: 'start' })
    const grid = drain()
    assert.equal(relay.active, true)
    for (const room of rooms) {
      const frames = grid.filter(([id, m]) => room.members.includes(id) && m.type === room.event)
      assert.equal(frames.length, room.count)
      for (const [, m] of frames) {
        const state = m.state || m
        assert.equal(state.ships.length, room.count)
        assert.equal(state.tick, 0)
      }
    }
    now = 3000
    relay.advance(now)
    drain()
    for (const room of rooms) {
      relay.disconnect(room.members.shift())
      const lobby = drain()
      assert.equal(lobby.length, room.members.length)
      for (const [dest, m] of lobby) {
        assert.equal(m.type, 'lobby')
        assert.equal(m.host, room.members[0])
        assert.equal(m.you, dest)
        assert.equal(m.players[0].connected, false)
      }
      for (const id of room.members)
        send(id, { type: 'input', turn: 0, throttle: 1, boost: false, reset: false })
    }
    for (let tick = 1; tick <= 30; tick++) {
      now = 3000 + (tick * 1000) / 60
      relay.advance(now)
      const batch = drain()
      if (tick % 3) {
        assert.equal(batch.length, 0)
        continue
      }
      for (const room of rooms) {
        const received = batch.filter(([id]) => room.members.includes(id))
        assert.equal(received.length, room.count - 1)
        const expected = received[0][1]
        for (const [, msg] of received) assert.deepEqual(msg, expected)
        assert.equal(expected.type, room.event)
        const state = expected.state || expected
        assert.equal(state.tick, tick)
        assert.equal(state.ships.length, room.count)
        const moving = (s) => Math.hypot(s.vx, s.vy) > 0
        assert.ok(state.ships.slice(1).every(moving))
        if (room.event === 'arenaState') assert.ok(moving(state.ships[0]), 'Bot takes over the departed host')
        else assert.equal(state.ships[0].retired, true)
      }
    }
    for (const { members } of rooms) for (const id of members) relay.disconnect(id)
    assert.equal(relay.active, false)
    assert.deepEqual(JSON.parse(relay.rooms()), [])
    assert.deepEqual(drain(), [])
  } finally {
    relay.free()
  }
})
