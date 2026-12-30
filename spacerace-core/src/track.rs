use serde::{Deserialize, Serialize};

use crate::vector::Vec2;

mod gate;

use gate::Gate;
pub use gate::GatePose;

const SAMPLES_PER_POINT: usize = 24;
const MAX_COORDINATE: f32 = 6000.0;

/// A closed racing circuit defined by uniform Catmull–Rom control points.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Track {
    pub name: String,
    pub theme: u8,
    /// Total width of the racing surface in world units.
    pub width: f32,
    pub laps: u8,
    /// The first point marks the start and finish line. X points right and Y down.
    pub points: Vec<[f32; 2]>,
    /// Indices of the control points that carry boost pads.
    pub boosts: Vec<usize>,
    /// Indices of the control points that carry sliding gates.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub gates: Vec<usize>,
}

impl Track {
    pub fn validate(&self) -> Result<(), String> {
        self.bake().map(|_| ())
    }

    /// Preview gate geometry without sampling or validating the full circuit.
    pub fn sample_gates(&self, tick: u32) -> Result<Vec<GatePose>, String> {
        Ok(self
            .gate_layout()?
            .iter()
            .map(|gate| gate.at(tick))
            .collect())
    }

    fn gate_layout(&self) -> Result<Vec<Gate>, String> {
        if self.gates.is_empty() {
            return Ok(Vec::new());
        }
        let count = self.points.len();
        if !(5..=40).contains(&count)
            || !(140.0..=440.0).contains(&self.width)
            || !self.points.iter().copied().all(in_world)
        {
            return Err("Gates need valid track points and width".into());
        }
        let mut covered = [false; 40];
        let mut gates = Vec::with_capacity(self.gates.len().min(count));
        for &index in &self.gates {
            if index == 0 || index >= count {
                return Err("Place each gate on an existing point away from the start line".into());
            }
            if covered[index] || self.boosts.contains(&index) {
                return Err("A point can carry only one gate or one boost pad".into());
            }
            covered[index] = true;
            let previous = Vec2::from(self.points[index - 1]);
            let next = Vec2::from(self.points[(index + 1) % count]);
            gates.push(Gate::new(
                index,
                self.points[index].into(),
                next - previous,
                self.width,
            )?);
        }
        Ok(gates)
    }

    /// Return 24 evenly spaced parameter samples per segment, starting at point zero.
    pub fn sample(&self) -> Vec<[f32; 2]> {
        let count = self.points.len();
        if !(5..=40).contains(&count) {
            return Vec::new();
        }

        let mut samples = Vec::with_capacity(count * SAMPLES_PER_POINT);
        for index in 0..count {
            let p0 = Vec2::from(self.points[(index + count - 1) % count]);
            let p1 = Vec2::from(self.points[index]);
            let p2 = Vec2::from(self.points[(index + 1) % count]);
            let p3 = Vec2::from(self.points[(index + 2) % count]);
            let linear = (p2 - p0) * 0.5;
            let quadratic = (p0 * 2.0 - p1 * 5.0 + p2 * 4.0 - p3) * 0.5;
            let cubic = (p1 * 3.0 - p2 * 3.0 + p3 - p0) * 0.5;

            for sample in 0..SAMPLES_PER_POINT {
                let t = sample as f32 / SAMPLES_PER_POINT as f32;
                samples.push((p1 + (linear + (quadratic + cubic * t) * t) * t).into());
            }
        }
        samples
    }

