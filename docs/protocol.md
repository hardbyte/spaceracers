# SpaceRacers multiplayer protocol

The native server serves the game and multiplayer API from the same origin. It listens on `127.0.0.1:5000` by default. `BIND_ADDR` controls the listening address, and `WEB_ROOT` overrides the default web directory. The [published game](deployment.md) points at a separate Cloudflare host running the same Rust room engine. The invite-only browser mode uses the same commands and events over WebRTC. It has no public directory and closes the room when the hosting tab leaves.

## Room discovery

`GET /rooms` returns an array of public rooms that can accept a human player. `trackName` is the name of the circuit, Classic map or arena. `capacity` counts human slots. Circuit rooms reserve `bots` slots. A `classic: true` listing accepts eight people and has zero bots. Arena rooms have six open slots and report how many bots will fill the current vacancies.

```json
[
  {"code":"H7J5WK","trackName":"Orbital Loop","players":2,"capacity":6,"bots":2},
  {"code":"D745RX","trackName":"Drift","players":2,"capacity":6,"bots":4,"arena":true}
]
```

Both public and private rooms accept joins by code. Codes are six characters long and can be entered in either case. A room opens to new players during its initial lobby and after the host opens the lobby for a rematch.

## WebSocket

Connect to `/ws` with `ws:` or `wss:` matching the page scheme. Each application message is one JSON text document with a `type` string. A connection can belong to one room and gets its own player ID. Payloads are limited to 32 KiB and connections are limited to 120 incoming messages per second. The server uses WebSocket pings to detect dropped connections.

### Client commands

| `type` | Other fields | Effect |
| --- | --- | --- |
| `create` | `player`, `track`, `public`, `bots` | Create a circuit lobby with the sender as host. `bots` is an integer from 0 to 7. |
| `createClassic` | `player`, `classic`, `public` | Create a Classic lobby. Select `starmap`, `aga`, `christchurch`, `sydney` (Sydney Harbour), or `swish`. The server supplies the geometry. |
| `createArena` | `player`, `arena`, `public` | Create a six-slot salvage arena lobby with the sender as host. Bots fill all empty slots at the start of the round. |
| `join` | `player`, `code` | Join a lobby with an available slot. |
| `start` | — | Start the countdown from the lobby. Host only. |
| `input` | `turn`, `throttle`, `boost`, `reset`, optional `target` | Set steering and throttle axes in `[-1, 1]`, and two boolean controls. Only the sender's ship uses the input. The optional integer `target` selects arena navigation. |
| `rematch` | — | Open the room's lobby again from the results screen. Host only. |
| `leave` | — | Leave the current room while keeping the socket open. |
| `ping` | `time` | Echo a numeric client timestamp for latency measurement. |

`player` has `name` and `skin` fields. Names are trimmed and must contain 1 to 20 characters without control characters. `skin` has integer fields `hull` and `pattern` in `0..=3` and hex colors `color` and `accent` in `#rrggbb` format. The optional `skin.insignia` string uses 16 hexadecimal digits. Each pair encodes one row of the 8×8 emblem, starting at the top. The most significant bit is the leftmost pixel. Omit this field for a plain hull.

```json
{"type":"join","code":"H7J5WK","player":{"name":"Pilot","skin":{"hull":0,"pattern":0,"color":"#55eeff","accent":"#ff5cbb"}}}
```

`track` has `name`, `theme`, `width`, `laps`, `points`, and `boosts`. The `points` array contains closed-circuit control points represented as `[x, y]`. Point 0 marks the start and finish line. The `boosts` array lists zero-based indices of control points with boost pads. The server and editor share the core track validator.

Send the current controls regularly during the countdown and play, including neutral controls when keys are released. Input expires to neutral controls after 750 ms without an update. Negative steering turns left, and negative throttle brakes or reverses. A new press of `reset` returns a racer to the course or an arena pilot to their station. Arena reset forfeits any carried cargo.

In an arena, set `target` to `-1` for the player's station or a zero-based signal index to use automatic navigation. `boost` also applies to automatic navigation. Omit `target` to resume manual flight. The server rejects a target for circuit and Classic rooms and rejects arena targets outside the valid range. Arena map fields, validation, and scoring are documented in [Salvage arenas](arena.md).

An optional `gates` array on a track lists the indices of nodes with sliding barriers. A gate can’t share a node with the start or a boost pad. The server checks spacing at the starting grid and between gates. Each barrier moves in a six-second cycle. The simulation tick determines its location, so the WebAssembly client can render gates directly from the map and tick.

### Server events

| `type` | Other fields | Meaning |
| --- | --- | --- |
| `lobby` | `code`, `you`, `host`, `players`, `track`, `classic` or `arena`, `public`, `bots`, `phase` | Full room membership and configuration. `you` and `host` are player IDs. Each entry in `players` has `id`, `name`, `skin`, and `connected`. Only the relevant map field is present. |
| `countdown` | `ms` | Countdown time in milliseconds. The server sends 3000, 2000, 1000, and 0 under normal operation. Zero marks the start. |
| `state` | `tick`, `ships`, `done`, `remainingMs` | Authoritative circuit snapshot, sent at tick 0 during countdown and then about 20 times per second. `done` marks final results. |
| `classicState` | `tick`, `ships`, `done`, `remainingMs` | Authoritative point-to-point snapshot at the same rate as `state`. Each ship has a separate finish flag and time. |
| `arenaState` | `state`, `done` | Authoritative arena snapshot, sent at tick 0 during countdown and then about 20 times per second. `state` contains `tick`, `scores`, `ships`, `cooldowns`, and `walls`. `done` marks the final scores. |
| `left` | — | Acknowledges a `leave` command. |
| `error` | `message` | The server rejected a command. |
| `pong` | `time` | Echo of the timestamp from `ping`. |

The server simulates at 60 Hz. In `state`, ship order matches the `players` array followed by the bots. Display fields on a ship are `x`, `y`, `vx`, `vy`, `angle` (clockwise radians), `lap` (one-based), `progress` (0 to 1), `place` (one-based), `energy` (0 to 1), `boosting`, and `finished` (the finish tick or `null`). The full snapshot also contains fields used to restore the core simulation for client-side prediction.

For circuit races, `remainingMs` is the time left until the 5-minute race limit. When the first ship finishes, the limit shortens to 20 seconds after that finish if that comes sooner. The race also ends once every ship has finished or retired. Unfinished racers show `finished: null`. A player who disconnects before finishing retires. The player's `retired: true` ship stays in its original slot for results and stops interfering with other pilots.

Classic uses the same deadlines and slot ordering as circuit races. Each pilot starts from the centre of the same launch zone and collides only with the map. A new reset press returns that ship to the start but the race clock continues. Each `classicState.ships` entry contains `x`, `y`, `vx`, `vy`, `angle`, `radius`, `tick`, `energy`, `boosting`, `collision`, `finished` and `retired`. `finished` is a boolean. When true, the ship’s `tick` is its finish time in 60ths of a second, even for a pilot who later retires. Identical finish ticks share a place.

For arenas, each player occupies their index in `players` and the rest of the six slots are bots. Even slots belong to team 0 and odd slots to team 1. A bot takes over a slot if its player disconnects during a round. The round ends at `state.tick === arena.seconds * 60` with the highest banked score winning, or a draw if the scores tie.

`phase` is `lobby`, `countdown`, `racing`, or `results`. During play and results, departing players retain their slots with `connected: false`. The rematch lobby drops these entries, so it can accept new players. The host role passes to the earliest remaining connected player. A room is removed after its final player leaves.
