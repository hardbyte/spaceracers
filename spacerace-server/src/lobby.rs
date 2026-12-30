use std::{
    collections::BTreeMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};

use spacerace_core::{Arena, ArenaControl, ArenaMap, Input, Race, Track};
use tokio::{sync::Semaphore, time::Instant};

use crate::{
    protocol::{Command, Event, LobbyPhase, LobbyPlayer, PlayerProfile, RoomListing},
    socket::Peer,
};

const MAX_SHIPS: usize = 8;
const ARENA_SHIPS: usize = 6;
const MAX_ROOMS: usize = 128;
const MAX_CONNECTIONS: usize = 512;
const COUNTDOWN: Duration = Duration::from_secs(3);
const RACE_LIMIT: Duration = Duration::from_secs(300);
const FINISH_GRACE: Duration = Duration::from_secs(20);
const INPUT_TIMEOUT: Duration = Duration::from_millis(750);
const SNAPSHOT_TICKS: u32 = 3;
const CODE_CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH: usize = 6;

type CommandResult = Result<(), String>;

pub(crate) struct Hub {
    rooms: Mutex<BTreeMap<String, Room>>,
    next_id: AtomicU32,
    pub slots: Arc<Semaphore>,
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            rooms: Mutex::default(),
            next_id: AtomicU32::new(1),
            slots: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
        }
    }
}

pub(crate) struct Connection {
    id: u32,
    pub peer: Peer,
    room: Option<String>,
}

impl Connection {
    pub fn new(id: u32, peer: Peer) -> Self {
        Self {
            id,
            peer,
            room: None,
        }
    }
}

impl Hub {
    pub fn next_player_id(&self) -> u32 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    pub fn rooms(&self) -> Vec<RoomListing> {
        self.rooms
            .lock()
            .unwrap()
            .values()
            .filter_map(Room::listing)
            .collect()
    }

    pub fn command(&self, connection: &mut Connection, command: Command) -> CommandResult {
        match command {
            Command::Create {
                player,
                track,
                public,
                bots,
            } => self.create(connection, player, Course::Circuit { track, bots }, public)?,
            Command::CreateArena {
                player,
                arena,
                public,
            } => {
                self.create(connection, player, Course::Arena(arena), public)?;
            }
            Command::Join { player, code } => {
                if connection.room.is_some() {
                    return Err("Leave your current room first".into());
                }
                let player = player.validate()?;
                let code = code.trim().to_ascii_uppercase();
                if code.len() != CODE_LENGTH || !code.bytes().all(|byte| CODE_CHARS.contains(&byte))
                {
                    return Err("Enter a six-character room code".into());
                }
                let mut rooms = self.rooms.lock().unwrap();
                let room = rooms.get_mut(&code).ok_or("Room not found")?;
                if !matches!(room.phase, Phase::Lobby) {
                    return Err("This room already has a race in progress".into());
                }
                if room.players.len() >= room.course.capacity() {
                    return Err("This room is full".into());
                }
                room.players.push(Player::new(connection, player));
                connection.room = Some(code);
                room.broadcast_lobby();
            }
            Command::Start => {
                self.in_room(connection, |room, id| room.start(id))?;
            }
            Command::Input {
                turn,
                throttle,
                boost,
                reset,
                target,
            } => {
                if !(-1.0..=1.0).contains(&turn) || !(-1.0..=1.0).contains(&throttle) {
                    return Err("Turn and throttle must be between -1 and 1".into());
                }
                self.in_room(connection, |room, id| {
                    room.input(
                        id,
                        Input {
                            turn,
                            throttle,
                            boost,
                            reset,
                        },
                        target,
                    )
                })?;
            }
            Command::Rematch => {
                self.in_room(connection, |room, id| room.rematch(id))?;
            }
            Command::Leave => {
                self.leave(connection);
                connection.peer.send(Event::Left.encode());
            }
            Command::Ping { time } => connection.peer.send(Event::Pong { time }.encode()),
        }
        Ok(())
    }

