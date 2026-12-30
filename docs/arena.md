# Salvage arenas

Two squads of three ships have the same clock and the same view of the field. Visit a signal within 150 m to pick up its core. Bring the core within 360 m of your own station to bank its value. Ships hold one core. A signal recharges 14 seconds after pickup. A reset returns a ship to its station and forfeits any unbanked cargo. The highest banked score at the end of the round wins. Equal scores are a draw.

## Map JSON

```json
{
  "name":"Drift", "theme":0, "width":10000, "height":6000, "seconds":120,
  "bases":[[800,3000],[9200,3000]],
  "nodes":[{"x":3500,"y":1800,"value":2},{"x":6500,"y":4200,"value":2},{"x":5000,"y":3000,"value":5}],
  "walls":[
    {"a":[2400,1800],"b":[2400,3200],"radius":100,"travel":[0,1000],"period":12,"phase":0},
    {"a":[7600,2600],"b":[7600,2600],"radius":230,"travel":[0,0],"period":12,"phase":0}
  ]
}
```

Coordinates are metres from the top left, positive y down. A wall is a capsule between endpoints `a` and `b`. Coincident ends form a round asteroid. Each endpoint translates by `travel * sin(2π * (tick / 60 / period + phase))`. Phase is expressed in cycles, period in seconds. Zero travel gives a static wall. Motion starts on the first game tick, after the countdown.

| Property | Limits |
| --- | --- |
| Name, theme | 1–28 characters, theme 0–3 |
| Width, height | 6000–18000 m, 4000–12000 m |
| Round duration | 60–180 whole seconds |
| Bases | Two, at least 500 m from the edge and 2500 m apart |
| Signals | 3–30, value 1–5, at least 200 m from the edge, 400 m apart and 700 m from a station |
| Walls | 0–36, radius 50–450, period 4–60, phase 0–1 |
| Motion | The whole wall must stay in bounds, with peak speed up to 600 m/s. Leave 500 m clear to stations and 180 m to signals throughout the sweep. |

## Simulation boundary

The core crate exports `ArenaMap` (public fields, Serialize, Deserialize, Clone, Debug, `validate(&self) -> Result<(), String>`), `Arena` (`new(map: ArenaMap) -> Result<Self,String>`, `pub state: ArenaState`, `step(&mut self, controls: &[ArenaControl])`, `finished(&self) -> bool`), `ArenaControl` (`Bot`, `Manual(Input)`, `Target { target: i32, boost: bool }`) and `ArenaState`. Missing controls default to Bot. All controls apply simultaneously for one 60 Hz tick. Ship order is stable. Slot modulo 2 is the home base, floor(slot/2) is the ship index in its team.

The browser imports these functions from `web/pkg/engine.js`.

- `validateArena(mapJson)` returns canonical map JSON or throws.
- `new ArenaSimulation(mapJson)` starts a round. `.tick` is its current tick.
- `.state()` returns JSON. `.restore(stateJson)` replaces the state for prediction.
- `.advance(controlsJson, ticks)` runs 1–60 ticks, stopping at the round limit. Controls are a JSON array in slot order. Each entry is `null` for the built-in pilot, `{"turn":0,"throttle":1,"boost":false,"reset":false}` for manual controls, or `{"target":2,"boost":true}` to fly to a zero-based signal index. Target -1 returns to base. The navigator handles steering, braking and avoiding obstacles. The caller chooses when to return home while carrying cargo.
- Call `.free()` on disposal.

The state object has `tick`, `scores` (two integers), `ships` (six objects), `cooldowns` (remaining ticks for each node, zero when live), and `walls` (current translated endpoints `{a:[x,y],b:[x,y]}` in map order). A ship exposes `x,y,vx,vy,angle,boosting,energy,cargo,banked,target`. Energy ranges from 0 to 1, cargo is zero when empty and otherwise the carried value, banked is the ship's total contribution, and target is the node index, -1 for home or -2 for manual control. A state may contain additional fields needed to resume the simulation. Time expires at `tick === map.seconds * 60`.

## Editing

The game mounts `openArenaEditor({root, maps, presets, save, test, exit})` from `web/arena/editor.js`. The editor receives an array of saved maps and an array of presets. It returns a disposal function. The synchronous `save(maps)` callback persists the entire updated collection and returns a boolean. Call `test(map, resume)` to play a draft and resume editing when the game exits. Use `exit()` to return to the arena picker. CSS is loaded by the main page. Editor previews use the same tick convention as the simulation.
