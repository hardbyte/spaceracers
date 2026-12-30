use std::{cmp::Reverse, collections::BinaryHeap, f32::consts::PI};

use serde::{Deserialize, Serialize};

use crate::{Input, TICK_RATE, vector::Vec2};

use super::{
    ArenaMap, ArenaShip, BANK_RANGE, BOOST_SPEED, CRUISE_SPEED, PICKUP_RANGE, SHIP_RADIUS,
    geometry, wrap,
};

const GRID_SPACING: f32 = 310.0;
const ROUTE_MARGIN: f32 = SHIP_RADIUS + 92.0;
const NARROW_SPACING: f32 = 135.0;
const NARROW_MARGIN: f32 = SHIP_RADIUS + 15.0;
const NARROW_SPEED: f32 = 305.0;
const WAYPOINTS: usize = 16;
const REPLAN_TICKS: u32 = 38;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub(super) struct Route {
    target: i32,
    next_plan: u32,
    points: Vec<[f32; 2]>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    narrow: bool,
}

impl Route {
    pub(super) fn valid(&self, map: &ArenaMap, tick: u32) -> bool {
        (-1..map.nodes.len() as i32).contains(&self.target)
            && self.next_plan <= tick + REPLAN_TICKS
            && self.points.len() <= WAYPOINTS
            && self
                .points
                .iter()
                .all(|&point| map.in_bounds(point.into(), SHIP_RADIUS))
    }
}

pub(super) fn guidance(
    map: &ArenaMap,
    ship: &mut ArenaShip,
    target: i32,
    slot: usize,
    tick: u32,
    allow_boost: bool,
) -> Input {
    let position = ship.position();
    let velocity = ship.velocity();
    let speed = velocity.length();
    let cruise = [CRUISE_SPEED, CRUISE_SPEED * 0.94, CRUISE_SPEED * 0.965][slot / 2];
    let goal = if target == -1 {
        home_position(map, slot)
    } else {
        map.nodes[target as usize].position()
    };
    let radius = if target == -1 {
        BANK_RANGE - 140.0
    } else {
        PICKUP_RANGE - 45.0
    };
    let distance = (goal - position).length();
    if distance < radius * 0.93 && speed < 45.0 {
        return Input::default();
    }

    let clock = tick as f32;
    if ship.route.target != target || tick >= ship.route.next_plan {
        ship.route.target = target;
        ship.route.next_plan = tick + REPLAN_TICKS - (slot as u32 * 3);
        (ship.route.points, ship.route.narrow) =
            find_path(map, position, goal, clock, ship.route.narrow);
    }
    let narrow = ship.route.narrow;
    let short_margin = if narrow {
        SHIP_RADIUS + 10.0
    } else {
        SHIP_RADIUS + 17.0
    };
    let waypoint_radius: f32 = if narrow { 57.0 } else { 130.0 };
    while ship.route.points.len() > 1
        && (position - Vec2::from(ship.route.points[0])).length_squared() < waypoint_radius.powi(2)
    {
        if narrow
            && !accessible(
                map,
                position,
                ship.route.points[1].into(),
                clock,
                NARROW_SPEED,
                short_margin,
            )
        {
            break;
        }
        ship.route.points.remove(0);
    }

    let waypoint = ship.route.points.first().copied().map(Vec2::from);
    let target_point = waypoint.unwrap_or(goal);
    let difference = target_point - position;
    let next_distance = difference.length();
    let direction = if next_distance > 0.001 {
        difference * next_distance.recip()
    } else {
        Vec2::from_angle(ship.angle)
    };
    let short_horizon = position + direction * next_distance.min(330.0 + speed * 0.42);
    let local_speed = if narrow { NARROW_SPEED } else { cruise }.max(speed);
    let route_open = waypoint.is_some()
        && accessible(
            map,
            position,
            short_horizon,
            clock,
            local_speed,
            short_margin,
        );
    let distance_from_target = if ship.route.points.len() > 1 {
        (next_distance - if narrow { 32.0 } else { 70.0 }).max(0.0)
    } else {
        (distance - radius * 0.78).max(0.0)
    };
    let braking_speed =
        (2.0 * 725.0 * distance_from_target)
            .sqrt()
            .min(if narrow { NARROW_SPEED } else { cruise });
    let (steering, limit) = if route_open {
        (direction, braking_speed)
    } else {
        let escape_margin = SHIP_RADIUS + if narrow { 24.0 } else { 64.0 };
        let escape = nearby_wall_escape(map, position, clock, escape_margin);
        if escape.length_squared() > 0.001 {
            (escape, 165.0)
        } else {
            let bypass = [0.60, -0.60, 1.14, -1.14, 1.67, -1.67]
                .into_iter()
                .map(|angle| Vec2::from_angle(direction.angle() + angle))
                .find(|&heading| {
                    accessible(
                        map,
                        position,
                        position + heading * 260.0,
                        clock,
                        330.0,
                        SHIP_RADIUS + 22.0,
                    )
                });
            (
                bypass.unwrap_or(direction),
                if bypass.is_some() { 185.0 } else { 0.0 },
            )
        }
    };

    let error = wrap(steering.angle() - ship.angle);
    let slip = if speed > 90.0 {
        wrap(velocity.angle() - ship.angle)
    } else {
        0.0
    };
    let turn = (error * 2.85 - slip * 0.32).clamp(-1.0, 1.0);
    let aligned = error.abs() < 0.12 && slip.abs() < 0.19;
    let boost = !narrow
        && allow_boost
        && route_open
        && aligned
        && ship.energy > 0.27
        && speed > 420.0
        && next_distance > 1350.0
        && braking_speed >= cruise
        && accessible(
            map,
            position,
            position + direction * 1150.0,
            clock,
            BOOST_SPEED,
            ROUTE_MARGIN + 24.0,
        );
    let requested_speed = if boost {
        BOOST_SPEED
    } else {
        limit * (1.0 - 0.76 * (error.abs() / (PI * 0.45)).min(1.0))
    };
    let throttle = if requested_speed < 8.0 && speed < 14.0 {
        0.0
    } else {
        (requested_speed * 0.00067 + (requested_speed - speed) / 136.0).clamp(-1.0, 1.0)
    };
    Input {
        turn,
        throttle,
        boost,
        reset: false,
    }
}

