//! Fixed-timestep team salvage simulation.

mod geometry;
mod navigation;

use std::f32::consts::{PI, TAU};

use serde::{Deserialize, Serialize};

use crate::{Input, TICK_RATE, vector::Vec2};

pub use geometry::{ArenaMap, ArenaNode, ArenaWall, ArenaWallPosition};
use navigation::{Route, guidance};

const SHIPS: usize = 6;
const SHIP_RADIUS: f32 = 28.0;
const PICKUP_RANGE: f32 = 150.0;
const BANK_RANGE: f32 = 360.0;
const RECHARGE_TICKS: u16 = 14 * TICK_RATE as u16;
const CRUISE_SPEED: f32 = 740.0;
const BOOST_SPEED: f32 = 980.0;
const DT: f32 = 1.0 / TICK_RATE as f32;

#[derive(Clone, Copy, Debug, Default)]
pub enum ArenaControl {
    #[default]
    Bot,
    Manual(Input),
    Target {
        target: i32,
        boost: bool,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ArenaShip {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub angle: f32,
    pub boosting: bool,
    pub energy: f32,
    pub cargo: u8,
    pub banked: u32,
    pub target: i32,
    route: Route,
    reset_held: bool,
}

impl ArenaShip {
    fn position(&self) -> Vec2 {
        Vec2::new(self.x, self.y)
    }

    fn velocity(&self) -> Vec2 {
        Vec2::new(self.vx, self.vy)
    }

    fn set_position(&mut self, position: Vec2) {
        [self.x, self.y] = position.into();
    }

    fn set_velocity(&mut self, velocity: Vec2) {
        [self.vx, self.vy] = velocity.into();
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ArenaState {
    pub tick: u32,
    pub scores: [u32; 2],
    pub ships: [ArenaShip; SHIPS],
    pub cooldowns: Vec<u16>,
    pub walls: Vec<ArenaWallPosition>,
}

#[derive(Clone, Debug)]
pub struct Arena {
    pub state: ArenaState,
    map: ArenaMap,
}

impl Arena {
    pub fn new(map: ArenaMap) -> Result<Self, String> {
        map.validate()?;
        let state = ArenaState {
            tick: 0,
            scores: [0; 2],
            ships: std::array::from_fn(|slot| spawn_ship(&map, slot)),
            cooldowns: vec![0; map.nodes.len()],
            walls: map.walls.iter().map(|wall| wall.at(0.0)).collect(),
        };
        Ok(Self { state, map })
    }

    pub fn finished(&self) -> bool {
        self.state.tick >= u32::from(self.map.seconds) * TICK_RATE
    }

    pub fn restore(&mut self, state: ArenaState) -> Result<(), String> {
        if state.tick > u32::from(self.map.seconds) * TICK_RATE
            || state.cooldowns.len() != self.map.nodes.len()
            || state.cooldowns.iter().any(|&ticks| ticks > RECHARGE_TICKS)
            || state.walls.len() != self.map.walls.len()
        {
            return Err("Arena snapshot does not match the map".into());
        }
        let value_per_cycle: u32 = self
            .map
            .nodes
            .iter()
            .map(|node| u32::from(node.value))
            .sum();
        let max_score = (state.tick / u32::from(RECHARGE_TICKS) + 1) * value_per_cycle;
        let mut scores = [0_u32; 2];
        for (slot, ship) in state.ships.iter().enumerate() {
            if !(0.0..=self.map.width).contains(&ship.x)
                || !(0.0..=self.map.height).contains(&ship.y)
                || !(0.0..=1250.0_f32.powi(2)).contains(&ship.velocity().length_squared())
                || !(-PI..=PI).contains(&ship.angle)
                || !(0.0..=1.0).contains(&ship.energy)
                || ship.cargo > 5
                || ship.banked > max_score
                || !(-2..self.map.nodes.len() as i32).contains(&ship.target)
                || !ship.route.valid(&self.map, state.tick)
            {
                return Err("Arena snapshot contains an invalid ship".into());
            }
            scores[slot % 2] += ship.banked;
        }
        let expected_walls = self.map.walls.iter().map(|wall| wall.at(state.tick as f32));
        if scores != state.scores
            || scores.iter().sum::<u32>() > max_score
            || !state.walls.iter().copied().eq(expected_walls)
        {
            return Err("Arena snapshot contains invalid scores or wall positions".into());
        }
        self.state = state;
        Ok(())
    }

    pub fn step(&mut self, controls: &[ArenaControl]) {
        if self.finished() {
            return;
        }
        let controls = std::array::from_fn::<_, SHIPS, _>(|slot| {
            controls.get(slot).copied().unwrap_or_default()
        });
        let targets = std::array::from_fn::<_, SHIPS, _>(|slot| match controls[slot] {
            ArenaControl::Bot => self.bot_target(slot),
            ArenaControl::Manual(_) => -2,
            ArenaControl::Target { target, .. } => {
                target.clamp(-1, self.map.nodes.len() as i32 - 1)
            }
        });
        for (slot, (ship, control)) in self.state.ships.iter_mut().zip(controls).enumerate() {
            let target = targets[slot];
            let input = match control {
                ArenaControl::Manual(input) => input.normalized(),
                ArenaControl::Bot => guidance(&self.map, ship, target, slot, self.state.tick, true),
                ArenaControl::Target { boost, .. } => {
                    guidance(&self.map, ship, target, slot, self.state.tick, boost)
                }
            };
            ship.target = target;
            if input.reset && !ship.reset_held {
                let banked = ship.banked;
                *ship = spawn_ship(&self.map, slot);
                ship.banked = banked;
                ship.energy = 0.30;
                ship.target = target;
            }
            ship.reset_held = input.reset;
            fly(ship, input);
        }

        for substep in [0.5, 1.0] {
            for ship in &mut self.state.ships {
                ship.set_position(ship.position() + ship.velocity() * (DT * 0.5));
            }
            separate_ships(&mut self.state.ships);
            let tick = self.state.tick as f32 + substep;
            for (wall, position) in self.map.walls.iter().zip(&mut self.state.walls) {
                let next = wall.at(tick);
                let motion = (Vec2::from(next.a) - Vec2::from(position.a)) * (2.0 / DT);
                for ship in &mut self.state.ships {
                    collide_wall(ship, next, wall.radius, motion);
                }
                *position = next;
            }
            for ship in &mut self.state.ships {
                contain_ship(ship, self.map.width, self.map.height);
            }
        }
        self.state.tick += 1;
        self.score();
    }

    fn bot_target(&self, slot: usize) -> i32 {
        let ship = &self.state.ships[slot];
        if ship.cargo != 0 {
            return -1;
        }

        let crew = slot % 2;
        let base = Vec2::from(self.map.bases[crew]);
        let mut best = (f32::INFINITY, -1);
        for (index, node) in self.map.nodes.iter().enumerate() {
            let distance = (node.position() - ship.position()).length();
            let home = (node.position() - base).length();
            let wait =
                (f32::from(self.state.cooldowns[index]) * DT * CRUISE_SPEED - distance).max(0.0);
            let mut cost =
                (distance + home * 0.72 + wait * 1.4) / (0.68 + f32::from(node.value) * 0.32);
            for (other_slot, other) in self.state.ships.iter().enumerate() {
                if other_slot != slot && other.target == index as i32 && other.cargo == 0 {
                    let other_distance = (node.position() - other.position()).length();
                    if other_distance < distance + 110.0 {
                        cost += if other_slot % 2 == crew {
                            1250.0
                        } else {
                            485.0
                        };
                    }
                }
            }
            // Hold a useful assignment while teammates briefly change course.
            if ship.target == index as i32 {
                cost *= 0.84;
            }
            if cost < best.0 {
                best = (cost, index as i32);
            }
        }
        best.1
    }

    fn score(&mut self) {
        for (slot, ship) in self.state.ships.iter_mut().enumerate() {
            let crew = slot % 2;
            if ship.cargo != 0
                && (ship.position() - Vec2::from(self.map.bases[crew])).length_squared()
                    <= BANK_RANGE.powi(2)
            {
                let value = u32::from(ship.cargo);
                ship.cargo = 0;
                ship.banked += value;
                self.state.scores[crew] += value;
            }
        }
        for (index, (node, cooldown)) in self
            .map
            .nodes
            .iter()
            .zip(&mut self.state.cooldowns)
            .enumerate()
        {
            *cooldown = cooldown.saturating_sub(1);
            if *cooldown > 0 {
                continue;
            }
            let mut closest = (PICKUP_RANGE.powi(2), None);
            // Rotate exact tie priority so a coincident pickup does not favor one grid slot.
            for offset in 0..SHIPS {
                let slot = (self.state.tick as usize + index + offset) % SHIPS;
                let ship = &self.state.ships[slot];
                let distance = (ship.position() - node.position()).length_squared();
                if ship.cargo == 0 && distance < closest.0 {
                    closest = (distance, Some(slot));
                }
            }
            if let Some(slot) = closest.1 {
                self.state.ships[slot].cargo = node.value;
                *cooldown = RECHARGE_TICKS;
            }
        }
    }
}

fn spawn_ship(map: &ArenaMap, slot: usize) -> ArenaShip {
    let crew = slot % 2;
    let base = Vec2::from(map.bases[crew]);
    let towards = Vec2::from(map.bases[1 - crew]) - base;
    let facing = towards * towards.length().recip();
    let position = base
        + facing * [80.0, -55.0, -55.0][slot / 2]
        + facing.right() * [0.0, -95.0, 95.0][slot / 2];
    ArenaShip {
        x: position.x,
        y: position.y,
        vx: 0.0,
        vy: 0.0,
        angle: facing.angle(),
        boosting: false,
        energy: 1.0,
        cargo: 0,
        banked: 0,
        target: -1,
        route: Route::default(),
        reset_held: false,
    }
}

fn fly(ship: &mut ArenaShip, input: Input) {
    let velocity = ship.velocity();
    let speed_ratio = (velocity.length() / CRUISE_SPEED).min(1.4);
    let turn_rate = 2.7 - 0.6 * speed_ratio;
    ship.angle = wrap(ship.angle + input.turn * turn_rate * DT);
    let nose = Vec2::from_angle(ship.angle);
    let right = nose.right();
    let old_forward = velocity.dot(nose);
    let braking = (-input.throttle).max(0.0);
    let boost = input.boost && input.throttle >= 0.0 && ship.energy >= 0.008;
    ship.boosting = boost;
    if boost {
        ship.energy = (ship.energy - 0.34 * DT).max(0.0);
    } else if !input.boost {
        ship.energy = (ship.energy + 0.17 * DT).min(1.0);
    }

    let mut forward =
        old_forward + (input.throttle.max(0.0) * 650.0 + if boost { 460.0 } else { 0.0 }) * DT;
    if braking > 0.0 {
        forward = if forward > 0.0 {
            (forward - braking * 1160.0 * DT).max(0.0)
        } else {
            forward - braking * 310.0 * DT
        };
    }
    let cap = if boost {
        BOOST_SPEED
    } else {
        CRUISE_SPEED.max(old_forward - 315.0 * DT)
    };
    let glide = if input.throttle.abs() > 0.01 || boost {
        0.41
    } else {
        0.84
    };
    forward = (forward * (1.0 - glide * DT)).clamp(-175.0, cap);
    let sideways = velocity.dot(right) * (1.0 - (4.8 + 2.5 * braking) * DT);
    ship.set_velocity(nose * forward + right * sideways);
}

fn contain_ship(ship: &mut ArenaShip, width: f32, height: f32) {
    let p = ship.position();
    let x = p.x.clamp(SHIP_RADIUS, width - SHIP_RADIUS);
    let y = p.y.clamp(SHIP_RADIUS, height - SHIP_RADIUS);
    if (x - p.x) * ship.vx < 0.0 {
        ship.vx *= -0.24;
    }
    if (y - p.y) * ship.vy < 0.0 {
        ship.vy *= -0.24;
    }
    ship.x = x;
    ship.y = y;
    let v = ship.velocity();
    if v.length_squared() > 1200.0_f32.powi(2) {
        ship.set_velocity(v * (1200.0 / v.length()));
    }
}

fn collide_wall(ship: &mut ArenaShip, wall: ArenaWallPosition, radius: f32, motion: Vec2) {
    let p = ship.position();
    let closest = geometry::closest_on_segment(p, wall.a.into(), wall.b.into());
    let offset = p - closest;
    let limit = SHIP_RADIUS + radius;
    let distance_squared = offset.length_squared();
    if distance_squared >= limit * limit {
        return;
    }
    let distance = distance_squared.sqrt();
    let normal = if distance > 0.001 {
        offset * distance.recip()
    } else {
        Vec2::from_angle(ship.angle + PI)
    };
    ship.set_position(closest + normal * limit);
    let inward = (motion - ship.velocity()).dot(normal);
    if inward > 0.0 {
        ship.set_velocity(ship.velocity() + normal * (inward * 1.25));
    }
}

fn separate_ships(ships: &mut [ArenaShip; SHIPS]) {
    let limit = SHIP_RADIUS * 2.0;
    for index in 0..SHIPS {
        let (head, tail) = ships.split_at_mut(index + 1);
        let ship = &mut head[index];
        for other in tail {
            let offset = other.position() - ship.position();
            if offset.length_squared() >= limit * limit {
                continue;
            }
            let distance = offset.length();
            let normal = if distance > 0.001 {
                offset * distance.recip()
            } else {
                Vec2::from_angle(ship.angle)
            };
            let push = normal * ((limit - distance) * 0.5);
            ship.set_position(ship.position() - push);
            other.set_position(other.position() + push);
            let closing = (ship.velocity() - other.velocity()).dot(normal);
            if closing > 0.0 {
                let impulse = normal * (closing * 0.55);
                ship.set_velocity(ship.velocity() - impulse);
                other.set_velocity(other.velocity() + impulse);
            }
        }
    }
}

fn wrap(angle: f32) -> f32 {
    (angle + PI).rem_euclid(TAU) - PI
}
