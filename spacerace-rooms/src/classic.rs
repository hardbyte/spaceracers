use spacerace_core::{ClassicRace, Input};

use crate::protocol::ClassicShipView;

/// Each pilot starts at the same position and races against the course geometry.
pub(crate) struct ClassicGame {
    pub tick: u32,
    ships: Vec<ClassicShip>,
}

#[derive(Clone)]
struct ClassicShip {
    race: ClassicRace,
    reset_held: bool,
    retired: bool,
}

impl ClassicGame {
    pub fn new(race: ClassicRace, pilots: usize) -> Self {
        Self {
            tick: 0,
            ships: vec![
                ClassicShip {
                    race,
                    reset_held: false,
                    retired: false,
                };
                pilots
            ],
        }
    }

    pub fn ships(&self) -> Vec<ClassicShipView<'_>> {
        self.ships
            .iter()
            .map(|ship| ClassicShipView {
                state: &ship.race.state,
                retired: ship.retired,
            })
            .collect()
    }

    pub fn retire(&mut self, slot: usize) {
        if let Some(ship) = self.ships.get_mut(slot) {
            ship.retired = true;
            ship.race.state.vx = 0.0;
            ship.race.state.vy = 0.0;
            ship.race.state.boosting = false;
            ship.race.state.collision = false;
        }
    }

    pub fn has_finisher(&self) -> bool {
        self.ships.iter().any(|ship| ship.race.state.finished)
    }

    pub fn finished(&self) -> bool {
        self.ships.iter().all(ClassicShip::done)
    }

    pub fn step(&mut self, inputs: &[Input]) {
        self.tick = self.tick.saturating_add(1);
        for (ship, &input) in self.ships.iter_mut().zip(inputs) {
            ship.step(input, self.tick);
        }
    }
}

impl ClassicShip {
    fn done(&self) -> bool {
        self.retired || self.race.state.finished
    }

    fn step(&mut self, input: Input, tick: u32) {
        if self.done() {
            return;
        }
        let was_reset_held = std::mem::replace(&mut self.reset_held, input.reset);
        if input.reset && !was_reset_held {
            self.race.reset();
        } else {
            self.race.step(Input {
                reset: false,
                ..input
            });
        }
        self.race.state.tick = tick;
    }
}