fn home_position(map: &ArenaMap, slot: usize) -> Vec2 {
    let crew = slot % 2;
    let base = Vec2::from(map.bases[crew]);
    let towards = Vec2::from(map.bases[1 - crew]) - base;
    let side = towards.right() * towards.length().recip();
    base + side * [0.0, 125.0, -125.0][slot / 2]
}

fn nearby_wall_escape(map: &ArenaMap, from: Vec2, clock: f32, margin: f32) -> Vec2 {
    let mut response = Vec2::ZERO;
    for wall in &map.walls {
        if !wall.can_reach(from, from, margin) {
            continue;
        }
        let pose = wall.at(clock);
        let closest = geometry::closest_on_segment(from, pose.a.into(), pose.b.into());
        let offset = from - closest;
        let distance = offset.length();
        let overlap = (wall.radius + margin - distance).max(0.0);
        if distance > 0.001 {
            response += offset * (overlap / distance);
        }
    }
    response
}

fn accessible(map: &ArenaMap, from: Vec2, to: Vec2, clock: f32, speed: f32, margin: f32) -> bool {
    if !map.in_bounds(to, SHIP_RADIUS) {
        return false;
    }
    for wall in &map.walls {
        if !wall.can_reach(from, to, margin) {
            continue;
        }
        let limit = (wall.radius + margin).powi(2);
        let clear_at = |tick| {
            let pose = wall.at(tick);
            geometry::segment_distance_squared(from, to, pose.a.into(), pose.b.into()) >= limit
        };
        if !wall.moving() {
            if !clear_at(clock) {
                return false;
            }
            continue;
        }
        // Test the approaches to the swept wall around their predicted encounter time.
        let a = Vec2::from(wall.a);
        let b = Vec2::from(wall.b);
        let nearest = geometry::closest_on_segment((a + b) * 0.5, from, to);
        let eta = (nearest - from).length() / speed * TICK_RATE as f32;
        let arrival = clock + eta;
        if !clear_at((arrival - 27.0).max(clock)) || !clear_at(arrival) || !clear_at(arrival + 27.0)
        {
            return false;
        }
    }
    true
}

fn find_path(
    map: &ArenaMap,
    from: Vec2,
    goal: Vec2,
    clock: f32,
    narrow: bool,
) -> (Vec<[f32; 2]>, bool) {
    if accessible(map, from, goal, clock, CRUISE_SPEED, ROUTE_MARGIN) {
        return (vec![goal.into()], false);
    }

    let (ordinary_path, reached) = grid_path(map, from, goal, clock, false);
    // Keep a complete conventional route. If the ship is just brushing a wall, let the usual
    // local avoidance recover it before searching for a different route.
    if !reached && (narrow || accessible(map, from, from, clock, CRUISE_SPEED, ROUTE_MARGIN)) {
        if accessible(map, from, goal, clock, NARROW_SPEED, NARROW_MARGIN) {
            return (vec![goal.into()], true);
        }
        let (close_path, reached) = grid_path(map, from, goal, clock, true);
        if reached {
            return (close_path, true);
        }
    }
    (ordinary_path, false)
}

