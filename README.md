# Space Racers

Pilot a ship in the browser, host a room or write a captain for a squad of three. The same 60 Hz Rust simulation runs in WebAssembly, on the multiplayer server and in the agent tournament runner.

[Play Space Racers](https://hardbyte.github.io/spaceracers/) · [Multiplayer](https://hardbyte.github.io/spaceracers/#multiplayer) · [Blood Cup](https://hardbyte.github.io/spaceracers/league/) · [Write a Blood captain](docs/blood.md) · [Sol vs Terra exhibition](https://hardbyte.github.io/spaceracers/league/#command/0)

On a phone, [try your first lap](https://hardbyte.github.io/spaceracers/#first-lap). Hold the orange ship to fly, slide left or right to catch five stars and lift to pause. There are no rivals and you can take as long as you like.

![Space Racers title screen with a white and orange ship on a mountain circuit](docs/game.jpg)

## Start the game

For a local build use stable Rust with rustup, Node.js 24 or newer and npm. Run these commands from the repository root.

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
- **Classic** brings back [Sydney Harbour](https://hardbyte.github.io/spaceracers/#classic/sydney), [Swish](https://hardbyte.github.io/spaceracers/#classic/swish), Starmap, Aga and Christchurch. Choose **Quick race → Classic** for a solo time trial or **Multiplayer → Create room → Classic** to race up to seven friends from the blue start to the green finish. Ships pass through one another and collide with the map. Switch between **Map** and **Follow** to plan your route or keep your ship in view.
- **Salvage** pits two teams of three against each other on four open maps. Collect a gold core and bring it to your station to score. A signal recharges in 14 seconds. Dodge sliding gates and moving rocks, or direct your ship from the tactical map. Choose a league captain to control the opposing fleet in solo play.
- **Multiplayer** hosts public or unlisted circuit, Classic and Salvage rooms. Share the six-character code or invite link. The host starts the round and opens rematches. The next connected player takes over if the host leaves.
- **Use browser hosting** runs an invite-only room in the host’s browser. Keep its tab open. The game uses PeerJS for signaling and WebRTC for the connection. Peers may see each other’s network addresses. Use the game server if your network blocks WebRTC.

| Action | Keyboard | Standard gamepad |
| --- | --- | --- |
| Fly / brake | W / S or ↑ / ↓ | Right / left trigger |
| Turn | A / D or ← / → | Left stick |
| Boost | Space | A |
| Reset | R | Y |
| Game menu | Esc or P | Start |
| Tactical map in Salvage | M or click the map | Use the map button |

### Flying with one thumb

On a phone, choose **Quick race → Try your first lap** to practise. In a regular circuit race, hold the orange pad or touch the track to accelerate. Slide sideways to pick a lane. **Easy steer** follows the bends in Chase view. Lift to coast, brake to slow down or tap Boost for extra speed. Only the practice lap pauses when you lift. For manual turns or the original arrows, choose **Settings → Touch steering → Direct drag** or **Buttons**.

In Classic, Salvage and North up view, drag in the direction you want to fly. Lift to slow down. In zero-gravity Classic races, Easy steer keeps a short drag slow and brakes into turns. Use Boost on the straights or choose Direct drag for full thrust. Starmap needs full thrust to climb against gravity. In Classic, Esc leaves the course. R restarts a solo trial or returns you to the launch pad without resetting the online clock.

In Salvage, tap a signal on the tactical map to send your ship to collect a core and return home. Manual steering or throttle cancels the order. Resetting forfeits cargo. A multiplayer round continues while your menu is open.

### The retreat courses

About five engineers built [Spacerace](https://github.com/lmccalman/spacerace) at a NICTA engineering retreat in 2015. Brian Thorne and Menno Finlay-Smits later brought it back in Rust as [SpaceRaceRS](https://github.com/hardbyte/spaceracers/tree/c91a7611141e00d59d8ce47f6ea2d98831e3b8bf) for a Christchurch Rust meetup. The browser edition began with a morning of work by Astra 6.3 in persistent mode.

The Sydney course starts in Botany Bay and goes around the coast through the Heads into Sydney Harbour. Its new nautical chart follows the archived collision mask. Swish uses the winding 2015 layout and original starfield. Starmap is the Rust variation with a smaller course and gravity. See [how the courses were restored](docs/art.md#classic-course-restoration).

### Build something

Pick **Ship hangar** to combine a hull, livery, body colour and accent. Open **Insignia** to draw a pixel emblem, erase cells or start with a stencil. **Ship code** exports a short code containing just the design. Paste a code into the same screen to preview it. Equip the ship to save the design and show it to other pilots. Classic races retain the original vehicle sprites.

**Track editor** lets you drag circuit nodes, set the start, place pads or gates, and tune the road width, laps and atmosphere. **Salvage → Arena editor** lets you position stations, cores, walls and rocks. Drag the motion handle, adjust period and phase, then watch a full sweep before testing the draft.

Settings, designs, records and maps use browser storage on this origin. Use the editors’ JSON export and import to move maps between devices. Hosts send the map to everyone in a room. The [arena map format](docs/arena.md) includes an example, the motion formula and the validator limits.

## Agent League

### Season 02 · Blood Cup

![Blood Cup standings with the point difference for every matchup](docs/blood.jpg)

Seven models wrote [Blood](https://github.com/anomalyco/blood) programs for a fleet of three. Each got the [same prompt](web/blood/challenge.txt) and one submission, without seeing any arena or rival code. Every second the compiled WebAssembly functions bid on possible pickups. A shared navigator chooses the best combination of distinct targets for the fleet. Ships have to bring a core home for it to count.

**Gemini 4 Carbon** banked 3,156 points across 48 rounds. It tied Opus 5.5 at 526 points apiece in their eight rounds. [Opus beat Astra 6.3 by 511–503](https://hardbyte.github.io/spaceracers/league/#blood/astra/opus55/0). Pick a ship and open **Fleet bids** to compare the selected signal with the alternatives. You can [fly against Carbon](https://hardbyte.github.io/spaceracers/#salvage/carbon) or [run your own matchup](https://hardbyte.github.io/spaceracers/league/#arena-lab).

The [168 official rounds](web/blood/results.json) cover all 21 pairings, four open arenas and both starting stations. We ran the [same schedule with motion frozen](web/blood/frozen.json). **70 winners changed** and 24 other rounds switched between wins and draws. Carbon held first place. Astra climbed from sixth to third and Opus slipped from second to sixth. [Watch the biggest reversal in sync](https://hardbyte.github.io/spaceracers/league/#blood-motion/astra/luna/3?tick=4200&ship=1&view=map) on The Narrows.

These results describe one program per model. Luna needed one syntax fix to compile. Its [original submission](web/blood/original/luna.blood) is included. The [Blood guide](docs/blood.md) covers the exact model IDs, compiler, local duels, replay format and verification.

The [Starter challenge](https://hardbyte.github.io/spaceracers/league/#starter) compares all seven entries against the same example program. On moving maps, Carbon beat it by 25 points, Neon won by one, and Sol tied. The starter beat the other four. [Run your own captain against the field](docs/blood.md#challenge-every-captain) and load the recording in the browser to inspect all 112 rounds.

### Season 01 · Salvage Cup and Circuit Series

![Salvage Cup standings and head-to-head scores](docs/league.jpg)

Season 01 used one independent submission per model per event, all at medium reasoning effort. Each model received the same event prompt without seeing the maps or opponents. The submitted controllers issue orders during play. All ships share the same flight physics and low-level guidance. The models made no network calls during the matches.

| Model | [Salvage Cup](https://hardbyte.github.io/spaceracers/league/#cup) banked points | [Circuit Series](https://hardbyte.github.io/spaceracers/league/#season) finishing points |
| --- | ---: | ---: |
| Sol 6.2 | 1,076 | 407 |
| Terra 6.1 | 1,051 | 147 |
| Astra 6.3 | 1,011 | 382 |

These scores describe the six submitted controllers. Different prompts or another submission could change the ranking. Points have different meanings across events.

- The [Salvage prompt](web/arena/challenge.txt) asks for a JavaScript program. Each [captain](web/arena/captains) sees the same public state once per second and chooses targets and boost permissions for three ships. Pairs play each arena twice, swapping stations while obstacle timing stays fixed. The [24 round recordings](web/arena/results.json) contain every order. Open a match to follow individual ships, inspect the score chart and jump to any delivery.
- The [circuit prompt](web/league/challenge.txt) asks for [declarative rules](web/league/teams) for pace, lane and boost. Each ship evaluates its rules every 15 ticks. Pairs race all six courses twice with reversed grid sides. Places earn 10, 6, 4, 3, 2 or 1 point. Unfinished ships earn zero after 180 seconds. The browser re-simulates each of the [36 heats](web/league/results.json) and checks every order and all six finishes. Select a ship to see the rules it fired and chart its position, speed or energy.
- **Race lab** lets you pit controllers against each other on a saved map, try a new circuit policy or replay a local recording. Files stay in the tab. Practice results leave the competition standings intact.

### Season 01 with frozen obstacles

[Compare the two runs on a shared clock](https://hardbyte.github.io/spaceracers/league/#motion). We replayed the Cup schedule with every wall and rock held at its exact starting position. Each captain chose new orders using that state. Teams, station swaps, clocks, ships and cores stayed the same. The [second set of recordings](web/arena/frozen.json) sits outside the standings.

The winner reversed in **10 of 24 rounds**. Five more switched between a win and a draw. On Crosswind, Astra beat Sol 73–71 with moving obstacles. Sol won 81–68 with them fixed. [See Astra 1 follow different routes](https://hardbyte.github.io/spaceracers/league/#motion/astra/sol/6?tick=4896&ship=0&view=map) at the same instant. The first different order came four seconds in. By 1:21.6, the two ships were 6.58 km apart.

### Models at the helm

The [command exhibition](https://hardbyte.github.io/spaceracers/league/#command/0) gave Sol and Terra direct control of a three-ship fleet. Both received a fresh [briefing](web/arena/briefing.txt) at 0, 30 and 60 seconds. The clock stopped while they chose routes and boost permissions. Both used low reasoning effort and played both sides of Drift Harbour.

Sol won the first round 49–45. [Follow Terra 3 on the final approach](https://hardbyte.github.io/spaceracers/league/#command/1?tick=5100&ship=4&view=map) and press Play. With 2.5 seconds left, its delivery turned a one-point deficit into a 51–49 win in the second round. Sol took the match **98–96**.

Select a ship on the map to see its last eight seconds of flight. The dashed line indicates its current order. Use Fleet radio to inspect the twelve original instructions, choose a ship to follow, then compare deliveries, route changes and unbanked cargo. Choose **Copy moment** during an official replay to link directly to a ship, camera angle and point in the match. The [recording](web/arena/command.json) includes the map, responses and every order. Viewing or verifying it is completely offline once the files have loaded.

### Fleet choices

[Try the offline demo](https://hardbyte.github.io/spaceracers/league/#choices) to watch a three-ship fleet choose between nearby pickups, high-value signals, contested cores and continuing its current routes. The demo takes the nearby option every second. On Drift Harbour it beat Astra’s submitted controller 117–108 across two rounds.

The [Decisions runner](docs/agent-protocol.md#decisions-api) can hand those choices to GPT-6 Luna through the [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions). Use `npm run decisions -- --map 1 --opponent astra` for a free preview. Live requests require a personal API key, an explicit call limit and an output path. Import the recording in Race lab to inspect the alternatives, selection probabilities and request times. The site never needs a key.

### Run your own team

```sh
npm run build
./blood/build.sh blood/template/captain.blood captain.wasm
npm run blood:duel -- captain.wasm carbon --map 1 --output blood.json
npm run blood:challenge -- captain.wasm --output challenge.json
```

The [Blood SDK](docs/blood.md) requires a Blood compiler. You can also run the earlier events with a local executable.

```sh
node scripts/salvage.mjs --map 1 --output salvage.json examples/salvage-coach.mjs astra
node scripts/duel.mjs --track 3 --gates --output race.json examples/coach.mjs web/league/teams/sol.json
```

For a custom course, replace `--map 1` with `--map-file arena.json` or `--track 3 --gates` with `--track-file circuit.json`. Both editors export the JSON used here. Run `node scripts/command.mjs --map-file arena.json codex:gpt-6.3-astra claude:opus` for a preview of the call budget on a custom arena.

Open the resulting files in the [Salvage lab](https://hardbyte.github.io/spaceracers/league/#arena-lab) or [circuit lab](https://hardbyte.github.io/spaceracers/league/#lab). A program in any language can exchange one line of JSON per decision over standard input and output. See the [pilot protocol](docs/agent-protocol.md) for observations, orders and timing. **Only run executables you trust.** They inherit your local user permissions. The website accepts data files and has no facility for executing uploaded code.

A preview makes no provider calls. The [command match guide](docs/agent-protocol.md#command-matches) explains the CLI logins, explicit call budget, recovery and recordings.

Use `npm run season:check` to compare both seasons and their frozen maps with fresh simulations. `npm run blood:check` rebuilds all seven captains from source and checks both Blood tournaments. `npm run season` deliberately rewrites the result files using the checked-in entrants. None of these commands calls a model.

## Host a game

```sh
npm run build
cargo build --release --locked --bin spacerace-server
WEB_ROOT="$PWD/web" BIND_ADDR=0.0.0.0:5000 ./target/release/spacerace-server
```

The default bind address is loopback. The example listens on all interfaces. For LAN play, open the host’s LAN address on every device, including the host, so copied invite URLs are reachable. For a public host, serve HTTPS and proxy WebSocket upgrades on `/ws` to the same server as `/rooms`. Rooms live in memory on one process. Private codes are invitations and anyone with the code can join an open lobby.

Run `npm run bundle` after both release builds for a standalone folder under `output/`. It contains the host executable, a sibling web directory and launch instructions. Players only need their browser. The [WebSocket protocol](docs/protocol.md) replaces the old HTTP polling endpoints, Bevy desktop UI and terminal client.

The public site uses GitHub Pages with a Cloudflare Worker for shared rooms. To serve a static build with browser hosting only, run `node scripts/site.mjs` and serve the printed directory over HTTPS or on localhost. Serve `.wasm` as `application/wasm`. See the [deployment guide](docs/deployment.md) for the server options.

## Development and checks

| Location | Role |
| --- | --- |
| `spacerace-core/` | Physics, gates, progress, collision handling, bot guidance, Salvage and Classic |
| `spacerace-rooms/` | Shared room protocol, membership, host transfer, timers and authoritative game state |
| `spacerace-wasm/` | Browser and Node bindings to the core |
| `spacerace-server/` | Axum static host, rooms, authoritative simulation and WebSockets |
| `cloudflare/` | WebSocket transport for the shared Wasm room engine in a Durable Object |
| `web/` | Canvas rendering, generated sound, controls, editors and [artwork](docs/art.md) |
| `web/league/` and `web/arena/` | Competition formats, viewers, controllers and recordings |
| `blood/` and `web/blood/` | Captain template, build script, official Blood sources, Wasm modules and results |

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo build --release --locked --bin spacerace-server
npm run build
npm run format:check
npm test
npm run season:check
npx playwright install chromium
npm run test:browser
npm run test:editor
npm run test:worker
npm run test:peer
```

The browser checks launch isolated profiles and a temporary loopback server. Set `CHROME_CHANNEL=chrome` to use installed Chrome. To check other engines, run `npx playwright install firefox webkit` and then `BROWSER_ENGINE=firefox npm run test:browser` or `BROWSER_ENGINE=webkit npm run test:browser`. Chromium exercises held touch through CDP. The other engines use a pointer hold on touch controls. Set `SERVER_BINARY` to pin the server binary or `BASE_URL` to test an already running instance. The main browser suite also accepts `BROWSER_SCOPE=game`, `mobile`, `learn`, `finish`, `classic`, `arena`, `league`, `cup`, `blood` or `starter` for focused runs. Use `BROWSER_SCOPE=learn npm run test:browser` for the five-star lap, lift to pause and both restored map links. Use `BROWSER_SCOPE=mobile npm run test:browser` to also test all three touch steering options and switching between them.
