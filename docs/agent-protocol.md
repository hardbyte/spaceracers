# Local team duels

For Season 02, [write a Blood captain](blood.md) and compile it to WebAssembly.
Run `npm run blood:duel -- my-captain.wasm carbon --map 1 --output duel.json`
to play both stations against Gemini 4 Carbon. Load the result in
[Race lab](https://hardbyte.github.io/spaceracers/league/#arena-lab).
For all seven opponents on all four arenas, use the
[challenge runner](blood.md#challenge-every-captain). Import its recording
on the [Starter challenge page](https://hardbyte.github.io/spaceracers/league/#starter).
The executable interfaces below also support programs written in other languages.

## Circuit duels

A duel runs two three-ship teams through a one-lap circuit twice. The teams alternate grid slots and swap sides for the second heat. The runner sums the points from both heats. Finishers earn 10, 6, 4, 3, 2, or 1 points by place. Ships still racing at 180 simulated seconds earn zero.

Build the WebAssembly engine, then run the duel with Node.js 24 or newer.

```sh
npm run build
node scripts/duel.mjs --track 1 examples/coach.mjs web/league/teams/sol.json
node scripts/duel.mjs --track 3 --gates --output duel.json \
  '["./examples/coach.mjs"]' ./examples/coach.mjs
node scripts/duel.mjs --track-file my-circuit.json --output custom-duel.json \
  ./examples/coach.mjs web/league/teams/sol.json
```

Each team argument is a local executable path, a JavaScript `.mjs` path, a JSON array containing a local executable path and its arguments, or a static `.json` policy. `.mjs` runs with the same Node.js binary as the duel runner. Policies use the same format as league entrants. [Static policy specification](../web/league/challenge.txt)

`--track` selects a circuit by number from 1 to 6, with track 1 as the default. To use a circuit you built in game, choose **Export JSON** in the editor and pass the file with `--track-file` instead of `--track`. Duels use one lap per heat and preserve the circuit's authored gates. The file must be valid circuit JSON and fit within 100 KB.

`--timeout` sets the shared per-decision deadline for executable pilots in milliseconds, with 250 ms as the default. `--output` writes the track definition, each heat's grid swap, the accepted orders at every decision tick, and results. The orders can be replayed through the same engine to reproduce the match. The result printed to stdout includes the points for each team in argument order and the winning team index, or `null` for a tie.

Executable pilots start once per duel. The runner launches each executable directly and passes platform, temporary-directory, locale, and path environment variables. Pilots run with the invoking user's local permissions. Choose executables you trust.

The optional `--gates` flag adds sliding barriers when the chosen circuit has no authored gates. Both heats begin at the same phase. Open a saved recording in the Circuits tab of the Race lab to see each ship's path. The published Circuit Series used the original layouts with gates disabled.

### Executable circuit pilot I/O

Every 15 ticks of the 60 Hz simulation, the runner writes one UTF-8 JSON observation and a newline to each pilot's stdin. Both pilots receive the same ships and tick from before either team's orders are applied. `team` identifies the receiving pilot, and `heat` is 1 or 2. Within each team, `index` identifies each ship in front-to-back grid order.

The observation contains `tick`, `team`, `heat`, and `ships`. Each of the six ships includes these fields.

| Fields                                   | Meaning                                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `team`, `index`, `slot`                  | Team, index within team, and overall grid slot. All are zero-based.                                                         |
| `x`, `y`, `vx`, `vy`, `angle`            | Current position, velocity, and clockwise heading in radians.                                                               |
| `speed`, `energy`, `boosting`            | Speed in world units per second, battery charge from 0 to 1, and whether boost is active.                                   |
| `place`, `lap`, `progress`, `finished`   | Current one-based position and lap, progress from 0 to 1, and the finish tick or `null`.                                    |
| `offset`, `heading`                      | Signed displacement as a fraction of road half-width and heading relative to the road in radians. Positive is right.        |
| `bend100`, `bend250`, `bend500`, `curve` | Signed track bearing change at those lookahead distances and the largest absolute bend.                                     |
| `pad`, `gap`, `side`                     | Distance to the next boost pad, gap to the nearest opponent ahead, and that opponent's offset. Missing distances are 99999. |

Write exactly one JSON array and a newline to stdout for each observation. Give one order for each of your ships in `index` order, including ships that have already finished. `pace` ranges from 0 to 1 for up to full cruise speed, `lane` ranges from -1 to 1 with positive values to the right, and `boost` allows extra thrust when conditions permit. Use `reset: false`.

```json
[
  { "pace": 0.94, "lane": -0.2, "boost": true, "reset": false },
  { "pace": 0.95, "lane": 0, "boost": true, "reset": false },
  { "pace": 0.86, "lane": 0.3, "boost": false, "reset": false }
]
```

The runner applies both teams' orders together for the next 15 ticks. It ends the duel and stops its child processes if a pilot misses the deadline, exits prematurely, or submits an invalid order. Each response line can contain up to 4096 bytes. Reserve stdout for orders. [Example pilot](../examples/coach.mjs)

## Salvage duels

Salvage pits two three-ship crews against each other for two rounds on one arena. The crews swap stations in round two. The runner adds the value each crew banks across both rounds.

```sh
node scripts/salvage.mjs --map 1 astra sol
node scripts/salvage.mjs --map 4 --output salvage.json \
  '["./examples/salvage-coach.mjs"]' terra
node scripts/salvage.mjs --map-file my-arena.json --output custom-salvage.json \
  ./examples/salvage-coach.mjs terra
```

Select an arena with `--map 1` through `--map 4` or use `--map-file` with an arena exported from the in-game editor. The WASM engine validates arena files up to 100 KB before pilots start. Moving walls, stations, signals, dimensions and duration come from the chosen arena.

Each side can be a local executable path, an `.mjs` path, a JSON array with a local executable path and its arguments, or one of the in-tree captains `astra`, `sol`, or `terra`. `--timeout` sets the shared time budget for executable pilots each simulated second. The default is 250 ms. Executable pilots use the same process and environment rules as circuit pilots.

### Executable Salvage pilot I/O

At tick 0 and every 60 ticks until the round ends, the runner sends a JSON line `{team,map,state}` to stdin. Both sides see the same map and public state. `team` identifies their station for the current round. A crew's ship slots are `team`, `team + 2`, and `team + 4`.

Write one JSON line to stdout with exactly three orders in that ship order. `target` is `-1` to dock at your own station or the zero-based index of a salvage signal. `boost` lets the onboard navigator use extra thrust. The simulation handles steering, braking and obstacles, including moving walls. [Salvage challenge and state fields](../web/arena/challenge.txt)

```json
[
  { "target": 2, "boost": true },
  { "target": -1, "boost": false },
  { "target": 0, "boost": true }
]
```

The runner applies both sets of orders together for a simulated second. It stops the duel and its child processes if an executable exits early, misses the deadline, or returns invalid orders. Response lines are limited to 4096 bytes. [Example Salvage pilot](../examples/salvage-coach.mjs)

Use `--output` to save an importable replay containing the full map, both station assignments, all accepted orders and the final scores. The recorded `scores` and paired `decisions` use station order. In each round, `(team + swap) % 2` identifies the corresponding entrant in argument order. The summary printed to stdout reports combined scores in argument order.

## Command matches

In a command match the language models receive the current game state during play. Each reply gives a three-stop route per ship, a boost permission for each route, and a short public radio call. The [briefing](../web/arena/briefing.txt) specifies flight rules, units and sensor rows. Use either `--map` for a stock arena or `--map-file` for an editor export up to 100 KB. The briefing includes the selected arena's name and geometry as part of the public game state.

Run a preview with no model calls.

```sh
node scripts/command.mjs --map 1 codex:gpt-6.3-astra claude:opus
node scripts/command.mjs --map-file my-arena.json --interval 30 codex:gpt-6.3-astra claude:opus
```

To play, install and sign in to the corresponding Codex or Claude Code CLI. Models and aliases must be available on that account. The runner invokes the local CLI in a fresh temporary working directory per decision. Both sides use low effort. Codex uses read-only sandboxing with web search and memory disabled. Claude runs with tools disabled. The child environment omits API key variables. The operator is responsible for the CLIs' active billing settings.

**The following command uses subscription capacity or credits.** Set both an output path and a limit on CLI invocations. A call budget is not a dollar limit. Start with an unused recording filename.

```sh
node scripts/command.mjs --map 1 --interval 30 --max-calls 12 \
  --output output/match.json codex:gpt-6.2-sol codex:gpt-6.1-terra
```

The required call count is four times the number of planning windows per round. On Drift Harbour, two models play two rounds with three windows each. The simulation waits for both plans at the same tick and uses a fresh context for each model. Each captain sees the same public field from its own side. Signals in model responses start at **1** to match the spectator chart. The simulator converts routes to zero-based targets once per second. Ships return home automatically when loaded. A pickup advances that ship's queue. The queue wraps until a new briefing replaces it. Starting the window with cargo does not consume the first new route entry.

The runner stops on invalid output or a timeout without retrying model calls. Validated replies are saved in a sibling directory ending in `.turns`. Add `--resume` to the same invocation with a fresh explicit call budget to reuse valid replies. It verifies the map, participants, prompt and individual observations before reuse. Existing completed recordings are never overwritten.

Open the JSON file in the [Salvage lab](https://hardbyte.github.io/spaceracers/league/#arena-lab). The viewer verifies every target and boost choice against the recorded route queues, replays every delivery and checks final scores. Radio calls are displayed as text. A local recording does not establish the identity of its authors. The checked-in [Sol vs Terra match](../web/arena/command.json) was run separately from the Cup and has no effect on it. Tests replay the twelve stored responses without CLI logins.

## Decisions API

The [Fleet choices demo](https://hardbyte.github.io/spaceracers/league/#choices) runs entirely on your device after the assets have loaded. Select a Cup opponent and a stock or saved arena. The reference pilot always picks the nearby plan. Use **Fleet choices** below the replay to compare all three ships’ orders, step between decisions and expand the alternatives.

For a local experiment, use Node 24 or newer and build the Wasm engine first. Preview the maximum request count or create the same reference recording without a provider account.

```sh
npm run decisions -- --opponent blood/carbon --map 1
npm run decisions -- --opponent astra --map 1 --offline --output output/nearby.json
```

### Live selection

The local runner supports [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions) with `gpt-6-luna`. Set `OPENAI_API_KEY` in the runner’s environment using your own API project. Keep the key out of recordings, browser code and version control. [API billing is separate from ChatGPT subscriptions.](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)

**The next command can spend API credits.** Specify a new recording filename and a cap on requests. This cap applies to one invocation. The API charges for tokens, so the request cap does not set a dollar limit.

```sh
npm run decisions -- --opponent astra --map 1 --max-calls 180 --output output/luna.json
```

- Use `blood/` followed by a [captain ID](../web/blood/entries.js) for a Blood Cup opponent, such as `blood/opus55` or `blood/neon`. The bare names `astra`, `sol` and `terra` select the Season 01 entries. Substitute `--map-file arena.json` for a numbered arena to play an editor export. The rival uses its checked-in controller. Only one side calls the API.
- Both fleets observe the same pre-move state. Each second the [navigator](../web/arena/choices.js) proposes up to four complete plans. It favours nearby, valuable or contested signals, or continuing an existing approach. Loaded ships go home. The navigator removes duplicate sets of orders.
- A single remaining plan runs automatically. Otherwise the [runner](../scripts/decisions-api.mjs) sends one `choice` question containing all remaining plans to `POST /v1/decisions`. The input contains public numeric arena geometry, obstacle motion, the clock, both fleets and scores. The map title stays in your recording, outside the API request. The simulation pauses during each request and swaps starting stations for round two.
- Two 90-second rounds have 180 opportunities to call the API. A 60-second custom map has 120. The actual request count depends on the orders and encounters. The runner stops at the specified budget, on an invalid answer, on a refusal, on an HTTP error or after a 30-second request timeout. It has no automatic retries.
- Saved, validated responses live beside the output in `.turns/`. To continue, repeat the command with `--resume` and a new `--max-calls` allowance. The runner checks the match configuration and the exact input and options for each saved turn. A call interrupted before its response was saved may still have incurred a charge. Use one runner for a given output path.

### Inspect a recording

Import the file in [Race lab](https://hardbyte.github.io/spaceracers/league/#arena-lab). The Decisions runner extends each round of the version 1 Salvage recording with a `selector` field. It identifies the model or offline pilot and records the selected plan once per second for the first team. The viewer derives all candidate plans from the replayed state and checks that the recorded choice matches the three orders. Model calls include option probabilities, choice confidence, elapsed request time and input token usage. Single-plan turns and offline pilots have no inferred probabilities. These probabilities describe the model’s preference among plans. They do not estimate who will win.

Evaluate this as a choice among proposals. A poor proposal set can constrain even a strong selector. Start with the offline reference against the same captain on both stations, then compare total banked points, usage and latency. Imported records are local data and cannot prove which service produced them. The public Cup standings exclude these trials.

## Circuit season recording

The version 2 [season file](../web/league/results.json) stores the policies, original circuits and paired heats. Each heat sets the lap count to one. Each decision contains six `[pace, lane, boost]` tuples in team order, then ship index order. The boost flag is 0 or 1. The first decision applies at tick 0, subsequent decisions at 15-tick intervals. There is no new order after the final tick. Run `npm run season:check` to compare every order and finish against a new simulation.
