use spacerace_core::{Input, Order, Race, Ship, TICK_RATE, Track};

fn circuit() -> Track {
    Track {
        name: "Test Circuit".into(),
        theme: 0,
        width: 310.0,
        laps: 2,
        points: vec![
            [2050.0, 3050.0],
            [950.0, 3050.0],
            [500.0, 2300.0],
            [590.0, 1300.0],
            [1460.0, 650.0],
            [2290.0, 980.0],
            [3070.0, 570.0],
            [4000.0, 1060.0],
            [4200.0, 2040.0],
            [3710.0, 2870.0],
            [3110.0, 3070.0],
        ],
        boosts: vec![2, 5, 8],
        gates: vec![],
    }
}

#[test]
fn track_uses_a_closed_spline_and_rejects_invalid_geometry() {
    let mut track = circuit();
    track.validate().unwrap();
    let samples = track.sample();
    assert_eq!(samples.len(), track.points.len() * 24);
    let (segments, _) = samples.as_chunks::<24>();
    for (control, samples) in track.points.iter().zip(segments) {
        assert_eq!(samples[0], *control);
    }
    assert_ne!(samples.last(), samples.first());

    track.points.swap(1, 6);
    assert!(track.validate().unwrap_err().contains("cross"));

    let mut track = circuit();
    track.boosts.push(track.points.len());
    assert!(track.validate().is_err());

    let mut track = circuit();
    track.width = f32::NAN;
    assert!(track.validate().is_err());
}

#[test]
fn gates_are_optional_and_cannot_share_a_point_or_block_the_grid() {
    let track = circuit();
    let plain = serde_json::to_value(&track).unwrap();
    assert!(plain.get("gates").is_none());
    let decoded: Track = serde_json::from_value(plain).unwrap();
    assert!(decoded.gates.is_empty());

    for gates in [vec![0], vec![2], vec![3, 3], vec![track.points.len()]] {
        let mut invalid = track.clone();
        invalid.gates = gates;
        assert!(invalid.validate().is_err());
    }
    let mut near_grid = track;
    near_grid.points.insert(1, [1770.0, 3050.0]);
    near_grid.boosts = vec![3, 6, 9];
    near_grid.validate().unwrap();
    near_grid.gates = vec![1];
    assert!(near_grid.validate().unwrap_err().contains("grid"));
}

#[test]
fn gate_capsule_moves_from_its_fixed_rail_and_repeats_every_six_seconds() {
    let mut track = circuit();
    track.gates = vec![1, 4];
    let closed = track.sample_gates(307).unwrap();
    let extended = track.sample_gates(127).unwrap();
    assert_eq!(extended, track.sample_gates(127 + 6 * TICK_RATE).unwrap());
    let length = |a: [f32; 2], b: [f32; 2]| (a[0] - b[0]).hypot(a[1] - b[1]);
    assert_eq!(closed[0].a, extended[0].a);
    assert!((length(extended[0].a, extended[0].b) - track.width * 0.45).abs() < 0.001);
    assert!((length(closed[0].a, closed[0].b) - track.width * 0.07).abs() < 0.001);
    for gate in &extended {
        let point = gate.point;
        let previous = track.points[point - 1];
        let next = track.points[point + 1];
        let center = track.points[point];
        let side = (next[0] - previous[0]) * (gate.a[1] - center[1])
            - (next[1] - previous[1]) * (gate.a[0] - center[0]);
        assert_eq!(
            side.signum(),
            if point.is_multiple_of(2) { -1.0 } else { 1.0 }
        );
    }
    let mut race = Race::new(track, 1, 0).unwrap();
    for _ in 0..127 {
        race.step(&[]);
    }
    assert_eq!(race.gates(), extended);
}

#[test]
fn an_extended_gate_rebounds_a_ship_and_leaves_the_opposite_lane_open() {
    let mut track = circuit();
    track.gates = vec![1];
    let pose = track.sample_gates(127).unwrap()[0];
    let center = track.points[1];
    let forward = [
        track.points[2][0] - track.points[0][0],
        track.points[2][1] - track.points[0][1],
    ];
    let length = forward[0].hypot(forward[1]);
    let forward = [forward[0] / length, forward[1] / length];
    let right = [-forward[1], forward[0]];

    for (lane, should_bounce) in [(65.0, true), (-75.0, false)] {
        let mut race = Race::new(track.clone(), 1, 0).unwrap();
        race.tick = 126;
        let ship = &mut race.ships[0];
        ship.x = center[0] + right[0] * lane - forward[0] * (21.0 + pose.radius + 2.0);
        ship.y = center[1] + right[1] * lane - forward[1] * (21.0 + pose.radius + 2.0);
        ship.vx = forward[0] * 410.0;
        ship.vy = forward[1] * 410.0;
        ship.angle = forward[1].atan2(forward[0]);
        race.step(&[Input {
            throttle: 1.0,
            ..Input::default()
        }]);
        let ship = &race.ships[0];
        let pace = ship.vx * forward[0] + ship.vy * forward[1];
        if should_bounce {
            assert!(pace < 0.0, "The gate must rebound an approaching ship");
            assert!(ship.energy < 1.0);
        } else {
            assert!(pace > 370.0, "The opposite lane must remain open");
            assert_eq!(ship.energy, 1.0);
        }
    }
}