    fn create(
        &self,
        connection: &mut Connection,
        player: PlayerProfile,
        course: Course,
        public: bool,
    ) -> CommandResult {
        if connection.room.is_some() {
            return Err("Leave your current room first".into());
        }
        let player = player.validate()?;
        course.validate()?;
        let mut rooms = self.rooms.lock().unwrap();
        if rooms.len() >= MAX_ROOMS {
            return Err("Room limit reached. Try again later".into());
        }
        let code = loop {
            let candidate: String = (0..CODE_LENGTH)
                .map(|_| char::from(CODE_CHARS[rand::random_range(0..CODE_CHARS.len())]))
                .collect();
            if !rooms.contains_key(&candidate) {
                break candidate;
            }
        };
        let room = Room {
            code: code.clone(),
            course,
            public,
            host: connection.id,
            players: vec![Player::new(connection, player)],
            phase: Phase::Lobby,
        };
        room.broadcast_lobby();
        rooms.insert(code.clone(), room);
        connection.room = Some(code);
        Ok(())
    }

    fn in_room(
        &self,
        connection: &Connection,
        command: impl FnOnce(&mut Room, u32) -> CommandResult,
    ) -> CommandResult {
        let mut rooms = self.rooms.lock().unwrap();
        let room = connection
            .room
            .as_ref()
            .and_then(|code| rooms.get_mut(code))
            .ok_or("Join or create a room first")?;
        command(room, connection.id)
    }

    pub fn leave(&self, connection: &mut Connection) {
        let Some(code) = connection.room.take() else {
            return;
        };
        let mut rooms = self.rooms.lock().unwrap();
        let Some(room) = rooms.get_mut(&code) else {
            return;
        };
        if !room.disconnect(connection.id) {
            rooms.remove(&code);
        }
    }

    pub fn advance(&self, now: Instant) {
        for room in self.rooms.lock().unwrap().values_mut() {
            room.advance(now);
        }
    }
}

struct Player {
    id: u32,
    profile: PlayerProfile,
    peer: Option<Peer>,
    input: Option<(Instant, Controls)>,
}

#[derive(Clone, Copy, Default)]
struct Controls {
    manual: Input,
    target: Option<i32>,
}

impl Player {
    fn new(connection: &Connection, profile: PlayerProfile) -> Self {
        Self {
            id: connection.id,
            profile,
            peer: Some(connection.peer.clone()),
            input: None,
        }
    }

    fn controls(&mut self, now: Instant) -> Controls {
        match self.input {
            Some((received, input)) if now.saturating_duration_since(received) < INPUT_TIMEOUT => {
                input
            }
            _ => {
                self.input = None;
                Controls::default()
            }
        }
    }
}

struct Room {
    code: String,
    course: Course,
    public: bool,
    host: u32,
    players: Vec<Player>,
    phase: Phase,
}

enum Course {
    Circuit { track: Track, bots: usize },
    Arena(ArenaMap),
}

impl Course {
    fn validate(&self) -> CommandResult {
        match self {
            Self::Circuit { bots, .. } if *bots >= MAX_SHIPS => Err("Use at most 7 bots".into()),
            Self::Circuit { track, .. } => track.validate(),
            Self::Arena(map) => map.validate(),
        }
    }

    fn capacity(&self) -> usize {
        match self {
            Self::Circuit { bots, .. } => MAX_SHIPS - *bots,
            Self::Arena(_) => ARENA_SHIPS,
        }
    }

    fn bots(&self, players: usize) -> usize {
        match self {
            Self::Circuit { bots, .. } => *bots,
            Self::Arena(_) => ARENA_SHIPS - players,
        }
    }

    fn name(&self) -> &str {
        match self {
            Self::Circuit { track, .. } => &track.name,
            Self::Arena(map) => &map.name,
        }
    }

