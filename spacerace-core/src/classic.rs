use std::f32::consts::{PI, TAU};

use serde::{Deserialize, Serialize};

use crate::{Input, TICK_RATE, vector::Vec2};

mod course;
pub use course::ClassicCourse;

const DT: f32 = 1.0 / TICK_RATE as f32;
const SUBSTEPS: usize = 3;

/// Geometry from a Classic Tiled course. Coordinates follow Tiled's X-right, Y-down convention.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ClassicMap {
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub gravity: f32,
    /// The starting orientation in clockwise radians from the positive X axis.
    pub heading: f32,
    pub start: Vec<[f32; 2]>,
    pub finish: Vec<[f32; 2]>,
    pub walls: Vec<Vec<[f32; 2]>>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct ClassicState {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub angle: f32,
    pub radius: f32,
    pub tick: u32,
    pub energy: f32,
    pub boosting: bool,
    pub collision: bool,
    pub finished: bool,
}

#[derive(Clone, Debug)]
pub struct ClassicRace {
    pub state: ClassicState,
    width: f32,
    height: f32,
    gravity: f32,
    start: ClassicState,
    finish: Polygon,
    walls: Vec<Polygon>,
}

impl ClassicRace {
    pub fn new(map: ClassicMap) -> Result<Self, String> {
        if !(100.0..=10_000.0).contains(&map.width)
            || !(100.0..=10_000.0).contains(&map.height)
            || !(0.0..=25.0).contains(&map.gravity)
            || !(-PI..=PI).contains(&map.heading)
            || map.walls.len() > 128
            || map.walls.iter().map(Vec::len).sum::<usize>() > 4096
        {
            return Err("Classic map dimensions or properties are out of range".into());
        }
        let polygon = |points| Polygon::new(points, map.width, map.height);
        let start_zone = polygon(map.start)?;
        let finish = polygon(map.finish)?;
        let walls = map
            .walls
            .into_iter()
            .map(polygon)
            .collect::<Result<Vec<_>, _>>()?;
        let radius = (map.height * 0.017).clamp(7.0, 14.0);
        let spawn = start_zone.centroid();
        if !start_zone.contains(spawn)
            || spawn.x < radius
            || spawn.x > map.width - radius
            || spawn.y < radius
            || spawn.y > map.height - radius
            || finish.contains(spawn)
            || walls
                .iter()
                .any(|wall| wall.penetration(spawn, radius).is_some())
        {
            return Err("The Classic starting zone needs a clear space for the ship".into());
        }
        let start = ClassicState {
            x: spawn.x,
            y: spawn.y,
            vx: 0.0,
            vy: 0.0,
            angle: map.heading,
            radius,
            tick: 0,
            energy: 1.0,
            boosting: false,
            collision: false,
            finished: false,
        };
        Ok(Self {
            state: start.clone(),
            width: map.width,
            height: map.height,
            gravity: map.gravity,
            start,
            finish,
            walls,
        })
    }

    pub fn reset(&mut self) {
        self.state = self.start.clone();
    }

    /// Restore an authoritative snapshot for prediction without changing the map.
    pub fn restore(&mut self, state: ClassicState) -> Result<(), String> {
        let speed_limit = (145.0 + self.height * 0.235).min(625.0) * 1.43;
        if ![
            state.x,
            state.y,
            state.vx,
            state.vy,
            state.angle,
            state.radius,
            state.energy,
        ]
        .into_iter()
        .all(f32::is_finite)
            || state.radius != self.start.radius
            || !(state.radius..=self.width - state.radius).contains(&state.x)
            || !(state.radius..=self.height - state.radius).contains(&state.y)
            || !(-PI..=PI).contains(&state.angle)
            || !(0.0..=1.0).contains(&state.energy)
            || Vec2::new(state.vx, state.vy).length() > speed_limit + 0.1
            || (state.finished
                && (state.tick == 0
                    || state.vx != 0.0
                    || state.vy != 0.0
                    || state.boosting
                    || !self.finish.contains(Vec2::new(state.x, state.y))))
        {
            return Err("Classic snapshot contains an invalid ship state".into());
        }
        self.state = state;
        Ok(())
    }

