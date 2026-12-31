use std::{
    cmp::Ordering,
    f32::consts::{PI, TAU},
};

use serde::{Deserialize, Serialize};

use crate::{
    GatePose, Track,
    track::{Circuit, Projection},
    vector::Vec2,
};

pub const TICK_RATE: u32 = 60;
const STEP_SECONDS: f32 = 1.0 / TICK_RATE as f32;
const MAX_SHIPS: usize = 8;
const CHECKPOINTS_PER_LAP: u16 = 12;
pub(crate) const SHIP_RADIUS: f32 = 21.0;
const CRUISE_SPEED: f32 = 442.0;
const BOOST_SPEED: f32 = 615.0;
const REVERSE_SPEED: f32 = 121.0;
const BRAKE_ACCELERATION: f32 = 685.0;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
pub struct Input {
    /// Negative turns left, positive turns right.
    pub turn: f32,
    /// Negative brakes or reverses, positive accelerates.
    pub throttle: f32,
    pub boost: bool,
    pub reset: bool,
}

/// Tactical driving order translated into steering and throttle by the simulation.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
pub struct Order {
    /// Desired cruise speed as a fraction of maximum, or zero to stop.
    pub pace: f32,
    /// Desired lateral position from the left lane (-1) to the right lane (+1).
    pub lane: f32,
    /// Allow a boost when the ship is aligned with a straight section.
    pub boost: bool,
    #[serde(default)]
    pub reset: bool,
}

/// Course geometry near a ship, in the same order as the ship grid.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sensors {
    /// Signed lateral offset as a fraction of the track's half-width.
    pub offset: f32,
    /// Clockwise angle from the forward tangent to the ship's nose, in radians.
    pub heading: f32,
    /// Signed change in course bearing 100, 250 and 500 units ahead, in radians.
    pub bends: [f32; 3],
    /// Distance along the course to the nearest boost pad ahead.
    pub next_pad: Option<f32>,
}

impl Input {
    pub(crate) fn normalized(self) -> Self {
        Self {
            turn: normalized_axis(self.turn),
            throttle: normalized_axis(self.throttle),
            ..self
        }
    }
}

