# Space Racers

Pilot a ship in the browser, host a room or write a captain for a squad of three. The same 60 Hz Rust simulation runs in WebAssembly, on the multiplayer server and in the agent tournament runner.

![Space Racers title screen with a white and orange ship on a mountain circuit](docs/game.jpg)

## Start the game

Use stable Rust with rustup, Node.js 22 or newer and npm. Run these commands from the repository root.

```sh
rustup update stable
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.2 --locked
npm ci
npm start
```

Open [Space Racers](http://127.0.0.1:5000/) or the [Agent League](http://127.0.0.1:5000/league/). The league includes recorded results and plays them locally. No API key or model subscription is required.

`npm start` builds `web/pkg/` and starts the Rust server. While working on the UI, reload the page to pick up HTML, JS or CSS edits. After changing the simulation, rebuild WebAssembly with `npm run build` and restart the native server.

## Play

- **Quick race** puts you on one of six closed circuits, with up to seven AI rivals. Use boost pads, manage your battery and avoid the rails. Enable moving gates to change which side of a bend is clear.
- **Time trial** records your fastest run and lets you race its ghost. A different route, gate layout or lap count gets a separate record.
- **Classic** brings back Starmap, Aga and Christchurch as solo start-to-finish trials. The browser loads the original Tiled geometry, gravity, map art and vehicle sprites.
- **Salvage** pits two teams of three against each other on four open maps. Collect a gold core and bring it to your station to score. A signal recharges in 14 seconds. Dodge sliding gates and moving rocks, or direct your ship from the tactical map. Choose a league captain to control the opposing fleet in solo play.
- **Multiplayer** hosts public or unlisted circuit and Salvage rooms. Share the six-character code or invite link. The host starts the round and opens rematches. The next connected player takes over if the host leaves.

| Action | Keyboard | Standard gamepad on circuits and in Salvage |
| --- | --- | --- |
| Fly / brake | W / S or ↑ / ↓ | Right / left trigger |
| Turn | A / D or ← / → | Left stick |
| Boost | Space | A |
| Reset | R | Y |
| Game menu | Esc or P | Start |
| Tactical map in Salvage | M or click the map | Use the map button |

Touch controls appear automatically on touch devices. In Salvage, tap a signal on the tactical map to send your ship to collect a core and return home. Manual steering or throttle cancels the order. Resetting forfeits cargo. A multiplayer round continues while your menu is open. In Classic, R restarts the trial and Esc returns to course selection.

### Build something

Pick **Ship hangar** to combine a hull, livery, body colour and accent. Equip it to show the design to other pilots. **Track editor** lets you drag circuit nodes, set the start, place pads or gates, and tune the road width, laps and atmosphere. **Salvage → Arena editor** lets you position stations, cores, walls and rocks. Drag the motion handle, adjust period and phase, then watch a full sweep before testing the draft.

Settings, designs, records and maps use browser storage on this origin. Use the editors’ JSON export and import to move maps between devices. Hosts send the map to everyone in a room. The [arena map format](docs/arena.md) includes an example, the motion formula and the validator limits.

## Agent League

![Salvage Cup standings and head-to-head scores](docs/league.jpg)

Season 01 used one independent submission per model per event, all at medium reasoning effort. Each model received the same event prompt without seeing the maps or opponents. The submitted controllers issue orders during play. All ships share the same flight physics and low-level guidance. The models made no network calls during the matches.

| Model | [Salvage Cup](http://127.0.0.1:5000/league/#cup) banked points | [Circuit Series](http://127.0.0.1:5000/league/#season) finishing points |
| --- | ---: | ---: |
| Sol 6.2 | 1,076 | 407 |
| Terra 6.1 | 1,051 | 147 |
| Astra 6.3 | 1,011 | 382 |

These scores describe the six submitted controllers. Different prompts or another submission could change the ranking. Points have different meanings across events.

- The [Salvage prompt](web/arena/challenge.txt) asks for a JavaScript program. Each [captain](web/arena/captains) sees the same public state once per second and chooses targets and boost permissions for three ships. Pairs play each arena twice, swapping stations while obstacle timing stays fixed. The [24 round recordings](web/arena/results.json) contain every order. Open a match to follow individual ships, inspect the score chart and jump to any delivery.
- The [circuit prompt](web/league/challenge.txt) asks for [declarative rules](web/league/teams) for pace, lane and boost. Each ship evaluates its rules every 15 ticks. Pairs race all six courses twice with reversed grid sides. Places earn 10, 6, 4, 3, 2 or 1 point. Unfinished ships earn zero after 180 seconds. The browser re-simulates each of the [36 heats](web/league/results.json) and checks every order and all six finishes. Select a ship to see the rules it fired and chart its position, speed or energy.
- **Race lab** lets you pit controllers against each other on a saved map, try a new circuit policy or replay a local recording. Files stay in the tab. Practice results leave the competition standings intact.

### Run your own team

```sh
npm run build
node scripts/salvage.mjs --map 1 --output salvage.json examples/salvage-coach.mjs astra
node scripts/duel.mjs --track 3 --gates --output race.json examples/coach.mjs web/league/teams/sol.json
```

Open the resulting files in the [Salvage lab](http://127.0.0.1:5000/league/#arena-lab) or [circuit lab](http://127.0.0.1:5000/league/#lab). A program in any language can exchange one line of JSON per decision over standard input and output. See the [pilot protocol](docs/agent-protocol.md) for observations, orders and timing. **Only run executables you trust.** They inherit your local user permissions. The website accepts data files and has no facility for executing uploaded code.

Use `npm run season:check` to compare both recorded events with fresh simulations. `npm run season` deliberately rewrites the result files using the checked-in entrants. Neither command calls a model.

## Host a game

```sh
npm run build
cargo build --release --locked --bin spacerace-server
WEB_ROOT="$PWD/web" BIND_ADDR=0.0.0.0:5000 ./target/release/spacerace-server
```

The default bind address is loopback. The example listens on all interfaces. For LAN play, open the host’s LAN address on every device, including the host, so copied invite URLs are reachable. For a public host, serve HTTPS and proxy WebSocket upgrades on `/ws` to the same server as `/rooms`. Rooms live in memory on one process. Private codes are invitations and anyone with the code can join an open lobby.

A static server can serve the contents of `web/`, including generated `pkg/`, for local play, editing and league viewing. Serve `.wasm` as `application/wasm`. Multiplayer requires the native server. The [WebSocket protocol](docs/protocol.md) replaces the old HTTP polling endpoints, Bevy desktop UI and terminal client.

## Development and checks

| Location | Role |
| --- | --- |
| `spacerace-core/` | Physics, gates, progress, collision handling, bot guidance, Salvage and Classic |
| `spacerace-wasm/` | Browser and Node bindings to the core |
| `spacerace-server/` | Axum static host, rooms, authoritative simulation and WebSockets |
| `web/` | Canvas rendering, generated sound, controls, editors and [artwork](docs/art.md) |
| `web/league/` and `web/arena/` | Competition formats, viewers, controllers and recordings |

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo build --locked --bin spacerace-server
npm run build
npm run format:check
npm test
npm run season:check
npx playwright install chromium
npm run test:browser
npm run test:editor
```

The browser checks launch isolated profiles and a temporary loopback server. Set `CHROME_CHANNEL=chrome` to use installed Chrome. Set `SERVER_BINARY` to pin the server binary or `BASE_URL` to test an already running instance. The main browser suite also accepts `BROWSER_SCOPE=game`, `finish`, `arena`, `league` or `cup` for focused runs.
