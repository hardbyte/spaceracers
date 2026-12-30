use std::f32::consts::TAU;

use serde::{Deserialize, Serialize};

use crate::{TICK_RATE, vector::Vec2};

const CYCLE_TICKS: u32 = 6 * TICK_RATE;

/// The capsule used to render and collide with one sliding gate.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct GatePose {
    pub point: usize,
    pub a: [f32; 2],
    pub b: [f32; 2],
    pub radius: f32,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Gate {
    pub point: usize,
    pub distance: f32,
    /// Negative on the left of the racing direction, positive on the right.
    pub side: f32,
    pub direction: Vec2,
    anchor: Vec2,
    across: Vec2,
    width: f32,
    radius: f32,
}

impl Gate {
    pub fn new(point: usize, center: Vec2, tangent: Vec2, width: f32) -> Result<Self, String> {
        let length = tangent.length();
        if !length.is_finite() || length < 1.0 {
            return Err("A gate needs a defined forward direction".into());
        }
        let side = if point.is_multiple_of(2) { -1.0 } else { 1.0 };
        let direction = tangent * length.recip();
        let across = direction.right() * side;
        let anchor = center + across * (width * 0.5);
        Ok(Self {
            point,
            distance: 0.0,
            side,
            direction,
            anchor,
            across,
            width,
            radius: (width * 0.036).clamp(8.0, 15.0),
        })
    }

    pub fn at(&self, tick: u32) -> GatePose {
        let phase = (tick % CYCLE_TICKS + self.point as u32 * 53) % CYCLE_TICKS;
        let wave = 0.5 - 0.5 * libm::cosf(TAU * phase as f32 / CYCLE_TICKS as f32);
        let extension = (0.07 + 0.38 * wave) * self.width;
        GatePose {
            point: self.point,
            a: self.anchor.into(),
            b: (self.anchor - self.across * extension).into(),
            radius: self.radius,
        }
    }

    pub fn blocks(&self, position: Vec2, clearance: f32) -> bool {
        let inward = self.across * -1.0;
        let relative = position - self.anchor;
        let furthest = self.width * 0.45;
        let closest = inward * relative.dot(inward).clamp(0.0, furthest);
        (relative - closest).length_squared() < (self.radius + clearance).powi(2)
    }
}