    fn start(&self, players: usize) -> Result<Game, String> {
        match self {
            Self::Circuit { track, bots } => Ok(Game::Circuit {
                race: Race::new(track.clone(), players, *bots)?,
                first_finish: None,
            }),
            Self::Arena(map) => Ok(Game::Arena(Box::new(Arena::new(map.clone())?))),
        }
    }

    fn validate_target(&self, target: i32) -> CommandResult {
        let Self::Arena(map) = self else {
            return Err("Target controls are only available in salvage arenas".into());
        };
        if target == -1 || usize::try_from(target).is_ok_and(|index| index < map.nodes.len()) {
            Ok(())
        } else {
            Err("Select your home station or an existing signal".into())
        }
    }
}

enum Phase {
    Lobby,
    Countdown {
        game: Game,
        until: Instant,
        announced_ms: u32,
    },
    Racing {
        game: Game,
        started: Instant,
    },
    Results,
}

enum Game {
    Circuit {
        race: Race,
        first_finish: Option<Instant>,
    },
    Arena(Box<Arena>),
}

impl Game {
    fn broadcast_grid(&self, players: &[Player]) {
        match self {
            Self::Circuit { race, .. } => broadcast_state(players, race, RACE_LIMIT, false, true),
            Self::Arena(arena) => broadcast(
                players,
                Event::ArenaState {
                    state: &arena.state,
                    done: false,
                },
                true,
            ),
        }
    }

    fn disconnect(&mut self, slot: usize) {
        if let Self::Circuit { race, .. } = self {
            race.retire(slot);
        }
    }

    fn advance(&mut self, players: &mut [Player], started: Instant, now: Instant) -> bool {
        match self {
            Self::Circuit { race, first_finish } => {
                let mut until = started + RACE_LIMIT;
                if let Some(finished_at) = *first_finish {
                    until = until.min(finished_at + FINISH_GRACE);
                }
                if now < until {
                    let mut inputs = [Input::default(); MAX_SHIPS];
                    for (slot, player) in inputs.iter_mut().zip(players.iter_mut()) {
                        *slot = player.controls(now).manual;
                    }
                    race.step(&inputs[..players.len()]);
                }
                if first_finish.is_none() && race.ships.iter().any(|ship| ship.finished.is_some()) {
                    *first_finish = Some(now);
                    until = until.min(now + FINISH_GRACE);
                }
                let done = now >= until || race.finished();
                if done || race.tick.is_multiple_of(SNAPSHOT_TICKS) {
                    broadcast_state(
                        players,
                        race,
                        until.saturating_duration_since(now),
                        done,
                        done,
                    );
                }
                done
            }
            Self::Arena(arena) => {
                let controls: [ArenaControl; ARENA_SHIPS] = std::array::from_fn(|index| {
                    let Some(player) = players
                        .get_mut(index)
                        .filter(|player| player.peer.is_some())
                    else {
                        return ArenaControl::Bot;
                    };
                    let Controls { manual, target } = player.controls(now);
                    match target {
                        Some(target) => ArenaControl::Target {
                            target,
                            boost: manual.boost,
                        },
                        None => ArenaControl::Manual(manual),
                    }
                });
                arena.step(&controls);
                let done = arena.finished();
                if done || arena.state.tick.is_multiple_of(SNAPSHOT_TICKS) {
                    broadcast(
                        players,
                        Event::ArenaState {
                            state: &arena.state,
                            done,
                        },
                        done,
                    );
                }
                done
            }
        }
    }
}

impl Phase {
    fn view(&self) -> LobbyPhase {
        match self {
            Self::Lobby => LobbyPhase::Lobby,
            Self::Countdown { .. } => LobbyPhase::Countdown,
            Self::Racing { .. } => LobbyPhase::Racing,
            Self::Results => LobbyPhase::Results,
        }
    }
}

impl Room {
    fn listing(&self) -> Option<RoomListing> {
        let capacity = self.course.capacity();
        if !self.public || !matches!(self.phase, Phase::Lobby) || self.players.len() >= capacity {
            return None;
        }
        Some(RoomListing {
            code: self.code.clone(),
            track_name: self.course.name().to_owned(),
            players: self.players.len(),
            capacity,
            bots: self.course.bots(self.players.len()),
            arena: matches!(self.course, Course::Arena(_)).then_some(true),
        })
    }