    pub fn step(&mut self, input: Input) {
        if input.reset {
            self.reset();
            return;
        }
        let state = &mut self.state;
        if state.finished {
            return;
        }
        let axis = |value: f32| {
            if value.is_finite() {
                value.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        };
        let turn = axis(input.turn);
        let throttle = axis(input.throttle);
        let boost = input.boost;
        let mut position = Vec2::new(state.x, state.y);
        let mut velocity = Vec2::new(state.vx, state.vy);
        let speed_limit = (145.0 + self.height * 0.235).min(625.0);
        let acceleration = (185.0 + self.height * 0.64).min(1600.0);
        let boost_live = boost && throttle >= 0.0 && state.energy >= 0.01;
        let steering_rate = 3.25 - 0.62 * (velocity.length() / speed_limit).min(1.4);
        state.angle = (state.angle + turn * steering_rate * DT + PI).rem_euclid(TAU) - PI;
        state.tick = state.tick.saturating_add(1);
        state.collision = false;
        state.boosting = boost_live;
        if boost_live {
            state.energy = (state.energy - 0.55 * DT).max(0.0);
        } else if !boost {
            state.energy = (state.energy + 0.24 * DT).min(1.0);
        }

        let nose = Vec2::from_angle(state.angle);
        let thrust = throttle.max(0.0) + if boost_live { 0.76 } else { 0.0 };
        velocity += nose * (thrust * acceleration * DT);
        velocity.y += self.gravity * 23.0 * DT;
        let braking = (-throttle).max(0.0);
        velocity = velocity * (1.0 - (0.72 + 4.7 * braking) * DT);
        let right = nose.right();
        velocity -= right * (velocity.dot(right) * (1.38 + braking) * DT);
        let limit = speed_limit * if boost_live { 1.43 } else { 1.0 };
        let speed = velocity.length();
        if speed > limit {
            velocity = velocity * (limit / speed);
        }

        // Multiple short movements keep the hull from tunneling through thin wall details.
        for _ in 0..SUBSTEPS {
            position += velocity * (DT / SUBSTEPS as f32);
            for wall in &self.walls {
                if let Some((normal, depth)) = wall.penetration(position, state.radius) {
                    position += normal * depth;
                    state.collision |= bounce(&mut velocity, normal);
                }
            }
            let bounded = Vec2::new(
                position.x.clamp(state.radius, self.width - state.radius),
                position.y.clamp(state.radius, self.height - state.radius),
            );
            if bounded.x != position.x {
                state.collision |= bounce(
                    &mut velocity,
                    Vec2::new((bounded.x - position.x).signum(), 0.0),
                );
            }
            if bounded.y != position.y {
                state.collision |= bounce(
                    &mut velocity,
                    Vec2::new(0.0, (bounded.y - position.y).signum()),
                );
            }
            position = bounded;
            if self.finish.contains(position) {
                state.finished = true;
                state.boosting = false;
                velocity = Vec2::ZERO;
                break;
            }
        }
        [state.x, state.y] = position.into();
        [state.vx, state.vy] = velocity.into();
    }
}

fn bounce(velocity: &mut Vec2, normal: Vec2) -> bool {
    let inward = -velocity.dot(normal);
    if inward <= 0.0 {
        return false;
    }
    *velocity += normal * (inward * 1.27);
    *velocity = *velocity * 0.97;
    inward > 35.0
}

#[derive(Clone, Debug)]
struct Polygon {
    points: Vec<Vec2>,
    min: Vec2,
    max: Vec2,
    winding: f32,
}

impl Polygon {
    fn new(points: Vec<[f32; 2]>, width: f32, height: f32) -> Result<Self, String> {
        if !(3..=256).contains(&points.len())
            || points.iter().any(|p| {
                !(-128.0..=width + 128.0).contains(&p[0])
                    || !(-128.0..=height + 128.0).contains(&p[1])
            })
        {
            return Err("Classic map contains an invalid polygon".into());
        }
        let points: Vec<Vec2> = points.into_iter().map(Vec2::from).collect();
        let mut min = points[0];
        let mut max = points[0];
        for &p in &points {
            min = Vec2::new(p.x.min(min.x), p.y.min(min.y));
            max = Vec2::new(p.x.max(max.x), p.y.max(max.y));
        }
        let mut polygon = Self {
            points,
            min,
            max,
            winding: 0.0,
        };
        let area = polygon.edges().map(|(a, b)| a.cross(b)).sum::<f32>();
        if area.abs() <= 4.0
            || polygon
                .edges()
                .any(|(a, b)| (b - a).length_squared() < 0.001)
        {
            return Err("Classic map contains a degenerate polygon".into());
        }
        polygon.winding = area.signum();
        Ok(polygon)
    }

