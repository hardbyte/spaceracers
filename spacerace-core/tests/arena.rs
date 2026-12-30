use spacerace_core::{Arena, ArenaControl, ArenaMap, ArenaNode, ArenaWall, Input, TICK_RATE};

fn arena_map() -> ArenaMap {
    ArenaMap {
        name: "Salvage test".into(),
        theme: 0,
        width: 10_000.0,
        height: 6000.0,
        seconds: 60,
        bases: [[800.0, 3000.0], [9200.0, 3000.0]],
        nodes: vec![
            ArenaNode {
                x: 3000.0,
                y: 1650.0,
                value: 3,
            },
            ArenaNode {
                x: 7000.0,
                y: 4350.0,
                value: 3,
            },
            ArenaNode {
                x: 5000.0,
                y: 3000.0,
                value: 5,
            },
        ],
        walls: vec![ArenaWall {
            a: [2350.0, 2110.0],
            b: [2350.0, 3670.0],
            radius: 160.0,
            travel: [380.0, 750.0],
            period: 10.0,
            phase: 0.0,
        }],
    }
}

#[test]
fn validation_uses_the_swept_capsule_and_rejects_invalid_motion() {
    let mut map = arena_map();
    map.walls = vec![ArenaWall {
        a: [4700.0, 3300.0],
        b: [4700.0, 3300.0],
        radius: 100.0,
        travel: [1100.0, 1100.0],
        period: 18.0,
        phase: 0.0,
    }];
    map.nodes[2].x = 4000.0;
    map.nodes[2].y = 3900.0;
    map.validate().unwrap();
    map.nodes[2].x = 4900.0;
    map.nodes[2].y = 3500.0;
    assert!(map.validate().unwrap_err().contains("signal"));
    map.nodes[2].x = 4000.0;
    map.nodes[2].y = 3900.0;
    map.walls[0].period = 4.0;
    assert!(map.validate().unwrap_err().contains("600 m/s"));
}

#[test]
fn moving_walls_follow_the_clock_and_push_stationary_ships() {
    let mut map = arena_map();
    map.walls = vec![ArenaWall {
        a: [5000.0, 2100.0],
        b: [5000.0, 2100.0],
        radius: 160.0,
        travel: [500.0, 0.0],
        period: 8.0,
        phase: 0.0,
    }];
    let mut arena = Arena::new(map).unwrap();
    arena.state.ships[0].x = 5260.0;
    arena.state.ships[0].y = 2100.0;
    let initial = arena.state.walls[0];
    for _ in 0..(2 * TICK_RATE) {
        arena.step(&[ArenaControl::Manual(Input::default()); 6]);
    }
    assert_eq!(initial.a, [5000.0, 2100.0]);
    let wall = arena.state.walls[0];
    assert_eq!(wall.a, [5500.0, 2100.0]);
    assert!(arena.state.ships[0].x >= wall.a[0] + 187.9);
}

#[test]
fn only_home_banks_a_core_and_reset_forfeits_the_next_pickup() {
    let map = arena_map();
    let mut arena = Arena::new(map.clone()).unwrap();
    let idle = ArenaControl::Manual(Input::default());
    let node = &map.nodes[0];
    [arena.state.ships[0].x, arena.state.ships[0].y] = [node.x, node.y];
    arena.step(&[idle; 6]);
    assert_eq!(arena.state.ships[0].cargo, 3);
    assert_eq!(arena.state.cooldowns[0], 14 * TICK_RATE as u16);

    [arena.state.ships[0].x, arena.state.ships[0].y] = map.bases[1];
    arena.step(&[idle; 6]);
    assert_eq!(arena.state.scores, [0, 0]);
    [arena.state.ships[0].x, arena.state.ships[0].y] = map.bases[0];
    arena.step(&[idle; 6]);
    assert_eq!(arena.state.scores, [3, 0]);
    assert_eq!(arena.state.ships[0].banked, 3);
    assert_eq!(arena.state.ships[0].cargo, 0);

    let node = &map.nodes[1];
    [arena.state.ships[0].x, arena.state.ships[0].y] = [node.x, node.y];
    arena.step(&[idle; 6]);
    assert_eq!(arena.state.ships[0].cargo, 3);
    arena.step(&[
        ArenaControl::Manual(Input {
            reset: true,
            ..Input::default()
        }),
        idle,
        idle,
        idle,
        idle,
        idle,
    ]);
    assert_eq!(arena.state.ships[0].cargo, 0);
    assert_eq!(arena.state.scores, [3, 0]);
}