#[test]
fn a_full_grid_of_bots_completes_a_multi_lap_race() {
    let track = circuit();
    let laps = track.laps;
    let mut race = Race::new(track, 0, 8).unwrap();
    for _ in 0..(TICK_RATE * 70) {
        race.step(&[]);
        if race.finished() {
            break;
        }
    }

    let mut ships = race.ships.iter().collect::<Vec<_>>();
    ships.sort_by_key(|ship| ship.place);
    assert!(race.finished());
    assert!(ships[0].finished.unwrap() > TICK_RATE * 30);
    assert!(ships[0].finished < ships[7].finished);
    for (index, ship) in ships.iter().enumerate() {
        assert_eq!(ship.lap, laps);
        assert_eq!(ship.progress, 1.0);
        assert_eq!(ship.place, index as u8 + 1);
    }
    assert!(
        ships
            .windows(2)
            .all(|pair| pair[0].finished <= pair[1].finished)
    );
}

#[test]
fn agents_with_different_orders_complete_laps_alongside_bots() {
    let mut race = Race::new(circuit(), 2, 1).unwrap();
    let orders = [
        Order {
            pace: 1.0,
            lane: -0.8,
            boost: true,
            reset: false,
        },
        Order {
            pace: 0.72,
            lane: 0.9,
            ..Order::default()
        },
    ];
    for _ in 0..(TICK_RATE * 100) {
        race.step_orders(&orders);
        if race.finished() {
            break;
        }
    }
    assert!(race.finished());
    assert!(race.ships[0].finished < race.ships[1].finished);
    assert!(
        race.ships
            .iter()
            .all(|ship| ship.lap == 2 && ship.progress == 1.0)
    );
}

#[test]
fn extreme_lanes_and_a_mid_race_reset_can_recover_through_a_sharp_bend() {
    let track = Track {
        name: "Hairpin Test".into(),
        theme: 0,
        width: 440.0,
        laps: 1,
        points: vec![
            [5442.0, 3174.0],
            [4701.0, 4416.0],
            [4193.0, 5163.0],
            [2989.0, 3859.0],
            [1476.0, 4863.0],
            [1465.0, 4055.0],
            [1689.0, 2872.0],
            [2074.0, 2313.0],
            [2633.0, 2115.0],
            [2925.0, 1885.0],
            [3626.0, 1784.0],
            [4321.0, 2421.0],
        ],
        boosts: vec![],
        gates: vec![],
    };
    let mut race = Race::new(track, 2, 0).unwrap();
    let mut orders = [-1.0, 1.0].map(|lane| Order {
        pace: 1.0,
        lane,
        boost: true,
        reset: false,
    });
    let mut reset_used = false;
    for _ in 0..(TICK_RATE * 80) {
        orders[1].reset = !reset_used && race.ships[1].progress > 0.4;
        reset_used |= orders[1].reset;
        race.step_orders(&orders);
        if race.finished() {
            break;
        }
    }
    assert!(reset_used);
    assert!(race.finished());
}

