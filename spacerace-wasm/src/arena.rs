use serde::Deserialize;
use spacerace_core::{Arena, ArenaControl, ArenaMap, Input};
use wasm_bindgen::prelude::*;

fn parse_arena(json: &str) -> Result<ArenaMap, JsError> {
    if json.len() > 32 * 1024 {
        return Err(JsError::new("Arena map exceeds the size limit"));
    }
    let map: ArenaMap = serde_json::from_str(json)?;
    map.validate().map_err(|error| JsError::new(&error))?;
    Ok(map)
}

#[wasm_bindgen(js_name = validateArena)]
pub fn validate_arena(json: &str) -> Result<String, JsError> {
    Ok(serde_json::to_string(&parse_arena(json)?)?)
}

#[wasm_bindgen]
pub struct ArenaSimulation {
    arena: Arena,
    nodes: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    target: i32,
    boost: bool,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ArenaInput {
    Target(Target),
    Manual(Input),
}

#[wasm_bindgen]
impl ArenaSimulation {
    #[wasm_bindgen(constructor)]
    pub fn new(json: &str) -> Result<Self, JsError> {
        let map = parse_arena(json)?;
        let nodes = map.nodes.len();
        let arena = Arena::new(map).map_err(|error| JsError::new(&error))?;
        Ok(Self { arena, nodes })
    }

    #[wasm_bindgen(getter)]
    pub fn tick(&self) -> u32 {
        self.arena.state.tick
    }

    pub fn state(&self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&self.arena.state)?)
    }

    pub fn restore(&mut self, json: &str) -> Result<(), JsError> {
        if json.len() > 32 * 1024 {
            return Err(JsError::new("Arena snapshot exceeds the size limit"));
        }
        self.arena
            .restore(serde_json::from_str(json)?)
            .map_err(|error| JsError::new(&error))
    }

    pub fn advance(&mut self, json: &str, ticks: u32) -> Result<(), JsError> {
        if !(1..=60).contains(&ticks) || json.len() > 1024 {
            return Err(JsError::new("Supply up to six controls and 1 to 60 ticks"));
        }
        let inputs: Vec<Option<ArenaInput>> = serde_json::from_str(json)?;
        if inputs.len() > 6 {
            return Err(JsError::new("Arena accepts up to six controls"));
        }
        let mut controls = [ArenaControl::Bot; 6];
        for (slot, input) in controls.iter_mut().zip(inputs) {
            *slot = match input {
                Some(ArenaInput::Target(Target { target, boost })) => {
                    if !(-1..self.nodes as i32).contains(&target) {
                        return Err(JsError::new("Target must be home (-1) or a signal index"));
                    }
                    ArenaControl::Target { target, boost }
                }
                Some(ArenaInput::Manual(input)) => {
                    if !(-1.0..=1.0).contains(&input.turn)
                        || !(-1.0..=1.0).contains(&input.throttle)
                    {
                        return Err(JsError::new(
                            "Manual turn and throttle must be between -1 and 1",
                        ));
                    }
                    ArenaControl::Manual(input)
                }
                None => ArenaControl::Bot,
            };
        }
        for _ in 0..ticks {
            self.arena.step(&controls);
        }
        Ok(())
    }
}