fn normalized_axis(value: f32) -> f32 {
    if value.is_finite() {
        value.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Complete ship state. The serialized form also carries the state used for prediction.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ship {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    /// Clockwise radians from the positive X axis.
    pub angle: f32,
    /// Current 1-based lap.
    pub lap: u8,
    /// Progress through the current lap, between 0 and 1.
    pub progress: f32,
    pub place: u8,
    pub energy: f32,
    pub boosting: bool,
    pub finished: Option<u32>,
    /// A disconnected ship keeps its grid slot but no longer affects other racers.
    #[serde(default)]
    pub retired: bool,
    course_distance: f32,
    next_checkpoint: u16,
    angular_velocity: f32,
    reset_held: bool,
}

impl Ship {
    fn at(position: Vec2, direction: Vec2, course_distance: f32, place: u8) -> Self {
        Self {
            x: position.x,
            y: position.y,
            vx: 0.0,
            vy: 0.0,
            angle: direction.angle(),
            lap: 1,
            progress: 0.0,
            place,
            energy: 1.0,
            boosting: false,
            finished: None,
            retired: false,
            course_distance,
            next_checkpoint: 1,
            angular_velocity: 0.0,
            reset_held: false,
        }
    }

    fn position(&self) -> Vec2 {
        Vec2::new(self.x, self.y)
    }

    fn velocity(&self) -> Vec2 {
        Vec2::new(self.vx, self.vy)
    }

    fn set_position(&mut self, position: Vec2) {
        self.x = position.x;
        self.y = position.y;
    }

    fn set_velocity(&mut self, velocity: Vec2) {
        self.vx = velocity.x;
        self.vy = velocity.y;
    }

    fn reset(&mut self, track: &Circuit) {
        let last_checkpoint = self.next_checkpoint - 1;
        let checkpoint = checkpoint_distance(track, last_checkpoint) - 26.0;
        self.course_distance = self.course_distance.min(checkpoint);
        let (position, direction) = track.at(self.course_distance);
        self.set_position(position);
        self.set_velocity(Vec2::ZERO);
        self.angle = direction.angle();
        self.angular_velocity = 0.0;
        self.energy *= 0.75;
        self.boosting = false;
    }
}

#[derive(Clone, Debug)]
pub struct Race {
    pub tick: u32,
    /// In grid order, with human-controlled ships before bots.
    pub ships: Vec<Ship>,
    track: Circuit,
    humans: usize,
}

impl Race {
    pub fn new(track: Track, humans: usize, bots: usize) -> Result<Self, String> {
        let count = humans.saturating_add(bots);
        if !(1..=MAX_SHIPS).contains(&count) {
            return Err("A race needs 1 to 8 ships".into());
        }
        let track = track.bake()?;
        let ships = (0..count)
            .map(|index| {
                let (position, direction, distance) = track.grid_slot(index, count);
                Ship::at(position, direction, distance, index as u8 + 1)
            })
            .collect();
        Ok(Self {
            tick: 0,
            ships,
            track,
            humans,
        })
    }

    /// Run one tick. Input slots correspond to human ships in grid order.
    pub fn step(&mut self, inputs: &[Input]) {
        self.tick = self.tick.saturating_add(1);
        let mut previous_positions = [Vec2::ZERO; MAX_SHIPS];
        for (index, ship) in self.ships.iter_mut().enumerate() {
            if ship.finished.is_some() || ship.retired {
                continue;
            }
            let input = if index < self.humans {
                inputs.get(index).copied().unwrap_or_default().normalized()
            } else {
                bot_input(&self.track, ship, index - self.humans)
            };
            if input.reset && !ship.reset_held {
                ship.reset(&self.track);
            }
            ship.reset_held = input.reset;
            previous_positions[index] = ship.position();
            fly(&self.track, ship, input);
        }

        resolve_collisions(&mut self.ships);
        resolve_gate_collisions(&self.track, &mut self.ships, &previous_positions, self.tick);
        for (ship, previous_position) in self.ships.iter_mut().zip(previous_positions) {
            if ship.finished.is_some() || ship.retired {
                continue;
            }
            let projection = self.track.project(ship.position());
            let traveled = (ship.position() - previous_position).length();
            contain_ship(&self.track, ship, &projection);
            update_progress(&self.track, ship, projection.distance, traveled, self.tick);
        }
        self.update_places();
    }

    /// Active gate capsules on the current simulation tick.
    pub fn gates(&self) -> Vec<GatePose> {
        self.track
            .gates
            .iter()
            .map(|gate| gate.at(self.tick))
            .collect()
    }

    /// Translate tactical orders for human grid slots and advance the race one tick.
    pub fn step_orders(&mut self, orders: &[Order]) {
        let mut inputs = [Input::default(); MAX_SHIPS];
        for ((slot, ship), order) in inputs
            .iter_mut()
            .zip(&self.ships)
            .take(self.humans)
            .zip(orders)
        {
            *slot = order_input(&self.track, ship, *order);
        }
        self.step(&inputs[..self.humans]);
    }

    /// Translate the driver's chosen lane into ordinary steering and thrust.
    /// The driver still decides when to launch, release, brake or boost. This
    /// works on the predicted client state without advancing the simulation.
    pub fn lane_input(&self, player: usize, lane: f32) -> Input {
        if player >= self.humans {
            return Input::default();
        }
        let ship = &self.ships[player];
        if ship.finished.is_some() || ship.retired {
            return Input::default();
        }
        order_input(
            &self.track,
            ship,
            Order {
                pace: 0.92,
                lane: normalized_axis(lane) * 0.85,
                ..Order::default()
            },
        )
    }

    pub fn sensors(&self) -> Vec<Sensors> {
        self.ships
            .iter()
            .map(|ship| {
                let distance = ship.course_distance;
                let (center, tangent) = self.track.at(distance);
                let bearing = tangent.angle();
                let offset =
                    (ship.position() - center).dot(tangent.right()) / (self.track.width * 0.5);
                Sensors {
                    offset: offset.clamp(-1.0, 1.0),
                    heading: wrap_angle(ship.angle - bearing),
                    bends: [100.0, 250.0, 500.0].map(|lookahead| {
                        wrap_angle(self.track.at(distance + lookahead).1.angle() - bearing)
                    }),
                    next_pad: self.track.next_pad(distance),
                }
            })
            .collect()
    }

    pub fn retire(&mut self, slot: usize) {
        if let Some(ship) = self.ships.get_mut(slot)
            && ship.finished.is_none()
        {
            ship.retired = true;
            ship.set_velocity(Vec2::ZERO);
            ship.boosting = false;
            self.update_places();
        }
    }

    pub fn finished(&self) -> bool {
        self.ships
            .iter()
            .all(|ship| ship.finished.is_some() || ship.retired)
    }

    /// Restore a complete snapshot without changing the circuit or grid setup.
    pub fn restore(&mut self, tick: u32, ships: Vec<Ship>) -> Result<(), String> {
        if ships.len() != self.ships.len() {
            return Err("Snapshot ship count must match the grid".into());
        }
        let mut places = [false; MAX_SHIPS];
        for ship in &ships {
            if !self.valid_snapshot_ship(ship, tick) {
                return Err("Snapshot contains an invalid ship state".into());
            }
            if ship.place == 0 || usize::from(ship.place) > ships.len() {
                return Err("Snapshot places must match the grid".into());
            }
            let place = &mut places[usize::from(ship.place - 1)];
            if *place {
                return Err("Snapshot places must be unique".into());
            }
            *place = true;
        }
        self.tick = tick;
        self.ships = ships;
        Ok(())
    }

    fn valid_snapshot_ship(&self, ship: &Ship, tick: u32) -> bool {
        let final_checkpoint = CHECKPOINTS_PER_LAP * u16::from(self.track.laps);
        (-1000.0..=7000.0).contains(&ship.x)
            && (-1000.0..=7000.0).contains(&ship.y)
            && ship.velocity().length_squared() <= 900.0_f32.powi(2)
            && (-PI..=PI).contains(&ship.angle)
            && ship.angular_velocity.abs() <= 3.0
            && (1..=self.track.laps).contains(&ship.lap)
            && (0.0..=1.0).contains(&ship.progress)
            && (0.0..=1.0).contains(&ship.energy)
            && ship.course_distance.is_finite()
            && (1..=final_checkpoint + 1).contains(&ship.next_checkpoint)
            && match ship.finished {
                Some(finish_tick) => {
                    (1..=tick).contains(&finish_tick) && ship.next_checkpoint > final_checkpoint
                }
                None => ship.next_checkpoint <= final_checkpoint,
            }
    }

    fn update_places(&mut self) {
        let mut order = [0, 1, 2, 3, 4, 5, 6, 7];
        let order = &mut order[..self.ships.len()];
        order.sort_by(|&left, &right| compare_ships(&self.ships[left], &self.ships[right]));
        for (place, &index) in order.iter().enumerate() {
            self.ships[index].place = place as u8 + 1;
        }
    }
}

fn compare_ships(left: &Ship, right: &Ship) -> Ordering {
    match (left.finished, right.finished) {
        (Some(left_tick), Some(right_tick)) => left_tick
            .cmp(&right_tick)
            .then_with(|| right.course_distance.total_cmp(&left.course_distance)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => left
            .retired
            .cmp(&right.retired)
            .then_with(|| right.course_distance.total_cmp(&left.course_distance)),
    }
}

fn fly(track: &Circuit, ship: &mut Ship, input: Input) {
    let velocity = ship.velocity();
    let speed = velocity.length();
    let speed_ratio = (speed / CRUISE_SPEED).min(1.35);
    let turn_rate = 1.95 + 0.64 * speed_ratio - 0.59 * speed_ratio * speed_ratio;
    let target_turn = input.turn * turn_rate;
    ship.angular_velocity += (target_turn - ship.angular_velocity) * (STEP_SECONDS * 13.0);
    ship.angle = wrap_angle(ship.angle + ship.angular_velocity * STEP_SECONDS);

    let nose = Vec2::from_angle(ship.angle);
    let right = nose.right();
    let old_forward = velocity.dot(nose);
    let mut forward = old_forward;
    let (center, tangent) = track.at(ship.course_distance);
    let lateral_offset = (ship.position() - center).dot(tangent.right());
    let on_pad = input.throttle >= 0.0
        && old_forward > 90.0
        && nose.dot(tangent) > 0.6
        && track.on_pad(ship.course_distance, lateral_offset);
    let manual_boost = input.boost && input.throttle >= 0.0 && ship.energy >= 0.008;
    ship.boosting = manual_boost || on_pad;

    if input.throttle >= 0.0 {
        forward += input.throttle * 455.0 * STEP_SECONDS;
    } else if forward > 0.0 {
        forward = (forward + input.throttle * BRAKE_ACCELERATION * STEP_SECONDS).max(0.0);
    } else {
        forward += input.throttle * 205.0 * STEP_SECONDS;
    }
    if manual_boost {
        forward += 345.0 * STEP_SECONDS;
    }
    if on_pad {
        forward += 545.0 * STEP_SECONDS;
    }

    let recharge = if on_pad { 1.05 } else { 0.124 };
    let consumption = if manual_boost { 0.46 } else { 0.0 };
    if on_pad || !input.boost || manual_boost {
        let recharge = if manual_boost && !on_pad {
            0.0
        } else {
            recharge
        };
        ship.energy = (ship.energy + (recharge - consumption) * STEP_SECONDS).clamp(0.0, 1.0);
    }

    let drag = if input.throttle.abs() < 0.01 && !ship.boosting {
        0.85
    } else {
        0.42
    };
    let grip = if ship.boosting { 4.1 } else { 5.5 } + (-input.throttle).max(0.0) * 2.0;
    let sideways = velocity.dot(right) * (1.0 - grip * STEP_SECONDS);
    let speed_limit = if ship.boosting {
        BOOST_SPEED
    } else {
        CRUISE_SPEED
    };
    let cap = speed_limit.max(old_forward - 230.0 * STEP_SECONDS);
    forward = (forward * (1.0 - drag * STEP_SECONDS)).clamp(-REVERSE_SPEED, cap);
    let velocity = nose * forward + right * sideways;
    ship.set_velocity(velocity);
    ship.set_position(ship.position() + velocity * STEP_SECONDS);
}

fn contain_ship(track: &Circuit, ship: &mut Ship, projection: &Projection) {
    let rail = track.width * 0.5 - SHIP_RADIUS;
    let cushion = (track.width * 0.08).clamp(15.0, 32.0);
    if projection.distance_squared < (rail - cushion).powi(2) {
        return;
    }

    let distance = projection.distance_squared.sqrt();
    let outward = (ship.position() - projection.position) * distance.recip();
    let mut velocity = ship.velocity();
    let outward_speed = velocity.dot(outward).max(0.0);
    if distance > rail {
        ship.set_position(projection.position + outward * rail);
        velocity -= outward * (outward_speed * 1.2);
        velocity = velocity * 0.965;
    } else {
        let pressure = (distance - rail + cushion) / cushion;
        velocity -= outward * (outward_speed * pressure * 0.28 + pressure * 3.5);
    }
    ship.set_velocity(velocity);
}

fn resolve_collisions(ships: &mut [Ship]) {
    let diameter = SHIP_RADIUS * 2.0;
    for left in 0..ships.len() {
        let (head, tail) = ships.split_at_mut(left + 1);
        let ship = &mut head[left];
        if ship.finished.is_some() || ship.retired {
            continue;
        }
        for other in tail
            .iter_mut()
            .filter(|other| other.finished.is_none() && !other.retired)
        {
            let offset = other.position() - ship.position();
            let separation_squared = offset.length_squared();
            if separation_squared >= diameter * diameter {
                continue;
            }
            let separation = separation_squared.sqrt();
            let normal = if separation > 0.001 {
                offset * separation.recip()
            } else {
                Vec2::from_angle(ship.angle).right()
            };
            let correction = normal * ((diameter - separation) * 0.5);
            ship.set_position(ship.position() - correction);
            other.set_position(other.position() + correction);

            let approach = (ship.velocity() - other.velocity()).dot(normal);
            if approach > 0.0 {
                let impulse = normal * (approach * 0.57);
                ship.set_velocity(ship.velocity() - impulse);
                other.set_velocity(other.velocity() + impulse);
            }
        }
    }
}

fn resolve_gate_collisions(track: &Circuit, ships: &mut [Ship], previous: &[Vec2], tick: u32) {
    for gate in &track.gates {
        let pose = gate.at(tick);
        let anchor = Vec2::from(pose.a);
        let tip = Vec2::from(pose.b);
        let axis = tip - anchor;
        let inverse_length = axis.length_squared().recip();
        let tip_motion = (tip - Vec2::from(gate.at(tick.saturating_sub(1)).b)) * TICK_RATE as f32;
        let clearance = pose.radius + SHIP_RADIUS;
        let clearance_squared = clearance * clearance;
        for (ship, previous) in ships.iter_mut().zip(previous) {
            if ship.finished.is_some() || ship.retired {
                continue;
            }
            let from_anchor = ship.position() - anchor;
            let side = from_anchor.dot(gate.direction);
            if side.abs() >= clearance {
                continue;
            }
            let along = from_anchor.dot(axis) * inverse_length;
            let closest = anchor + axis * along.clamp(0.0, 1.0);
            let offset = ship.position() - closest;
            let separation = offset.length_squared();
            if separation >= clearance_squared {
                continue;
            }

            let previous_side = (*previous - anchor).dot(gate.direction);
            // A ship-to-ship impact can move a racer across the shaft in one step.
            // Keep that collision on the side where the racer approached the gate.
            let normal = if separation < 0.0001
                || ((0.0..1.0).contains(&along) && side * previous_side < 0.0)
            {
                gate.direction * previous_side.signum()
            } else {
                offset * separation.sqrt().recip()
            };
            ship.set_position(closest + normal * clearance);
            let motion = if along >= 1.0 { tip_motion } else { Vec2::ZERO };
            let approach = (ship.velocity() - motion).dot(normal);
            if approach < 0.0 {
                ship.set_velocity((ship.velocity() - normal * (1.24 * approach)) * 0.87);
                if approach < -105.0 {
                    ship.energy = (ship.energy - 0.08).max(0.0);
                    ship.boosting = false;
                }
            }
        }
    }
}

fn update_progress(track: &Circuit, ship: &mut Ship, distance: f32, traveled: f32, tick: u32) {
    let projected_delta = track.delta(ship.course_distance, distance);
    let checkpoint_spacing = track.length / f32::from(CHECKPOINTS_PER_LAP);
    let max_delta = (24.0 + traveled * 3.0).min(checkpoint_spacing * 0.48);
    let delta = projected_delta.clamp(-max_delta, max_delta);
    // The closest point can switch across an inner bend. Follow the local course in bounded
    // steps only while that part of the course is still beside the ship.
    let bridge = || {
        let (center, _) = track.at(ship.course_distance + delta);
        (center - ship.position()).length_squared() <= (track.width * 0.57).powi(2)
    };
    if projected_delta == delta || (projected_delta.abs() < track.width * 1.25 && bridge()) {
        ship.course_distance += delta;
        if delta > 0.0 && ship.course_distance >= checkpoint_distance(track, ship.next_checkpoint) {
            ship.next_checkpoint += 1;
        }
    }

    let secured_laps = (ship.next_checkpoint - 1) / CHECKPOINTS_PER_LAP;
    if secured_laps == u16::from(track.laps) {
        ship.finished = Some(tick);
        ship.progress = 1.0;
        ship.boosting = false;
        ship.set_velocity(Vec2::ZERO);
    } else {
        ship.lap = secured_laps as u8 + 1;
        ship.progress =
            (ship.course_distance / track.length - f32::from(secured_laps)).clamp(0.0, 1.0);
    }
}

fn checkpoint_distance(track: &Circuit, checkpoint: u16) -> f32 {
    track.length * (f32::from(checkpoint) / f32::from(CHECKPOINTS_PER_LAP))
}

fn bot_input(track: &Circuit, ship: &Ship, index: usize) -> Input {
    let cruise = [425.0, 442.0, 400.0, 435.0, 415.0, 425.0, 404.0, 438.0][index];
    let lane = [-0.04, 0.085, -0.095, 0.02, 0.115, -0.125, 0.05, 0.0][index];
    guided_input(track, ship, cruise, lane * track.width, true)
}

fn order_input(track: &Circuit, ship: &Ship, order: Order) -> Input {
    let pace = normalized_axis(order.pace).max(0.0);
    if pace == 0.0 {
        let forward_speed = ship.velocity().dot(Vec2::from_angle(ship.angle));
        let throttle = (-forward_speed / (BRAKE_ACCELERATION * STEP_SECONDS)).clamp(-1.0, 0.0);
        return Input {
            throttle,
            reset: order.reset,
            ..Input::default()
        };
    }

    let outer_lane = track.width * 0.5 - SHIP_RADIUS - 22.0;
    let offset = normalized_axis(order.lane) * outer_lane;
    Input {
        reset: order.reset,
        ..guided_input(track, ship, pace * CRUISE_SPEED, offset, order.boost)
    }
}

fn guided_input(
    track: &Circuit,
    ship: &Ship,
    cruise: f32,
    offset: f32,
    mut allow_boost: bool,
) -> Input {
    let speed = ship.velocity().length();
    let distance = ship.course_distance;
    let mut curvature = 0.0_f32;
    let mut tangent = track.at(distance).1;
    for step in [1.0, 2.0, 3.0] {
        let next = track.at(distance + 65.0 * step).1;
        curvature = curvature.max(tangent.cross(next).abs() / 65.0);
        tangent = next;
    }

    // On the inside of a tight bend an offset path can double back on itself.
    let radius = curvature.max(0.0001).recip();
    let lane_limit = (radius * 0.48 - 10.0).max(0.0);
    let mut offset = offset.clamp(-lane_limit, lane_limit);
    let mut gate_speed = None;
    let approach = (230.0 + speed * 0.45).min(470.0);
    let nearby_gate = track
        .gates
        .iter()
        .filter_map(|gate| {
            let gap = track.delta(distance, gate.distance);
            (-84.0..approach).contains(&gap).then_some((gate, gap))
        })
        .min_by(|(_, a), (_, b)| a.abs().total_cmp(&b.abs()));
    if let Some((gate, gap)) = nearby_gate {
        // The opposite lane remains clear at every phase, including a fully extended gate.
        let safe_lane = (track.width * 0.29)
            .min(105.0)
            .min(track.width * 0.5 - SHIP_RADIUS - 9.0);
        let weight = if gap >= 0.0 {
            1.0 - ((gap - 148.0) / (approach - 148.0)).clamp(0.0, 1.0)
        } else {
            1.0 + gap / 84.0
        };
        offset += (-gate.side * safe_lane - offset) * weight;
        if (-45.0..260.0).contains(&gap) {
            gate_speed = Some(320.0 + (gap - 110.0).max(0.0) * 0.53);
            allow_boost = false;
        }
    }
    let lookahead = (89.0 + speed * 0.195).min(190.0);
    let (ahead, direction) = track.at(distance + lookahead);
    let target = ahead + direction.right() * offset;
    let desired = (target - ship.position()).angle();
    let error = wrap_angle(desired - ship.angle);

    let slip = if speed > 110.0 {
        wrap_angle(ship.velocity().angle() - ship.angle)
    } else {
        0.0
    };
    let turn = (error * 3.2 - slip * 0.29 - ship.angular_velocity * 0.16).clamp(-1.0, 1.0);
    let corner_speed = (670.0 * radius).sqrt().max(180.0);
    let aligned = error.abs() < 0.17 && slip.abs() < 0.23;
    let wants_boost =
        allow_boost && aligned && corner_speed > 640.0 && ship.energy > 0.22 && speed > 330.0;
    let pace = if wants_boost { BOOST_SPEED } else { cruise };
    let pace = gate_speed.map_or(pace, |cap| pace.min(cap));
    let target_speed = pace.min(corner_speed) * (1.0 - error.abs().min(1.3) * 0.52);
    let feedforward = 0.44 * (target_speed / 90.0).min(1.0);
    let throttle = (feedforward + (target_speed - speed) / 83.0).clamp(-1.0, 1.0);

    Input {
        turn,
        throttle,
        boost: wants_boost,
        reset: false,
    }
}

fn wrap_angle(angle: f32) -> f32 {
    (angle + PI).rem_euclid(TAU) - PI
}