#[test]
fn tactical_pace_zero_stops_and_sensors_report_track_geometry() {
    let mut track = circuit();
    track.boosts = vec![0];
    let mut race = Race::new(track, 1, 0).unwrap();
    let sensors = race.sensors();
    assert_eq!(sensors.len(), 1);
    assert!(sensors[0].offset.abs() < 0.001);
    assert!(sensors[0].heading.abs() < 0.001);
    assert_eq!(sensors[0].next_pad, Some(41.0));
    assert!(sensors[0].bends.iter().all(|bend| bend.is_finite()));

    let pace: Order = serde_json::from_str(r#"{"pace":1,"lane":0,"boost":false}"#).unwrap();
    assert!(!pace.reset);
    for _ in 0..TICK_RATE {
        race.step_orders(&[pace]);
    }
    assert!(race.ships[0].vx.hypot(race.ships[0].vy) > 200.0);
    for _ in 0..(TICK_RATE * 2) {
        race.step_orders(&[Order::default()]);
    }
    assert!(race.ships[0].vx.hypot(race.ships[0].vy) < 0.5);
}

#[test]
fn forward_and_reverse_through_the_start_cannot_finish_a_lap() {
    let mut track = circuit();
    track.laps = 1;
    let mut race = Race::new(track, 1, 0).unwrap();
    for _ in 0..4 {
        for _ in 0..70 {
            race.step(&[Input {
                throttle: 1.0,
                ..Input::default()
            }]);
        }
        for _ in 0..260 {
            race.step(&[Input {
                throttle: -1.0,
                ..Input::default()
            }]);
        }
    }

    let ship = &race.ships[0];
    assert_eq!(ship.lap, 1);
    assert_eq!(ship.finished, None);
    assert!(ship.progress < 0.08);
}

#[test]
fn reset_uses_the_checkpoint_without_advancing_a_ship_on_the_grid() {
    let mut race = Race::new(circuit(), 8, 0).unwrap();
    let initial_x = race.ships[7].x;
    let mut inputs = [Input::default(); 8];
    inputs[7].reset = true;
    for _ in 0..10 {
        race.step(&inputs);
    }

    let ship = &race.ships[7];
    assert!((ship.x - initial_x).abs() < 10.0);
    assert!((0.75..0.80).contains(&ship.energy));
    assert_eq!(ship.progress, 0.0);
}

#[test]
fn a_position_jump_cannot_skip_checkpoints() {
    let mut track = circuit();
    track.laps = 1;
    let control_points = track.points.clone();
    let mut race = Race::new(track, 1, 0).unwrap();
    for index in [4, 8, 10, 0, 1] {
        [race.ships[0].x, race.ships[0].y] = control_points[index];
        race.step(&[]);
    }
    assert!(race.ships[0].progress < 0.01);
    assert!(!race.finished());
}

#[test]
fn manual_boost_consumes_energy_and_pads_supply_an_extra_burst() {
    let mut track = circuit();
    track.boosts.clear();
    let mut manual = Race::new(track.clone(), 1, 0).unwrap();
    let mut baseline = Race::new(track.clone(), 1, 0).unwrap();
    track.boosts.push(0);
    let mut pad = Race::new(track, 1, 0).unwrap();
    let thrust = Input {
        throttle: 1.0,
        ..Input::default()
    };
    let boost = Input {
        boost: true,
        ..thrust
    };
    let mut pad_fired = false;
    for _ in 0..30 {
        baseline.step(&[thrust]);
        manual.step(&[boost]);
        pad.step(&[thrust]);
        pad_fired |= pad.ships[0].boosting;
    }

    let speed = |ship: &Ship| ship.vx.hypot(ship.vy);
    assert!(speed(&manual.ships[0]) > speed(&baseline.ships[0]) + 100.0);
    assert!(manual.ships[0].energy < 0.8);
    assert!(pad_fired);
    assert!(speed(&pad.ships[0]) > speed(&baseline.ships[0]) + 90.0);
    for _ in 0..TICK_RATE {
        manual.step(&[Input::default()]);
    }
    assert!(manual.ships[0].energy > 0.88);
}

#[test]
fn restoring_a_serialized_snapshot_resumes_the_same_simulation() {
    let track = circuit();
    let mut race = Race::new(track.clone(), 1, 3).unwrap();
    let mut prediction = Race::new(track, 1, 3).unwrap();
    let thrust = Input {
        throttle: 1.0,
        ..Input::default()
    };
    for _ in 0..360 {
        race.step(&[thrust]);
    }

    let snapshot = serde_json::to_string(&race.ships).unwrap();
    prediction
        .restore(race.tick, serde_json::from_str(&snapshot).unwrap())
        .unwrap();
    for tick in 0..360 {
        let input = Input {
            turn: if tick % 29 < 14 { -0.4 } else { 0.25 },
            boost: tick % 33 < 17,
            reset: tick % 47 < 12,
            ..thrust
        };
        race.step(&[input]);
        prediction.step(&[input]);
    }
    assert_eq!(prediction.tick, race.tick);
    assert_eq!(
        serde_json::to_string(&prediction.ships).unwrap(),
        serde_json::to_string(&race.ships).unwrap()
    );

    let invalid_snapshot = prediction
        .ships
        .iter()
        .cloned()
        .map(|mut ship| {
            ship.place = 1;
            ship
        })
        .collect();
    assert!(prediction.restore(0, invalid_snapshot).is_err());
    assert_eq!(prediction.tick, race.tick);
}

#[test]
fn missing_and_non_finite_inputs_are_safe() {
    assert!(Race::new(circuit(), usize::MAX, 1).is_err());
    assert!(Race::new(circuit(), 0, 0).is_err());
    let mut race = Race::new(circuit(), 1, 0).unwrap();
    let mut idle = race.clone();
    for _ in 0..TICK_RATE {
        race.step(&[Input {
            throttle: f32::INFINITY,
            turn: f32::NAN,
            ..Input::default()
        }]);
        idle.step(&[]);
    }
    assert_eq!(
        serde_json::to_string(&race.ships).unwrap(),
        serde_json::to_string(&idle.ships).unwrap()
    );
}

#[test]
fn a_retired_ship_preserves_its_grid_slot_but_cannot_block_a_driver() {
    let mut race = Race::new(circuit(), 2, 0).unwrap();
    let start = race.ships[0].clone();
    race.retire(0);
    assert_eq!(race.ships[0].place, 2);
    assert_eq!(race.ships[1].place, 1);
    race.ships[1].x = start.x;
    race.ships[1].y = start.y;
    race.step(&[
        Input {
            throttle: 1.0,
            ..Default::default()
        },
        Input::default(),
    ]);
    for s in &race.ships {
        assert_eq!((s.x, s.y), (start.x, start.y));
    }
    assert!(race.ships[0].retired);
    assert!(!race.finished());
    race.retire(1);
    assert!(race.finished());
}
