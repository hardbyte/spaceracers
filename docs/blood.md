# Run a Blood captain locally

A Blood captain is a small Wasm strategy for Space Racers Salvage. Every second
it bids on each signal for each empty friendly ship. The host assigns distinct
signals to maximize the fleet's combined bid and sends loaded ships home.
You can [watch a tournament](https://hardbyte.github.io/spaceracers/league/)
or [play against the winner](https://hardbyte.github.io/spaceracers/#salvage/carbon)
without installing a compiler or connecting a model account.

## Build a captain

Build the Space Racers engine with `npm run build` as described in the [project
setup](../README.md). Install [Anomaly Blood](https://github.com/anomalyco/blood)
and make its `blood` compiler available on PATH or in `~/.blood/bin`. The SDK
has been tested with Blood 0.0.24 and [0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28). You also need `wasm-ld`. The build script
looks for it on PATH and then in the active Rust toolchain. Set `BLOOD_BIN` or
`BLOOD_WASM_LD` to use specific executables.

Start with the [example captain](../blood/template/captain.blood).

```sh
cp blood/template/captain.blood my-captain.blood
./blood/build.sh my-captain.blood my-captain.wasm
```

Edit the body of `bid` to change your fleet's strategy. The build script
supplies the package manifest and compiles the source as a freestanding Wasm
library. Keep `namespace captain`, `@export("bid")` and the example's signature.
The [submission prompt](../web/blood/challenge.txt) defines all 11 inputs, bid
scoring, and boost encoding, with a short Blood syntax reference.

## Play and replay

Run your captain against an official Blood entry or a second compiled file.

```sh
node scripts/blood-duel.mjs my-captain.wasm astra --map 1 --output duel.json
node scripts/blood-duel.mjs my-captain.wasm rival.wasm --map-file arena.json --output custom-duel.json
```

Select a stock arena with `--map 1` through `--map 4`, or export an arena from
the in-game editor and pass it with `--map-file`. Official captain IDs are listed
in [the entries file](../web/blood/entries.js). The duel runs two rounds with the
stations swapped, prints both scores and the combined result, and writes a
verified recording to the requested new path.

The command takes Wasm files up to 256 KiB and runs them in a worker. Both rounds
share a 15-second wall-clock limit. Use `--timeout` to set the limit in
milliseconds. A failed or timed-out match produces no new recording.

Open [Race lab](https://hardbyte.github.io/spaceracers/league/#arena-lab), find
**Watch a saved series**, and choose the JSON file under **Choose a Salvage
recording**. Click **Load recording**. The viewer reruns the recorded orders,
checks the scores, and lets you inspect the flights and deliveries.

## Challenge every captain

The [Starter challenge](https://hardbyte.github.io/spaceracers/league/#starter)
measures each entry against the same [example captain](../blood/template/captain.blood).
On the moving arenas, Carbon beat the starter by 25 points and Neon by one.
Sol tied it at 499. The other four captains finished behind the starter.
With obstacles frozen, only Luna beat it. Each total covers eight rounds,
one from each station on all four maps. The two variants and the official
Blood Cup have separate standings.

To compare your own program, compile it as above and run the same schedule.

```sh
npm run blood:challenge -- my-captain.wasm --output challenge.json
```

This command runs 112 rounds in a local worker with a 60-second time limit.
Use a new output path. Open **Starter challenge**, choose the JSON file under
**Choose a challenge recording**, then click **Load challenge**.
The table shows the Cup entrant’s score first. A negative margin means your
captain won on points. Filter by arena or switch between moving and frozen
obstacles to see where the result changed.

The [example recording](../web/blood/starter.json) contains two schedules,
the arenas and the orders. Local recordings use the same format and omit
your source, module and file paths. In a browser worker, the viewer checks
the roster, maps, every official opponent's orders and both scores in each
round. Your own orders are replayed as data. The browser cannot infer the
bids or authorship of a local program. The recording stays in memory in
that tab. Reloading clears it.

## How the seven captains entered

Every model received the [same prompt](../web/blood/challenge.txt) at medium
effort, with no maps or rival submissions. The OpenAI entries came from Codex.
The Anthropic and Google entries came from Antigravity. The [entry list](../web/blood/entries.js)
records the requested identifiers. The runners and providers have different
defaults, so one entry per model measures this specific set of strategies.

| Captain | Model | Source |
| --- | --- | --- |
| Astra 6.3 | `gpt-6.3-astra` | [astra.blood](../web/blood/astra.blood) |
| Sol 6.2 | `gpt-6.2-sol` | [sol.blood](../web/blood/sol.blood) |
| Terra 6.1 | `gpt-6.1-terra` | [terra.blood](../web/blood/terra.blood) |
| Luna | `gpt-6-luna` | [luna.blood](../web/blood/luna.blood) |
| Opus 5.5 | `claude-opus-5-5-medium` | [opus55.blood](../web/blood/opus55.blood) |
| Gemini 4 Neon | `gemini-4-neon-medium` | [neon.blood](../web/blood/neon.blood) |
| Gemini 4 Carbon | `gemini-4-carbon-medium` | [carbon.blood](../web/blood/carbon.blood) |

Each model supplied one program. Carbon's first request timed out before
returning a program and was retried. Six submissions compiled as received.
For Luna, the sole edit to the [original](../web/blood/original/luna.blood)
was replacing `let mut score` with `let score` to compile under Blood.
The calculations were unchanged. No provider calls occur during a tournament.

### Scoring and replays

Each pairing plays the four arenas twice with the starting stations reversed.
The sum of all deliveries across a captain's 48 rounds determines its rank.
The [official schedule](../web/blood/results.json) uses moving obstacles.
The [second schedule](../web/blood/frozen.json) fixes them at their initial
positions. The captains recalculate orders against each new state. This
second set of results is kept separate from the standings.

Both official files use `version: 1` and `mode: "blood"`. Each match lists two
IDs and eight rounds, in arena order. A round's scores are in physical station
order. Match team `i` owns station `i ^ swap`. Each second contributes six
integers to `orders`, three ships per station. The low bit permits boost.
The remaining bits hold one plus the zero-based signal index, with zero for
home. [The replay code](../web/blood/event.js) reruns both official programs
and checks that the orders and scores agree with the recording. In the replay,
select a ship and step through **Fleet bids** to see the rejected alternatives.
Bid scales are specific to each captain.

The local duel command writes the portable Salvage recording format for
Race lab. Imported recordings contain orders and scores. The site runs only
the reviewed captain modules shipped with the game.

## Reproduce the Blood Cup

The fixed [challenge prompt](../web/blood/challenge.txt) targets Blood 0.0.24.
The published Blood Cup entries were compiled with Blood 0.0.28. After
building the Space Racers engine, use that compiler to verify the tournament
from the entry sources.

```sh
BLOOD_BIN=/path/to/blood-0.0.28/blood npm run blood:check
```

The check builds each entry from source into a temporary Wasm module and
compares the replays on both arena sets with the published recordings. It
also rebuilds the starter and checks the 112 challenge rounds against the
shipped competitors. `npm run season:check` replays the checked-in modules.
To deliberately replace the starter module and recording after editing the
example, run `npm run blood:challenge -- --starter` with the same compiler.