fn grid_path(
    map: &ArenaMap,
    from: Vec2,
    goal: Vec2,
    clock: f32,
    narrow: bool,
) -> (Vec<[f32; 2]>, bool) {
    let spacing = if narrow { NARROW_SPACING } else { GRID_SPACING };
    let inset = if narrow {
        SHIP_RADIUS + 10.0
    } else {
        GRID_SPACING * 0.5
    };
    let margin = if narrow { NARROW_MARGIN } else { ROUTE_MARGIN };
    let speed = if narrow { NARROW_SPEED } else { CRUISE_SPEED };
    let cells = |extent: f32| {
        if narrow {
            ((extent - 2.0 * inset) / spacing).ceil() as usize + 1
        } else {
            (extent / spacing).ceil() as usize
        }
    };
    let columns = cells(map.width);
    let rows = cells(map.height);
    let grid_point = |index: usize| {
        let x = (index % columns) as f32 * spacing + inset;
        let y = (index / columns) as f32 * spacing + inset;
        // Include the far boundary row and column explicitly, even where the grid only partly fits.
        if narrow {
            Vec2::new(x.min(map.width - inset), y.min(map.height - inset))
        } else {
            Vec2::new(x, y)
        }
    };
    let cell_count = columns * rows;
    let mut queue = BinaryHeap::new();
    let mut distances = vec![f32::INFINITY; cell_count];
    let mut visited = vec![false; cell_count];
    let mut parent = vec![usize::MAX; cell_count];
    let from_x = (from.x / spacing) as usize;
    let from_y = (from.y / spacing) as usize;
    for x in from_x.saturating_sub(1)..=(from_x + 1).min(columns - 1) {
        for y in from_y.saturating_sub(1)..=(from_y + 1).min(rows - 1) {
            let index = y * columns + x;
            let point = grid_point(index);
            if accessible(map, from, point, clock, speed, margin) {
                let traveled = (point - from).length();
                distances[index] = traveled;
                queue.push(Reverse((
                    (traveled + (point - goal).length() * 1.12) as u32,
                    index,
                )));
            }
        }
    }

    let mut best = ((from - goal).length(), None);
    let search_limit = if narrow { 2200 } else { 460 };
    for _ in 0..search_limit {
        let Some(Reverse((_, index))) = queue.pop() else {
            break;
        };
        if visited[index] {
            continue;
        }
        visited[index] = true;
        let point = grid_point(index);
        let traveled = distances[index];
        let arrival = clock + traveled / speed * TICK_RATE as f32;
        let distance = (point - goal).length();
        if distance < best.0 {
            best = (distance, Some(index));
        }
        if accessible(map, point, goal, arrival, speed, margin) {
            return (
                route_from_parents(&parent, grid_point, index, Some(goal)),
                true,
            );
        }

        let x = index % columns;
        let y = index / columns;
        for next_x in x.saturating_sub(1)..=(x + 1).min(columns - 1) {
            for next_y in y.saturating_sub(1)..=(y + 1).min(rows - 1) {
                let next = next_y * columns + next_x;
                if visited[next] {
                    continue;
                }
                let next_point = grid_point(next);
                let cost = traveled + (point - next_point).length();
                if cost < distances[next]
                    && accessible(map, point, next_point, arrival, speed, margin)
                {
                    distances[next] = cost;
                    parent[next] = index;
                    queue.push(Reverse((
                        (cost + (next_point - goal).length() * 1.12) as u32,
                        next,
                    )));
                }
            }
        }
    }
    if let Some(index) = best.1 {
        (route_from_parents(&parent, grid_point, index, None), false)
    } else {
        (Vec::new(), false)
    }
}

fn route_from_parents(
    parent: &[usize],
    grid_point: impl Fn(usize) -> Vec2,
    mut index: usize,
    goal: Option<Vec2>,
) -> Vec<[f32; 2]> {
    let mut points: Vec<_> = goal.into_iter().map(<[f32; 2]>::from).collect();
    while index != usize::MAX {
        points.push(grid_point(index).into());
        index = parent[index];
    }
    points.reverse();
    points.truncate(WAYPOINTS);
    points
}