    fn broadcast_lobby(&self) {
        let (track, arena) = match &self.course {
            Course::Circuit { track, .. } => (Some(track), None),
            Course::Arena(arena) => (None, Some(arena)),
        };
        let players: Vec<_> = self
            .players
            .iter()
            .map(|player| LobbyPlayer {
                id: player.id,
                name: &player.profile.name,
                skin: &player.profile.skin,
                connected: player.peer.is_some(),
            })
            .collect();
        for player in &self.players {
            if let Some(peer) = &player.peer {
                peer.send(
                    Event::Lobby {
                        code: &self.code,
                        you: player.id,
                        host: self.host,
                        players: &players,
                        track,
                        arena,
                        public: self.public,
                        bots: self.course.bots(self.players.len()),
                        phase: self.phase.view(),
                    }
                    .encode(),
                );
            }
        }
    }

    fn start(&mut self, id: u32) -> CommandResult {
        if self.host != id {
            return Err("Only the host can start the race".into());
        }
        if !matches!(self.phase, Phase::Lobby) {
            return Err("The race can only start from the lobby".into());
        }
        let game = self.course.start(self.players.len())?;
        let announced_ms = millis(COUNTDOWN);
        self.phase = Phase::Countdown {
            game,
            until: Instant::now() + COUNTDOWN,
            announced_ms,
        };
        self.broadcast_lobby();
        broadcast(&self.players, Event::Countdown { ms: announced_ms }, true);
        if let Phase::Countdown { game, .. } = &self.phase {
            game.broadcast_grid(&self.players);
        }
        Ok(())
    }

    fn input(&mut self, id: u32, manual: Input, target: Option<i32>) -> CommandResult {
        if let Some(target) = target {
            self.course.validate_target(target)?;
        }
        if matches!(self.phase, Phase::Countdown { .. } | Phase::Racing { .. })
            && let Some(player) = self.players.iter_mut().find(|player| player.id == id)
        {
            player.input = Some((Instant::now(), Controls { manual, target }));
        }
        Ok(())
    }

    fn rematch(&mut self, id: u32) -> CommandResult {
        if self.host != id {
            return Err("Only the host can open the rematch lobby".into());
        }
        if !matches!(self.phase, Phase::Results) {
            return Err("Wait for the current race to finish".into());
        }
        self.players.retain(|player| player.peer.is_some());
        for player in &mut self.players {
            player.input = None;
        }
        self.phase = Phase::Lobby;
        self.broadcast_lobby();
        Ok(())
    }

    fn disconnect(&mut self, id: u32) -> bool {
        if matches!(self.phase, Phase::Lobby) {
            self.players.retain(|player| player.id != id);
        } else if let Some((slot, player)) = self
            .players
            .iter_mut()
            .enumerate()
            .find(|(_, player)| player.id == id)
        {
            player.peer = None;
            player.input = None;
            if let Phase::Countdown { game, .. } | Phase::Racing { game, .. } = &mut self.phase {
                game.disconnect(slot);
            }
        }
        let Some(first_connected) = self.players.iter().find(|player| player.peer.is_some()) else {
            return false;
        };
        if self.host == id {
            self.host = first_connected.id;
        }
        self.broadcast_lobby();
        true
    }

