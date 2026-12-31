//! Browser boundary. The client and server use the same integrator, track
//! validation and progress rules. Only draw calls and I/O belong in JS.
mod arena;
mod classic;
mod relay;

pub use relay::Relay;

use spacerace_core::{Input, Order, Race, Track};
use wasm_bindgen::prelude::*;

fn parse_track(json: &str) -> Result<Track, JsError> {
    let track: Track = serde_json::from_str(json)?;
    track.validate().map_err(|msg| JsError::new(&msg))?;
    Ok(track)
}

#[wasm_bindgen]
pub fn validate(json: &str) -> Result<String, JsError> {
    // Return only the canonical representation, discarding extra fields on import.
    Ok(serde_json::to_string(&parse_track(json)?)?)
}

#[wasm_bindgen]
pub fn sample(json: &str) -> Result<String, JsError> {
    Ok(serde_json::to_string(&parse_track(json)?.sample())?)
}

#[wasm_bindgen(js_name = sampleGates)]
pub fn sample_gates(json: &str, tick: u32) -> Result<String, JsError> {
    let track: Track = serde_json::from_str(json)?;
    let gates = track
        .sample_gates(tick)
        .map_err(|error| JsError::new(&error))?;
    Ok(serde_json::to_string(&gates)?)
}

#[wasm_bindgen]
pub struct Simulation {
    race: Race,
    inputs: Vec<Input>,
}

#[wasm_bindgen]
impl Simulation {
    #[wasm_bindgen(constructor)]
    pub fn new(json: &str, humans: usize, bots: usize) -> Result<Simulation, JsError> {
        let race = Race::new(parse_track(json)?, humans, bots).map_err(|msg| JsError::new(&msg))?;
        Ok(Self {
            race,
            inputs: vec![Input::default(); humans],
        })
    }

    pub fn step(&mut self, player: usize, turn: f32, throttle: f32, boost: bool, reset: bool) {
        if let Some(input) = self.inputs.get_mut(player) {
            *input = Input {
                turn,
                throttle,
                boost,
                reset,
            };
        }
        self.race.step(&self.inputs);
    }

    #[wasm_bindgen(getter)]
    pub fn tick(&self) -> u32 {
        self.race.tick
    }

    pub fn ships(&self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&self.race.ships)?)
    }

    pub fn gates(&self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&self.race.gates())?)
    }

    #[wasm_bindgen(js_name = laneInput)]
    pub fn lane_input(&self, player: usize, lane: f32) -> Box<[f32]> {
        let input = self.race.lane_input(player, lane);
        Box::new([input.turn, input.throttle])
    }

    pub fn sensors(&self) -> Result<String, JsError> {
        Ok(serde_json::to_string(&self.race.sensors())?)
    }

    /// Apply a simultaneous set of tactical orders for a bounded interval.
    pub fn advance(&mut self, json: &str, ticks: u32) -> Result<(), JsError> {
        let orders: Vec<Order> = serde_json::from_str(json)?;
        if orders.len() != self.inputs.len() || !(1..=30).contains(&ticks) {
            return Err(JsError::new("Supply one order per pilot and 1 to 30 ticks"));
        }
        if orders
            .iter()
            .any(|o| !(0.0..=1.0).contains(&o.pace) || !(-1.0..=1.0).contains(&o.lane))
        {
            return Err(JsError::new("Pace or lane out of range"));
        }
        for _ in 0..ticks {
            self.race.step_orders(&orders);
        }
        Ok(())
    }

    pub fn restore(&mut self, tick: u32, json: &str) -> Result<(), JsError> {
        self.race
            .restore(tick, serde_json::from_str(json)?)
            .map_err(|msg| JsError::new(&msg))
    }
}