    pub(crate) fn bake(&self) -> Result<Circuit, String> {
        if self.name.trim().is_empty() || self.name.chars().count() > 64 {
            return Err("Track name must contain 1 to 64 characters".into());
        }
        if self.theme > 3 {
            return Err("Track theme must be between 0 and 3".into());
        }
        if !(140.0..=440.0).contains(&self.width) {
            return Err("Track width must be between 140 and 440".into());
        }
        if !(1..=5).contains(&self.laps) {
            return Err("A race must run 1 to 5 laps".into());
        }
        if !(5..=40).contains(&self.points.len()) {
            return Err("Track needs 5 to 40 control points".into());
        }
        if !self.points.iter().copied().all(in_world) {
            return Err("Control points must be within the 6000 by 6000 course area".into());
        }

        let mut has_boost = vec![false; self.points.len()];
        for &point in &self.boosts {
            let Some(present) = has_boost.get_mut(point) else {
                return Err("A boost pad must refer to an existing control point".into());
            };
            if *present {
                return Err("Each control point can carry one boost pad".into());
            }
            *present = true;
        }

        let mut gates = self.gate_layout()?;
        let samples = self.sample();
        if !samples.iter().copied().all(in_world) {
            return Err("The curved track must stay inside the 6000 by 6000 course area".into());
        }
        let mut segments = Vec::with_capacity(samples.len());
        let mut distance = 0.0;
        for (index, &start) in samples.iter().enumerate() {
            let start = Vec2::from(start);
            let end = Vec2::from(samples[(index + 1) % samples.len()]);
            let delta = end - start;
            let length = delta.length();
            if length < 0.5 {
                return Err("Track curves must keep moving between control points".into());
            }
            segments.push(Segment {
                start,
                end,
                tangent: delta * length.recip(),
                distance,
                length,
            });
            distance += length;
        }
        if distance < (self.width * 6.0).max(1200.0) {
            return Err("Track is too short for its width".into());
        }
        validate_spacing(&segments, distance, self.width)?;

        for gate in &mut gates {
            gate.distance = segments[gate.point * SAMPLES_PER_POINT].distance;
            if gate.distance.min(distance - gate.distance) < (self.width * 0.9).max(335.0) {
                return Err("Keep gates away from the start line and grid".into());
            }
        }
        for (index, gate) in gates.iter().enumerate() {
            if gates[index + 1..].iter().any(|other| {
                let gap = (gate.distance - other.distance).abs();
                gap.min(distance - gap) < (self.width * 0.75).max(330.0)
            }) {
                return Err("Leave space between gates so ships can change lanes".into());
            }
        }

        let boosts = self
            .boosts
            .iter()
            .map(|&point| segments[point * SAMPLES_PER_POINT].distance)
            .collect();
        let circuit = Circuit {
            length: distance,
            width: self.width,
            laps: self.laps,
            boosts,
            segments,
            gates,
        };
        if !circuit.gates.is_empty() {
            let grid = (0..8)
                .map(|slot| circuit.grid_slot(slot, 8).0)
                .chain(std::iter::once(circuit.grid_slot(0, 1).0));
            for center in grid {
                if circuit
                    .gates
                    .iter()
                    .any(|gate| gate.blocks(center, crate::race::SHIP_RADIUS + 10.0))
                {
                    return Err(
                        "A gate reaches the starting grid from another section of the track".into(),
                    );
                }
            }
        }
        Ok(circuit)
    }
}

fn in_world(point: [f32; 2]) -> bool {
    point
        .into_iter()
        .all(|coordinate| (0.0..=MAX_COORDINATE).contains(&coordinate))
}

fn validate_spacing(segments: &[Segment], length: f32, width: f32) -> Result<(), String> {
    let clearance = width * 0.9;
    let mut too_close = false;
    for (index, first) in segments.iter().enumerate() {
        for (other, second) in segments.iter().enumerate().skip(index + 2) {
            if index == 0 && other == segments.len() - 1 {
                continue;
            }

            let forward_gap = second.distance - first.distance - first.length;
            let backward_gap = length + first.distance - second.distance - second.length;
            // Nearby samples describe the same bend and naturally share the racing surface.
            let different_bends = forward_gap.min(backward_gap) > width * 1.65;
            let margin = if different_bends { clearance } else { 0.0 };
            if !first.bounds_overlap(second, margin) {
                continue;
            }
            if first.bounds_overlap(second, 0.0) && first.intersects(second) {
                return Err("The track centerline must never cross or touch itself".into());
            }
            if different_bends && !too_close {
                too_close = first.distance_to(second) < clearance * clearance;
            }
        }
    }
    if too_close {
        Err("Leave more space between different sections of the track".into())
    } else {
        Ok(())
    }
}