    fn edges(&self) -> impl Iterator<Item = (Vec2, Vec2)> + '_ {
        self.points
            .iter()
            .copied()
            .zip(self.points.iter().copied().cycle().skip(1))
    }

    fn centroid(&self) -> Vec2 {
        self.points
            .iter()
            .fold(Vec2::ZERO, |sum, &point| sum + point)
            * (self.points.len() as f32).recip()
    }

    fn contains(&self, p: Vec2) -> bool {
        if !self.bounds_contain(p, 0.0) {
            return false;
        }
        let mut inside = false;
        for (a, b) in self.edges() {
            if (a.y > p.y) != (b.y > p.y) && p.x < a.x + (b.x - a.x) * ((p.y - a.y) / (b.y - a.y)) {
                inside = !inside;
            }
        }
        inside
    }

    fn bounds_contain(&self, p: Vec2, margin: f32) -> bool {
        (self.min.x - margin..=self.max.x + margin).contains(&p.x)
            && (self.min.y - margin..=self.max.y + margin).contains(&p.y)
    }

    fn penetration(&self, p: Vec2, radius: f32) -> Option<(Vec2, f32)> {
        if !self.bounds_contain(p, radius) {
            return None;
        }
        let inside = self.contains(p);
        let mut distance_squared = f32::INFINITY;
        let mut nearest = Vec2::ZERO;
        let mut outward = Vec2::ZERO;
        for (a, b) in self.edges() {
            let edge = b - a;
            let fraction = ((p - a).dot(edge) / edge.length_squared()).clamp(0.0, 1.0);
            let offset = p - (a + edge * fraction);
            let squared = offset.length_squared();
            if squared < distance_squared {
                nearest = offset;
                distance_squared = squared;
                outward = edge.right() * -self.winding;
            }
        }
        if !inside && distance_squared >= radius * radius {
            return None;
        }
        let distance = distance_squared.sqrt();
        if distance <= 0.0001 {
            Some((outward * outward.length().recip(), radius))
        } else if inside {
            Some((nearest * -distance.recip(), radius + distance))
        } else {
            Some((nearest * distance.recip(), radius - distance))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f32, y: f32, width: f32, height: f32) -> Vec<[f32; 2]> {
        vec![
            [x, y],
            [x + width, y],
            [x + width, y + height],
            [x, y + height],
        ]
    }

    fn level() -> ClassicMap {
        ClassicMap {
            width: 500.0,
            height: 300.0,
            gravity: 0.0,
            heading: 0.0,
            start: rect(20.0, 125.0, 50.0, 50.0),
            finish: rect(425.0, 100.0, 50.0, 100.0),
            walls: vec![],
        }
    }

    #[test]
    fn finish_freezes_the_clock_until_reset() {
        let mut race = ClassicRace::new(level()).unwrap();
        for _ in 0..300 {
            race.step(Input {
                throttle: 1.0,
                ..Input::default()
            });
        }
        assert!(race.state.finished);
        assert!((60..300).contains(&race.state.tick));
        race.reset();
        assert_eq!(race.state.tick, 0);
        assert!(!race.state.finished);
        assert_eq!(race.state.x, 45.0);
    }

    #[test]
    fn gravity_and_thin_polygon_walls_affect_the_ship() {
        let mut map = level();
        map.gravity = 12.0;
        map.walls.push(rect(200.0, 0.0, 2.0, 300.0));
        let mut race = ClassicRace::new(map).unwrap();
        let mut hit_wall = false;
        for _ in 0..300 {
            race.step(Input {
                throttle: 1.0,
                ..Input::default()
            });
            hit_wall |= race.state.collision;
        }
        assert!(hit_wall);
        assert!(race.state.y > 150.0);
        assert!(race.state.x <= 193.0);
        assert!(!race.state.finished);
    }

    #[test]
    fn prediction_restore_round_trips_and_rejects_invalid_states_atomically() {
        let mut race = ClassicRace::new(level()).unwrap();
        for _ in 0..30 {
            race.step(Input {
                throttle: 1.0,
                ..Input::default()
            });
        }
        let mut json = serde_json::to_value(&race.state).unwrap();
        json["retired"] = serde_json::json!(false);
        let snapshot: ClassicState = serde_json::from_value(json).unwrap();
        race.reset();
        race.restore(snapshot.clone()).unwrap();
        assert_eq!(race.state, snapshot);

        let mut invalid = Vec::new();
        for position in [
            [f32::NAN, 150.0],
            [0.0, 150.0],
            [501.0, 150.0],
            [45.0, f32::INFINITY],
            [45.0, 301.0],
        ] {
            let mut state = snapshot.clone();
            [state.x, state.y] = position;
            invalid.push(state);
        }
        let mut state = snapshot.clone();
        state.radius += 1.0;
        invalid.push(state);
        let mut state = snapshot.clone();
        state.energy = 1.01;
        invalid.push(state);
        let mut state = snapshot.clone();
        state.angle = PI + 0.1;
        invalid.push(state);
        let mut state = snapshot.clone();
        state.vx = 1000.0;
        invalid.push(state);
        let mut state = snapshot.clone();
        state.finished = true;
        invalid.push(state);
        for state in invalid {
            assert!(race.restore(state).is_err());
            assert_eq!(race.state, snapshot);
        }
    }

    #[test]
    fn restore_accepts_real_states_on_every_original_course() {
        for course in [
            ClassicCourse::Starmap,
            ClassicCourse::Aga,
            ClassicCourse::Christchurch,
            ClassicCourse::Sydney,
            ClassicCourse::Swish,
        ] {
            let mut race = ClassicRace::new(course.map().unwrap()).unwrap();
            for tick in 0..1200 {
                race.step(Input {
                    turn: if tick % 400 < 200 { 0.6 } else { -0.7 },
                    throttle: 1.0,
                    boost: tick % 120 < 60,
                    reset: false,
                });
                race.restore(race.state.clone()).unwrap();
            }
        }
    }

    #[test]
    fn archived_course_routes_allow_a_full_race() {
        #[derive(Deserialize)]
        struct Routes {
            sydney: Vec<[f32; 2]>,
            swish: Vec<[f32; 2]>,
        }

        // These waypoints were measured against the original collision masks.
        let routes: Routes =
            serde_json::from_str(include_str!("../tests/fixtures/retreat-routes.json")).unwrap();
        for (course, route) in [
            (ClassicCourse::Sydney, routes.sydney),
            (ClassicCourse::Swish, routes.swish),
        ] {
            let mut race = ClassicRace::new(course.map().unwrap()).unwrap();
            for waypoint in route {
                for _ in 0..480 {
                    let state = &race.state;
                    let delta = Vec2::from(waypoint) - Vec2::new(state.x, state.y);
                    let distance = delta.length();
                    if state.finished || distance < 2.5 {
                        break;
                    }
                    let angle = (delta.angle() - state.angle + PI).rem_euclid(TAU) - PI;
                    let speed = Vec2::new(state.vx, state.vy).length();
                    // Slow before corners so a narrow channel is still navigable
                    // with the Classic hull, steering rate and braking model.
                    let target_speed = (distance * 2.5).min(175.0);
                    let throttle = if angle.abs() < 0.22 {
                        ((target_speed - speed) * 0.03).clamp(-1.0, 1.0)
                    } else {
                        -1.0
                    };
                    race.step(Input {
                        turn: (angle * 12.0).clamp(-1.0, 1.0),
                        throttle,
                        ..Input::default()
                    });
                    assert!(
                        !race.state.collision,
                        "{course:?} heading to {waypoint:?}: {:?}",
                        race.state
                    );
                }
                let position = Vec2::new(race.state.x, race.state.y);
                assert!(
                    race.state.finished || (position - Vec2::from(waypoint)).length() < 2.5,
                    "{course:?} could not reach {waypoint:?} from {position:?}"
                );
            }
            assert!(
                race.state.finished,
                "{course:?} never crossed the finish zone"
            );
        }
    }
}