    fn advance(&mut self, now: Instant) {
        match &mut self.phase {
            Phase::Lobby | Phase::Results => (),
            Phase::Countdown {
                until,
                announced_ms,
                ..
            } if now < *until => {
                let remaining = millis(*until - now).max(1).div_ceil(1000) * 1000;
                if remaining != *announced_ms {
                    *announced_ms = remaining;
                    broadcast(&self.players, Event::Countdown { ms: remaining }, true);
                }
            }
            Phase::Countdown { .. } => {
                let Phase::Countdown { game, .. } =
                    std::mem::replace(&mut self.phase, Phase::Results)
                else {
                    unreachable!("countdown phase matched above");
                };
                self.phase = Phase::Racing { game, started: now };
                self.broadcast_lobby();
                broadcast(&self.players, Event::Countdown { ms: 0 }, true);
            }
            Phase::Racing { game, started } => {
                if game.advance(&mut self.players, *started, now) {
                    self.phase = Phase::Results;
                    self.broadcast_lobby();
                }
            }
        }
    }
}

fn millis(duration: Duration) -> u32 {
    duration.as_millis() as u32
}

fn broadcast(players: &[Player], event: Event<'_>, reliable: bool) {
    let message = event.encode();
    for peer in players.iter().filter_map(|player| player.peer.as_ref()) {
        if reliable {
            peer.send(message.clone());
        } else {
            peer.snapshot(message.clone());
        }
    }
}