#[derive(Clone, Debug)]
struct Segment {
    start: Vec2,
    end: Vec2,
    tangent: Vec2,
    distance: f32,
    length: f32,
}

impl Segment {
    fn nearest(&self, position: Vec2) -> (Vec2, f32) {
        let offset = (position - self.start)
            .dot(self.tangent)
            .clamp(0.0, self.length);
        (self.start + self.tangent * offset, offset)
    }

    fn bounds_overlap(&self, other: &Self, margin: f32) -> bool {
        self.start.x.min(self.end.x) <= other.start.x.max(other.end.x) + margin
            && other.start.x.min(other.end.x) <= self.start.x.max(self.end.x) + margin
            && self.start.y.min(self.end.y) <= other.start.y.max(other.end.y) + margin
            && other.start.y.min(other.end.y) <= self.start.y.max(self.end.y) + margin
    }

    fn intersects(&self, other: &Self) -> bool {
        let delta = self.end - self.start;
        let other_delta = other.end - other.start;
        let side_1 = delta.cross(other.start - self.start);
        let side_2 = delta.cross(other.end - self.start);
        let side_3 = other_delta.cross(self.start - other.start);
        let side_4 = other_delta.cross(self.end - other.start);
        side_1 * side_2 <= 0.0 && side_3 * side_4 <= 0.0
    }

    fn distance_to(&self, other: &Self) -> f32 {
        [
            (self.nearest(other.start).0 - other.start).length_squared(),
            (self.nearest(other.end).0 - other.end).length_squared(),
            (other.nearest(self.start).0 - self.start).length_squared(),
            (other.nearest(self.end).0 - self.end).length_squared(),
        ]
        .into_iter()
        .fold(f32::INFINITY, f32::min)
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Circuit {
    pub length: f32,
    pub width: f32,
    pub laps: u8,
    boosts: Vec<f32>,
    segments: Vec<Segment>,
    pub gates: Vec<Gate>,
}

pub(crate) struct Projection {
    pub position: Vec2,
    pub distance: f32,
    pub distance_squared: f32,
}

impl Circuit {
    pub fn grid_slot(&self, slot: usize, count: usize) -> (Vec2, Vec2, f32) {
        let row = slot / 2;
        let distance = -41.0 - row as f32 * 70.0;
        let (center, direction) = self.at(distance);
        let side = if slot.is_multiple_of(2) { -1.0 } else { 1.0 };
        let offset = if count == 1 {
            0.0
        } else {
            self.width.min(210.0) * 0.215
        };
        let position = center + direction.right() * (offset * side);
        (position, direction, distance)
    }

    pub fn at(&self, distance: f32) -> (Vec2, Vec2) {
        let distance = distance.rem_euclid(self.length);
        let index = self
            .segments
            .partition_point(|segment| segment.distance <= distance)
            - 1;
        let segment = &self.segments[index];
        (
            segment.start + segment.tangent * (distance - segment.distance),
            segment.tangent,
        )
    }

    pub fn project(&self, position: Vec2) -> Projection {
        let mut projection = Projection {
            position: Vec2::ZERO,
            distance: 0.0,
            distance_squared: f32::INFINITY,
        };
        for segment in &self.segments {
            let (closest, offset) = segment.nearest(position);
            let distance_squared = (position - closest).length_squared();
            if distance_squared < projection.distance_squared {
                projection = Projection {
                    position: closest,
                    distance: segment.distance + offset,
                    distance_squared,
                };
            }
        }
        projection
    }

    /// Signed distance from one position to another, including across the start line.
    pub fn delta(&self, from: f32, to: f32) -> f32 {
        (to - from + self.length * 0.5).rem_euclid(self.length) - self.length * 0.5
    }

    pub fn on_pad(&self, distance: f32, lateral_offset: f32) -> bool {
        lateral_offset.abs() < self.width * 0.29
            && self
                .boosts
                .iter()
                .any(|&pad| self.delta(distance, pad).abs() < 55.0)
    }

    pub fn next_pad(&self, distance: f32) -> Option<f32> {
        self.boosts
            .iter()
            .map(|&pad| (pad - distance).rem_euclid(self.length))
            .reduce(f32::min)
    }
}
