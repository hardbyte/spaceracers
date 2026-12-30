use std::f32::consts::TAU;

use serde::{Deserialize, Serialize};

use crate::{TICK_RATE, vector::Vec2};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ArenaMap {
    pub name: String,
    pub theme: u8,
    pub width: f32,
    pub height: f32,
    pub seconds: u16,
    pub bases: [[f32; 2]; 2],
    pub nodes: Vec<ArenaNode>,
    pub walls: Vec<ArenaWall>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ArenaNode {
    pub x: f32,
    pub y: f32,
    pub value: u8,
}

impl ArenaNode {
    pub(super) fn position(&self) -> Vec2 {
        Vec2::new(self.x, self.y)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ArenaWall {
    pub a: [f32; 2],
    pub b: [f32; 2],
    pub radius: f32,
    pub travel: [f32; 2],
    pub period: f32,
    pub phase: f32,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct ArenaWallPosition {
    pub a: [f32; 2],
    pub b: [f32; 2],
}

impl ArenaWall {
    pub(super) fn at(&self, tick: f32) -> ArenaWallPosition {
        let travel = Vec2::from(self.travel);
        let displacement = if travel.length_squared() == 0.0 {
            Vec2::ZERO
        } else {
            travel * libm::sinf(TAU * (tick / TICK_RATE as f32 / self.period + self.phase))
        };
        ArenaWallPosition {
            a: (Vec2::from(self.a) + displacement).into(),
            b: (Vec2::from(self.b) + displacement).into(),
        }
    }

    pub(super) fn moving(&self) -> bool {
        self.travel != [0.0, 0.0]
    }

    fn sweep(&self) -> [Vec2; 4] {
        let a = Vec2::from(self.a);
        let b = Vec2::from(self.b);
        let travel = Vec2::from(self.travel);
        [a - travel, b - travel, b + travel, a + travel]
    }

    pub(super) fn can_reach(&self, from: Vec2, to: Vec2, margin: f32) -> bool {
        let [x, y] = self.travel.map(f32::abs);
        let space = self.radius + margin;
        from.x.min(to.x) <= self.a[0].max(self.b[0]) + x + space
            && from.x.max(to.x) >= self.a[0].min(self.b[0]) - x - space
            && from.y.min(to.y) <= self.a[1].max(self.b[1]) + y + space
            && from.y.max(to.y) >= self.a[1].min(self.b[1]) - y - space
    }
}

impl ArenaMap {
    pub fn validate(&self) -> Result<(), String> {
        if self.name.trim().is_empty()
            || self.name.chars().count() > 28
            || self.name.chars().any(char::is_control)
        {
            return Err("Arena needs a name of 1 to 28 characters".into());
        }
        if self.theme > 3
            || !(6000.0..=18_000.0).contains(&self.width)
            || !(4000.0..=12_000.0).contains(&self.height)
        {
            return Err("Arena dimensions or theme are out of range".into());
        }
        if !(60..=180).contains(&self.seconds) {
            return Err("Arena rounds must last 60 to 180 seconds".into());
        }
        let [base_a, base_b] = self.bases.map(Vec2::from);
        if !self.in_bounds(base_a, 500.0) || !self.in_bounds(base_b, 500.0) {
            return Err("Keep each station at least 500 m from the edge".into());
        }
        if (base_a - base_b).length_squared() < 2500.0_f32.powi(2) {
            return Err("Stations must be at least 2500 m apart".into());
        }
        if !(3..=30).contains(&self.nodes.len()) {
            return Err("Arena needs 3 to 30 signals".into());
        }
        for (index, node) in self.nodes.iter().enumerate() {
            let p = node.position();
            if !(1..=5).contains(&node.value) || !self.in_bounds(p, 200.0) {
                return Err(format!(
                    "Signal {} needs a value from 1 to 5 and 200 m of edge clearance",
                    index + 1
                ));
            }
            if [base_a, base_b]
                .iter()
                .any(|base| (*base - p).length_squared() < 700.0_f32.powi(2))
            {
                return Err(format!(
                    "Signal {} must be at least 700 m from either station",
                    index + 1
                ));
            }
            if self.nodes[..index]
                .iter()
                .any(|other| (other.position() - p).length_squared() < 400.0_f32.powi(2))
            {
                return Err(format!(
                    "Signal {} must be at least 400 m from other signals",
                    index + 1
                ));
            }
        }
        if self.walls.len() > 36 {
            return Err("Arena can carry up to 36 walls".into());
        }
        for (index, wall) in self.walls.iter().enumerate() {
            let number = index + 1;
            if !(50.0..=450.0).contains(&wall.radius)
                || !(4.0..=60.0).contains(&wall.period)
                || !(0.0..=1.0).contains(&wall.phase)
            {
                return Err(format!(
                    "Wall {number} radius, period or phase is out of range"
                ));
            }
            let sweep = wall.sweep();
            if !sweep
                .into_iter()
                .all(|point| self.in_bounds(point, wall.radius))
            {
                return Err(format!(
                    "Wall {number} must stay inside the arena throughout its motion"
                ));
            }
            if Vec2::from(wall.travel).length() * TAU / wall.period > 600.0 {
                return Err(format!("Wall {number} moves faster than 600 m/s"));
            }
            if [base_a, base_b]
                .iter()
                .any(|&base| sweep_distance_squared(base, sweep) < (wall.radius + 500.0).powi(2))
            {
                return Err(format!("Wall {number} passes within 500 m of a station"));
            }
            if self.nodes.iter().any(|node| {
                sweep_distance_squared(node.position(), sweep) < (wall.radius + 180.0).powi(2)
            }) {
                return Err(format!("Wall {number} passes within 180 m of a signal"));
            }
        }
        Ok(())
    }

    pub(super) fn in_bounds(&self, p: Vec2, margin: f32) -> bool {
        (margin..=self.width - margin).contains(&p.x)
            && (margin..=self.height - margin).contains(&p.y)
    }
}

pub(super) fn closest_on_segment(p: Vec2, a: Vec2, b: Vec2) -> Vec2 {
    let axis = b - a;
    let length_squared = axis.length_squared();
    if length_squared <= 0.0001 {
        a
    } else {
        a + axis * ((p - a).dot(axis) / length_squared).clamp(0.0, 1.0)
    }
}

fn sweep_distance_squared(p: Vec2, sweep: [Vec2; 4]) -> f32 {
    let mut min = f32::INFINITY;
    let mut left = false;
    let mut right = false;
    for (a, b) in sweep.into_iter().zip(sweep.into_iter().cycle().skip(1)) {
        let side = (b - a).cross(p - a);
        left |= side < 0.0;
        right |= side > 0.0;
        min = min.min((p - closest_on_segment(p, a, b)).length_squared());
    }
    let area = (sweep[1] - sweep[0]).cross(sweep[3] - sweep[0]);
    if area.abs() > 0.01 && !(left && right) {
        0.0
    } else {
        min
    }
}

pub(super) fn segment_distance_squared(a: Vec2, b: Vec2, c: Vec2, d: Vec2) -> f32 {
    let first = b - a;
    let second = d - c;
    let cross = first.cross(second);
    if cross.abs() > 0.001 {
        let between = c - a;
        let position = between.cross(second) / cross;
        let wall = between.cross(first) / cross;
        if (0.0..=1.0).contains(&position) && (0.0..=1.0).contains(&wall) {
            return 0.0;
        }
    }
    [
        (a - closest_on_segment(a, c, d)).length_squared(),
        (b - closest_on_segment(b, c, d)).length_squared(),
        (c - closest_on_segment(c, a, b)).length_squared(),
        (d - closest_on_segment(d, a, b)).length_squared(),
    ]
    .into_iter()
    .fold(f32::INFINITY, f32::min)
}
