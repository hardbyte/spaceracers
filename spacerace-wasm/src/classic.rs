use spacerace_core::{ClassicMap, ClassicRace, Input};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct ClassicSimulation {
    race: ClassicRace,
}

#[wasm_bindgen]
impl ClassicSimulation {
    #[wasm_bindgen(constructor)]
    pub fn new(json: &str) -> Result<Self, JsError> {
        if json.len() > 256 * 1024 {
            return Err(JsError::new("Classic map exceeds the size limit"));
        }
        let map: ClassicMap = serde_json::from_str(json)?;
        let race = ClassicRace::new(map).map_err(|error| JsError::new(&error))?;
        Ok(Self { race })
    }

    pub fn step(&mut self, turn: f32, throttle: f32, boost: bool) {
        self.race.step(Input {
            turn,
            throttle,
            boost,
            reset: false,
        });
    }

    pub fn reset(&mut self) {
        self.race.reset();
    }

    pub fn state(&self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&self.race.state)?)
    }
}