fn broadcast_state(
    players: &[Player],
    race: &Race,
    remaining: Duration,
    done: bool,
    reliable: bool,
) {
    broadcast(
        players,
        Event::State {
            tick: race.tick,
            ships: &race.ships,
            done,
            remaining_ms: if done { 0 } else { millis(remaining) },
        },
        reliable,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn first_finisher_shortens_deadline_and_host_can_reopen_room() {
        let hub = Hub::default();
        let (peer, mut guest_messages, _shutdown) = Peer::channel();
        let mut guest = Connection::new(hub.next_player_id(), peer);
        let (peer, _host_messages, _shutdown) = Peer::channel();
        let mut host = Connection::new(hub.next_player_id(), peer);
        let player = json!({"name":"Pilot","skin":{"hull":0,"color":"#221133","accent":"#aaccee","pattern":0}});
        hub.command(
            &mut host,
            serde_json::from_value(json!({
                "type":"create", "player":player, "public":true, "bots":1,
                "track": {
                    "name":"Deadline", "theme":1, "width":160, "laps":1,
                    "points":[[1000,400],[1540,520],[1620,1070],[1100,1350],[510,1140],[470,650]],
                    "boosts":[]
                }
            }))
            .unwrap(),
        )
        .unwrap();
        let code = host.room.clone().unwrap();
        hub.command(
            &mut guest,
            serde_json::from_value(json!({"type":"join","player":player,"code":code})).unwrap(),
        )
        .unwrap();
        hub.command(&mut host, Command::Start).unwrap();
        hub.leave(&mut host);
        let start = Instant::now() + COUNTDOWN;
        hub.advance(start);

        {
            let mut rooms = hub.rooms.lock().unwrap();
            let room = rooms.get_mut(&code).unwrap();
            let Phase::Racing {
                game: Game::Circuit { race, .. },
                started,
            } = &mut room.phase
            else {
                panic!("countdown did not finish")
            };
            assert_eq!(*started, start);
            race.tick = 2;
            race.ships[2].finished = Some(2);
        }
        while guest_messages.try_recv().is_ok() {}
        let first_finish = start + Duration::from_millis(50);
        hub.advance(first_finish);
        let snapshot: Value = serde_json::from_str(&guest_messages.try_recv().unwrap()).unwrap();
        assert_eq!(snapshot["tick"], 3);
        assert_eq!(snapshot["done"], false);
        assert_eq!(snapshot["remainingMs"], millis(FINISH_GRACE));

        hub.advance(first_finish + FINISH_GRACE);
        let results: Value = serde_json::from_str(&guest_messages.try_recv().unwrap()).unwrap();
        assert_eq!(results["done"], true);
        assert_eq!(results["remainingMs"], 0);
        assert_eq!(results["ships"][1]["finished"], Value::Null);
        assert_eq!(results["ships"][2]["finished"], 2);
        let lobby: Value = serde_json::from_str(&guest_messages.try_recv().unwrap()).unwrap();
        assert_eq!(lobby["phase"], "results");
        assert_eq!(lobby["host"], guest.id);
        assert!(hub.rooms().is_empty());

        hub.command(&mut guest, Command::Rematch).unwrap();
        let lobby: Value = serde_json::from_str(&guest_messages.try_recv().unwrap()).unwrap();
        assert_eq!(lobby["phase"], "lobby");
        assert_eq!(lobby["players"].as_array().unwrap().len(), 1);
        assert_eq!(hub.rooms()[0].players, 1);
        assert_eq!(hub.rooms()[0].code, code);

        hub.command(&mut guest, Command::Start).unwrap();
        let next_start = first_finish + FINISH_GRACE + COUNTDOWN;
        hub.advance(next_start);
        while guest_messages.try_recv().is_ok() {}
        hub.advance(next_start + RACE_LIMIT);
        let results: Value = serde_json::from_str(&guest_messages.try_recv().unwrap()).unwrap();
        assert_eq!(results["ships"].as_array().unwrap().len(), 2);
        assert_eq!(results["done"], true);
        assert_eq!(results["tick"], 0);
        assert_eq!(results["ships"][0]["finished"], Value::Null);
    }

    #[test]
    fn arena_results_publish_at_the_map_tick_limit_and_rematch_resets_state() {
        let hub = Hub::default();
        let (peer, mut messages, _shutdown) = Peer::channel();
        let mut host = Connection::new(hub.next_player_id(), peer);
        let command = serde_json::from_value(json!({
            "type":"createArena", "public":true,
            "player":{"name":"Pilot","skin":{"hull":0,"color":"#221133","accent":"#aaccee","pattern":0}},
            "arena":{
                "name":"Test Salvage", "theme":0, "width":10000, "height":6000, "seconds":60,
                "bases":[[800,3000],[9200,3000]],
                "nodes":[{"x":3000,"y":2000,"value":2},{"x":7000,"y":4000,"value":2},{"x":5000,"y":3000,"value":5}],
                "walls":[]
            }
        })).unwrap();
        hub.command(&mut host, command).unwrap();
        hub.command(&mut host, Command::Start).unwrap();
        let start = Instant::now() + COUNTDOWN;
        hub.advance(start);
        while messages.try_recv().is_ok() {}

        let end_tick = 60 * spacerace_core::TICK_RATE;
        {
            let mut rooms = hub.rooms.lock().unwrap();
            let room = rooms.get_mut(host.room.as_ref().unwrap()).unwrap();
            let Phase::Racing {
                game: Game::Arena(arena),
                ..
            } = &mut room.phase
            else {
                panic!("arena countdown did not finish")
            };
            arena.state.tick = end_tick - 1;
            arena.state.scores = [2, 1];
            arena.state.ships[0].banked = 2;
            arena.state.ships[1].banked = 1;
        }
        hub.advance(start + Duration::from_secs(60));
        let state: Value = serde_json::from_str(&messages.try_recv().unwrap()).unwrap();
        assert_eq!(state["type"], "arenaState");
        assert_eq!(state["state"]["tick"], end_tick);
        assert_eq!(state["state"]["scores"], json!([2, 1]));
        assert_eq!(state["done"], true);
        let lobby: Value = serde_json::from_str(&messages.try_recv().unwrap()).unwrap();
        assert_eq!(lobby["phase"], "results");
        assert!(hub.rooms().is_empty());

        hub.command(&mut host, Command::Rematch).unwrap();
        assert_eq!(hub.rooms()[0].arena, Some(true));
        hub.command(&mut host, Command::Start).unwrap();
        let states = std::iter::from_fn(|| messages.try_recv().ok())
            .map(|message| serde_json::from_str::<Value>(&message).unwrap());
        let reset = states
            .filter(|message| message["type"] == "arenaState")
            .last()
            .unwrap();
        assert_eq!(reset["state"]["tick"], 0);
        assert_eq!(reset["state"]["scores"], json!([0, 0]));
        assert_eq!(reset["done"], false);
    }
}