#[test]
fn autopilot_can_bank_on_both_sides_and_snapshots_resume_at_the_same_tick() {
    let map = arena_map();
    let mut arena = Arena::new(map.clone()).unwrap();
    let mut prediction = Arena::new(map).unwrap();
    for _ in 0..(17 * TICK_RATE) {
        arena.step(&[]);
    }
    let snapshot = serde_json::to_string(&arena.state).unwrap();
    prediction
        .restore(serde_json::from_str(&snapshot).unwrap())
        .unwrap();
    for _ in 0..(4 * TICK_RATE) {
        arena.step(&[ArenaControl::Target {
            target: -1,
            boost: true,
        }]);
        prediction.step(&[ArenaControl::Target {
            target: -1,
            boost: true,
        }]);
    }
    assert_eq!(
        serde_json::to_value(&arena.state).unwrap(),
        serde_json::to_value(&prediction.state).unwrap()
    );
    while !arena.finished() {
        arena.step(&[]);
    }
    assert_eq!(arena.state.tick, 60 * TICK_RATE);
    assert!(
        arena.state.scores.into_iter().all(|score| score >= 6),
        "{:?}",
        arena.state.scores
    );
    arena.step(&[]);
    assert_eq!(arena.state.tick, 60 * TICK_RATE);
}

#[test]
fn ordered_pilot_can_go_around_a_long_capsule_and_bank_its_cargo() {
    let mut map = arena_map();
    map.nodes[0].x = 3800.0;
    map.nodes[0].y = 3000.0;
    map.walls[0] = ArenaWall {
        a: [2300.0, 1250.0],
        b: [2300.0, 4750.0],
        radius: 180.0,
        travel: [0.0, 300.0],
        period: 12.0,
        phase: 0.0,
    };
    let mut arena = Arena::new(map).unwrap();
    let mut controls = [ArenaControl::Manual(Input::default()); 6];
    controls[0] = ArenaControl::Target {
        target: 0,
        boost: true,
    };
    for _ in 0..(25 * TICK_RATE) {
        arena.step(&controls);
        if arena.state.ships[0].cargo > 0 {
            break;
        }
    }
    assert_eq!(arena.state.ships[0].cargo, 3);
    controls[0] = ArenaControl::Target {
        target: -1,
        boost: true,
    };
    for _ in 0..(25 * TICK_RATE) {
        arena.step(&controls);
        if arena.state.scores[0] > 0 {
            break;
        }
    }
    assert_eq!(arena.state.scores, [3, 0]);
}

#[test]
fn tactical_pilot_can_cross_a_narrow_edge_gap_and_return_with_a_core() {
    for [first, last] in [[400.0, 5850.0], [150.0, 5600.0]] {
        let mut map = arena_map();
        map.nodes = vec![
            ArenaNode {
                x: 7000.0,
                y: 3000.0,
                value: 3,
            },
            ArenaNode {
                x: 7100.0,
                y: 1700.0,
                value: 3,
            },
            ArenaNode {
                x: 7100.0,
                y: 4200.0,
                value: 3,
            },
        ];
        map.walls = vec![ArenaWall {
            a: [5000.0, first],
            b: [5000.0, last],
            radius: 150.0,
            travel: [0.0, 0.0],
            period: 12.0,
            phase: 0.0,
        }];
        let mut arena = Arena::new(map).unwrap();
        let mut controls = [ArenaControl::Manual(Input::default()); 6];
        let mut resumed: Option<Arena> = None;
        let mut carrying = false;
        while !arena.finished() && arena.state.scores[0] == 0 {
            carrying |= arena.state.ships[0].cargo > 0;
            controls[0] = ArenaControl::Target {
                target: if carrying { -1 } else { 0 },
                boost: true,
            };
            arena.step(&controls);
            if let Some(prediction) = &mut resumed {
                prediction.step(&controls);
            } else if arena.state.tick.is_multiple_of(5) {
                let snapshot = serde_json::to_value(&arena.state).unwrap();
                if snapshot["ships"][0]["route"]["narrow"] == true {
                    let mut prediction = arena.clone();
                    prediction
                        .restore(serde_json::from_value(snapshot).unwrap())
                        .unwrap();
                    resumed = Some(prediction);
                }
            }
        }
        assert_eq!(
            arena.state.scores,
            [3, 0],
            "Edge gap at wall ends {first:?}, {last:?}"
        );
        let resumed = resumed.expect("The route must use the narrow planner");
        assert_eq!(
            serde_json::to_value(&arena.state).unwrap(),
            serde_json::to_value(&resumed.state).unwrap()
        );
    }
}
