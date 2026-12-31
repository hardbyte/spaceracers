//! Authoritative multiplayer rooms shared by the native server and browser relay.

mod classic;
mod protocol;

use std::{collections::BTreeMap, time::Duration};

use spacerace_core::{
    Arena, ArenaControl, ArenaMap, ClassicCourse, ClassicRace, Input, Race, Track,
};

use classic::ClassicGame;
pub use protocol::RoomListing;
use protocol::{Command, Event, LobbyPhase, LobbyPlayer, PlayerProfile};

const MAX_SHIPS: usize = 8;
const ARENA_SHIPS: usize = 6;
const MAX_ROOMS: usize = 128;
pub const MAX_CONNECTIONS: usize = 512;
pub const MESSAGE_LIMIT: usize = 32 * 1024;
pub const OUTBOUND_CAPACITY: usize = 32;
const COUNTDOWN: Duration = Duration::from_secs(3);
const RACE_LIMIT: Duration = Duration::from_secs(300);
const FINISH_GRACE: Duration = Duration::from_secs(20);
const INPUT_TIMEOUT: Duration = Duration::from_millis(750);
const SNAPSHOT_TICKS: u32 = 3;
const CODE_CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH: usize = 6;

type CommandResult = Result<(), String>;

/// A transport's outbound channel. Snapshots may be dropped under backpressure.
pub trait Peer: Clone {
    type Message: From<String> + Clone;

    fn send(&self, message: Self::Message);
    fn snapshot(&self, message: Self::Message);
}

pub struct Rooms<P> {
    rooms: BTreeMap<String, Room<P>>,
    connections: BTreeMap<u32, Connection<P>>,
    next_id: u32,
    now: Duration,
}

impl<P> Default for Rooms<P> {
    fn default() -> Self {
        Self {
            rooms: BTreeMap::new(),
            connections: BTreeMap::new(),
            next_id: 1,
            now: Duration::ZERO,
        }
    }
}

struct Connection<P> {
    id: u32,
    peer: P,
    room: Option<String>,
}

impl<P: Peer> Rooms<P> {
    /// Returns zero at capacity or when all connection IDs have been issued.
    /// IDs are never reused, so late packets cannot affect a different player.
    pub fn connect(&mut self, peer: P) -> u32 {
        if self.connections.len() >= MAX_CONNECTIONS || self.next_id == 0 {
            return 0;
        }
        let id = self.next_id;
        self.next_id = id.checked_add(1).unwrap_or(0);
        self.connections.insert(
            id,
            Connection {
                id,
                peer,
                room: None,
            },
        );
        id
    }

    pub fn rooms(&self) -> Vec<RoomListing> {
        self.rooms.values().filter_map(Room::listing).collect()
    }

    pub fn active(&self) -> bool {
        self.rooms
            .values()
            .any(|room| matches!(room.phase, Phase::Countdown { .. } | Phase::Racing { .. }))
    }

    /// Dispatch one JSON command and send any protocol error to its peer.
    pub fn message(&mut self, id: u32, text: &str, now: Duration, entropy: impl FnOnce() -> u32) {
        if !self.connections.contains_key(&id) {
            return;
        }
        let result = if text.len() > MESSAGE_LIMIT {
            Err("Command exceeds the message size limit".into())
        } else {
            match serde_json::from_str(text) {
                Ok(command) => self.command(id, command, now, entropy),
                Err(_) => Err("Invalid command or field value".into()),
            }
        };
        if let Err(message) = result {
            self.error(id, &message);
        }
    }

    pub fn error(&self, id: u32, message: &str) {
        if let Some(connection) = self.connections.get(&id) {
            connection.peer.send(error_message(message));
        }
    }

    fn command(
        &mut self,
        id: u32,
        command: Command,
        now: Duration,
        entropy: impl FnOnce() -> u32,
    ) -> CommandResult {
        let Some(connection) = self.connections.get_mut(&id) else {
            return Ok(());
        };
        self.now = self.now.max(now);
        let now = self.now;
        let rooms = &mut self.rooms;
        match command {
            Command::Create {
                player,
                track,
                public,
                bots,
            } => Self::create(
                rooms,
                connection,
                player,
                Course::Circuit { track, bots },
                public,
                entropy,
            )?,
            Command::CreateArena {
                player,
                arena,
                public,
            } => {
                Self::create(
                    rooms,
                    connection,
                    player,
                    Course::Arena(arena),
                    public,
                    entropy,
                )?;
            }
            Command::CreateClassic {
                player,
                classic,
                public,
            } => Self::create(
                rooms,
                connection,
                player,
                Course::Classic(classic),
                public,
                entropy,
            )?,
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
                Self::in_room(rooms, connection)?.start(id, now)?;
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
                Self::in_room(rooms, connection)?.input(
                    id,
                    Input {
                        turn,
                        throttle,
                        boost,
                        reset,
                    },
                    target,
                    now,
                )?;
            }
            Command::Rematch => {
                Self::in_room(rooms, connection)?.rematch(id)?;
            }
            Command::Leave => {
                Self::leave(rooms, connection);
                connection.peer.send(Event::Left.encode());
            }
            Command::Ping { time } => connection.peer.send(Event::Pong { time }.encode()),
        }
        Ok(())
    }

    fn create(
        rooms: &mut BTreeMap<String, Room<P>>,
        connection: &mut Connection<P>,
        player: PlayerProfile,
        course: Course,
        public: bool,
        entropy: impl FnOnce() -> u32,
    ) -> CommandResult {
        if connection.room.is_some() {
            return Err("Leave your current room first".into());
        }
        let player = player.validate()?;
        course.validate()?;
        if rooms.len() >= MAX_ROOMS {
            return Err("Room limit reached. Try again later".into());
        }
        let seed = entropy();
        let code = (0..=rooms.len() as u32)
            .map(|offset| {
                // An odd stride visits distinct 30-bit codes, even when the seed repeats.
                let value = seed.wrapping_add(offset.wrapping_mul(0x9e37_79b9));
                (0..CODE_LENGTH)
                    .map(|index| char::from(CODE_CHARS[((value >> (index * 5)) & 31) as usize]))
                    .collect::<String>()
            })
            .find(|candidate| !rooms.contains_key(candidate))
            .ok_or("Room limit reached. Try again later")?;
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

    fn in_room<'a>(
        rooms: &'a mut BTreeMap<String, Room<P>>,
        connection: &Connection<P>,
    ) -> Result<&'a mut Room<P>, String> {
        connection
            .room
            .as_ref()
            .and_then(|code| rooms.get_mut(code))
            .ok_or_else(|| "Join or create a room first".into())
    }

    fn leave(rooms: &mut BTreeMap<String, Room<P>>, connection: &mut Connection<P>) {
        let Some(code) = connection.room.take() else {
            return;
        };
        let Some(room) = rooms.get_mut(&code) else {
            return;
        };
        if !room.disconnect(connection.id) {
            rooms.remove(&code);
        }
    }

    pub fn disconnect(&mut self, id: u32) {
        if let Some(mut connection) = self.connections.remove(&id) {
            Self::leave(&mut self.rooms, &mut connection);
        }
    }

    /// Advance the simulation by one fixed tick using a monotonic elapsed time.
    pub fn advance(&mut self, now: Duration) {
        self.now = self.now.max(now);
        for room in self.rooms.values_mut() {
            room.advance(self.now);
        }
    }
}

pub fn error_message<T: From<String>>(message: &str) -> T {
    Event::Error { message }.encode()
}

struct Player<P> {
    id: u32,
    profile: PlayerProfile,
    peer: Option<P>,
    input: Option<(Duration, Controls)>,
}

#[derive(Clone, Copy, Default)]
struct Controls {
    manual: Input,
    target: Option<i32>,
}

impl<P: Peer> Player<P> {
    fn new(connection: &Connection<P>, profile: PlayerProfile) -> Self {
        Self {
            id: connection.id,
            profile,
            peer: Some(connection.peer.clone()),
            input: None,
        }
    }

    fn controls(&mut self, now: Duration) -> Controls {
        match self.input {
            Some((received, input)) if now.saturating_sub(received) < INPUT_TIMEOUT => input,
            _ => {
                self.input = None;
                Controls::default()
            }
        }
    }
}

struct Room<P> {
    code: String,
    course: Course,
    public: bool,
    host: u32,
    players: Vec<Player<P>>,
    phase: Phase,
}

enum Course {
    Circuit { track: Track, bots: usize },
    Arena(ArenaMap),
    Classic(ClassicCourse),
}

impl Course {
    fn validate(&self) -> CommandResult {
        match self {
            Self::Circuit { bots, .. } if *bots >= MAX_SHIPS => Err("Use at most 7 bots".into()),
            Self::Circuit { track, .. } => track.validate(),
            Self::Arena(map) => map.validate(),
            Self::Classic(_) => Ok(()),
        }
    }

    fn capacity(&self) -> usize {
        match self {
            Self::Circuit { bots, .. } => MAX_SHIPS - *bots,
            Self::Arena(_) => ARENA_SHIPS,
            Self::Classic(_) => MAX_SHIPS,
        }
    }

    fn bots(&self, players: usize) -> usize {
        match self {
            Self::Circuit { bots, .. } => *bots,
            Self::Arena(_) => ARENA_SHIPS - players,
            Self::Classic(_) => 0,
        }
    }

    fn name(&self) -> &str {
        match self {
            Self::Circuit { track, .. } => &track.name,
            Self::Arena(map) => &map.name,
            Self::Classic(course) => course.name(),
        }
    }

    fn start(&self, players: usize) -> Result<Game, String> {
        match self {
            Self::Circuit { track, bots } => Ok(Game::Circuit {
                race: Race::new(track.clone(), players, *bots)?,
                first_finish: None,
            }),
            Self::Arena(map) => Ok(Game::Arena(Box::new(Arena::new(map.clone())?))),
            Self::Classic(course) => Ok(Game::Classic {
                race: ClassicGame::new(ClassicRace::new(course.map()?)?, players),
                first_finish: None,
            }),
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
        until: Duration,
        announced_ms: u32,
    },
    Racing {
        game: Game,
        started: Duration,
    },
    Results,
}

enum Game {
    Circuit {
        race: Race,
        first_finish: Option<Duration>,
    },
    Classic {
        race: ClassicGame,
        first_finish: Option<Duration>,
    },
    Arena(Box<Arena>),
}

impl Game {
    fn broadcast_grid<P: Peer>(&self, players: &[Player<P>]) {
        match self {
            Self::Circuit { race, .. } => broadcast_state(players, race, RACE_LIMIT, false, true),
            Self::Classic { race, .. } => {
                broadcast_classic_state(players, race, RACE_LIMIT, false, true);
            }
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
        match self {
            Self::Circuit { race, .. } => race.retire(slot),
            Self::Classic { race, .. } => race.retire(slot),
            Self::Arena(_) => (),
        }
    }

    fn advance<P: Peer>(
        &mut self,
        players: &mut [Player<P>],
        started: Duration,
        now: Duration,
    ) -> bool {
        match self {
            Self::Circuit { race, first_finish } => {
                if now < race_deadline(started, *first_finish) {
                    let inputs = manual_inputs(players, now);
                    race.step(&inputs[..players.len()]);
                }
                if first_finish.is_none() && race.ships.iter().any(|ship| ship.finished.is_some()) {
                    *first_finish = Some(now);
                }
                let until = race_deadline(started, *first_finish);
                let done = now >= until || race.finished();
                if done || race.tick.is_multiple_of(SNAPSHOT_TICKS) {
                    broadcast_state(players, race, until.saturating_sub(now), done, done);
                }
                done
            }
            Self::Classic { race, first_finish } => {
                if now < race_deadline(started, *first_finish) {
                    let inputs = manual_inputs(players, now);
                    race.step(&inputs[..players.len()]);
                }
                if first_finish.is_none() && race.has_finisher() {
                    *first_finish = Some(now);
                }
                let until = race_deadline(started, *first_finish);
                let done = now >= until || race.finished();
                if done || race.tick.is_multiple_of(SNAPSHOT_TICKS) {
                    broadcast_classic_state(players, race, until.saturating_sub(now), done, done);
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

impl<P: Peer> Room<P> {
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
            classic: matches!(self.course, Course::Classic(_)).then_some(true),
        })
    }

    fn broadcast_lobby(&self) {
        let (track, arena, classic) = match &self.course {
            Course::Circuit { track, .. } => (Some(track), None, None),
            Course::Arena(arena) => (None, Some(arena), None),
            Course::Classic(classic) => (None, None, Some(*classic)),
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
                        classic,
                        public: self.public,
                        bots: self.course.bots(self.players.len()),
                        phase: self.phase.view(),
                    }
                    .encode(),
                );
            }
        }
    }

    fn start(&mut self, id: u32, now: Duration) -> CommandResult {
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
            until: now.saturating_add(COUNTDOWN),
            announced_ms,
        };
        self.broadcast_lobby();
        broadcast(&self.players, Event::Countdown { ms: announced_ms }, true);
        if let Phase::Countdown { game, .. } = &self.phase {
            game.broadcast_grid(&self.players);
        }
        Ok(())
    }

    fn input(
        &mut self,
        id: u32,
        manual: Input,
        target: Option<i32>,
        now: Duration,
    ) -> CommandResult {
        if let Some(target) = target {
            self.course.validate_target(target)?;
        }
        if matches!(self.phase, Phase::Countdown { .. } | Phase::Racing { .. })
            && let Some(player) = self.players.iter_mut().find(|player| player.id == id)
        {
            player.input = Some((now, Controls { manual, target }));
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

    fn advance(&mut self, now: Duration) {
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

fn race_deadline(started: Duration, first_finish: Option<Duration>) -> Duration {
    let race_end = started.saturating_add(RACE_LIMIT);
    match first_finish {
        Some(finished_at) => race_end.min(finished_at.saturating_add(FINISH_GRACE)),
        None => race_end,
    }
}

fn manual_inputs<P: Peer>(players: &mut [Player<P>], now: Duration) -> [Input; MAX_SHIPS] {
    let mut inputs = [Input::default(); MAX_SHIPS];
    for (slot, player) in inputs.iter_mut().zip(players) {
        *slot = player.controls(now).manual;
    }
    inputs
}

fn broadcast<P: Peer>(players: &[Player<P>], event: Event<'_>, reliable: bool) {
    let message: P::Message = event.encode();
    for peer in players.iter().filter_map(|player| player.peer.as_ref()) {
        if reliable {
            peer.send(message.clone());
        } else {
            peer.snapshot(message.clone());
        }
    }
}

fn broadcast_state<P: Peer>(
    players: &[Player<P>],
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

fn broadcast_classic_state<P: Peer>(
    players: &[Player<P>],
    race: &ClassicGame,
    remaining: Duration,
    done: bool,
    reliable: bool,
) {
    broadcast(
        players,
        Event::ClassicState {
            tick: race.tick,
            ships: &race.ships(),
            done,
            remaining_ms: if done { 0 } else { millis(remaining) },
        },
        reliable,
    );
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, collections::VecDeque, rc::Rc};

    use super::*;
    use serde_json::{Value, json};
    use spacerace_core::ClassicMap;

    #[derive(Clone, Default)]
    struct Inbox(Rc<RefCell<VecDeque<String>>>);

    impl Peer for Inbox {
        type Message = String;

        fn send(&self, message: String) {
            self.0.borrow_mut().push_back(message);
        }

        fn snapshot(&self, message: String) {
            self.send(message);
        }
    }

    impl Inbox {
        fn next(&self) -> Option<Value> {
            self.0
                .borrow_mut()
                .pop_front()
                .map(|message| serde_json::from_str(&message).unwrap())
        }

        fn clear(&self) {
            self.0.borrow_mut().clear();
        }
    }

    fn classic_player(name: &str) -> Value {
        json!({"name":name,"skin":{"hull":0,"color":"#221133","accent":"#aaccee","pattern":0}})
    }

    fn classic_room(classic: &str) -> Value {
        json!({"type":"createClassic","player":classic_player("Host"),"classic":classic,"public":true})
    }

    fn classic_fixture(finish_x: f32) -> ClassicRace {
        let rect =
            |x: f32, y: f32, w: f32, h: f32| vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
        ClassicRace::new(ClassicMap {
            width: 500.0,
            height: 300.0,
            gravity: 0.0,
            heading: 0.0,
            start: rect(20.0, 125.0, 50.0, 50.0),
            finish: rect(finish_x, 120.0, 30.0, 60.0),
            walls: vec![],
        })
        .unwrap()
    }

    #[test]
    fn every_original_classic_course_hosts_a_public_race() {
        for (id, name) in [
            ("starmap", "Starmap"),
            ("aga", "Aga"),
            ("christchurch", "Christchurch"),
            ("sydney", "Sydney Harbour"),
            ("swish", "Swish"),
        ] {
            let mut hub = Rooms::default();
            let inbox = Inbox::default();
            let host = hub.connect(inbox.clone());
            hub.message(
                host,
                &classic_room("unknown").to_string(),
                Duration::ZERO,
                || 0,
            );
            assert_eq!(inbox.next().unwrap()["type"], "error");
            hub.message(host, &classic_room(id).to_string(), Duration::ZERO, || 0);
            let lobby = inbox.next().unwrap();
            assert_eq!(lobby["type"], "lobby");
            assert_eq!(lobby["classic"], id);
            assert!(lobby.get("track").is_none());
            assert!(lobby.get("arena").is_none());
            assert_eq!(
                serde_json::to_value(hub.rooms()).unwrap(),
                json!([{"code":lobby["code"],"trackName":name,"players":1,"capacity":8,"bots":0,"classic":true}]),
            );

            hub.message(host, r#"{"type":"start"}"#, Duration::ZERO, || 0);
            assert_eq!(inbox.next().unwrap()["phase"], "countdown");
            assert_eq!(inbox.next().unwrap(), json!({"type":"countdown","ms":3000}));
            let grid = inbox.next().unwrap();
            assert_eq!(grid["type"], "classicState");
            assert_eq!(grid["remainingMs"], millis(RACE_LIMIT));
            assert_eq!(grid["tick"], 0);
            assert_eq!(grid["ships"][0]["retired"], false);
            assert_eq!(grid["ships"][0]["finished"], false);
            assert!(hub.rooms().is_empty());

            hub.advance(COUNTDOWN);
            inbox.clear();
            hub.advance(COUNTDOWN + RACE_LIMIT);
            let timeout = inbox.next().unwrap();
            assert_eq!(timeout["remainingMs"], 0);
            assert_eq!(timeout["tick"], 0);
            assert_eq!(timeout["done"], true);
            assert_eq!(inbox.next().unwrap()["phase"], "results");
        }
    }

    #[test]
    fn classic_ships_share_a_spawn_and_reset_once_per_press_without_losing_race_time() {
        let mut game = ClassicGame::new(classic_fixture(400.0), 2);
        let thrust = Input {
            throttle: 1.0,
            ..Input::default()
        };
        let reset = Input {
            reset: true,
            ..thrust
        };
        let spawn = game.ships()[0].state.x;
        assert_eq!(game.ships()[1].state.x, spawn);
        for _ in 0..15 {
            game.step(&[thrust, thrust]);
        }
        let ships = game.ships();
        assert!(ships[0].state.x > spawn);
        assert_eq!(ships[0].state.x, ships[1].state.x);
        assert_eq!(ships[0].state.y, ships[1].state.y);
        assert!(!ships[0].state.collision);
        assert!(!ships[1].state.collision);

        game.step(&[reset, thrust]);
        let ships = game.ships();
        assert_eq!(ships[0].state.x, spawn);
        assert_eq!(ships[0].state.tick, 16);
        assert_eq!(ships[1].state.tick, 16);
        assert!(ships[1].state.x > ships[0].state.x);
        game.step(&[reset, thrust]);
        assert!(game.ships()[0].state.x > spawn);
        game.step(&[thrust, thrust]);
        game.step(&[reset, thrust]);
        assert_eq!(game.ships()[0].state.x, spawn);
        assert_eq!(game.ships()[0].state.tick, 19);

        game.retire(1);
        let retired_at = game.ships()[1].state.x;
        game.step(&[thrust, thrust]);
        let ships = game.ships();
        assert!(ships[1].retired);
        assert_eq!(ships[1].state.x, retired_at);
        assert_eq!(ships[1].state.vx, 0.0);
        assert_eq!(ships[1].state.tick, 19);
    }

    #[test]
    fn classic_finish_sets_grace_deadline_and_survives_disconnect_and_rematch() {
        let mut hub = Rooms::default();
        let host_inbox = Inbox::default();
        let guest_inbox = Inbox::default();
        let host = hub.connect(host_inbox);
        let guest = hub.connect(guest_inbox.clone());
        hub.message(
            host,
            &classic_room("starmap").to_string(),
            Duration::ZERO,
            || 0,
        );
        let code = hub.rooms()[0].code.clone();
        let join = json!({"type":"join","player":classic_player("Guest"),"code":code});
        hub.message(guest, &join.to_string(), Duration::ZERO, || 0);
        hub.message(guest, r#"{"type":"start"}"#, Duration::ZERO, || 0);
        assert_eq!(guest_inbox.next().unwrap()["classic"], "starmap");
        assert_eq!(
            guest_inbox.next().unwrap()["message"],
            "Only the host can start the race"
        );
        hub.message(host, r#"{"type":"start"}"#, Duration::ZERO, || 0);
        hub.advance(COUNTDOWN);
        guest_inbox.clear();
        let Phase::Racing {
            game: Game::Classic { race, .. },
            ..
        } = &mut hub.rooms.get_mut(&code).unwrap().phase
        else {
            panic!("classic countdown did not finish");
        };
        *race = ClassicGame::new(classic_fixture(45.55), 2);

        hub.message(
            host,
            r#"{"type":"input","turn":0,"throttle":1,"boost":false,"reset":false}"#,
            COUNTDOWN,
            || 0,
        );
        for ms in [16, 32, 48] {
            hub.advance(COUNTDOWN + Duration::from_millis(ms));
        }
        let snapshot = guest_inbox.next().unwrap();
        assert_eq!(snapshot["tick"], 3);
        assert_eq!(snapshot["done"], false);
        assert_eq!(snapshot["remainingMs"], millis(FINISH_GRACE));
        assert_eq!(snapshot["ships"][0]["finished"], true);
        assert_eq!(snapshot["ships"][1]["finished"], false);

        hub.message(
            host,
            r#"{"type":"input","turn":0,"throttle":0,"boost":false,"reset":true}"#,
            hub.now,
            || 0,
        );
        hub.advance(COUNTDOWN + Duration::from_millis(64));
        hub.disconnect(host);
        let lobby = guest_inbox.next().unwrap();
        assert_eq!(lobby["host"], guest);
        assert_eq!(lobby["players"][0]["connected"], false);
        let deadline = COUNTDOWN + Duration::from_millis(48) + FINISH_GRACE;
        hub.advance(deadline);
        let results = guest_inbox.next().unwrap();
        assert_eq!(results["done"], true);
        assert_eq!(results["remainingMs"], 0);
        assert_eq!(results["ships"][0]["retired"], true);
        assert_eq!(results["ships"][0]["finished"], true);
        assert_eq!(results["ships"][0]["tick"], 3);
        assert_eq!(results["ships"][1]["tick"], 4);
        assert_eq!(guest_inbox.next().unwrap()["phase"], "results");

        hub.message(guest, r#"{"type":"rematch"}"#, deadline, || 0);
        let lobby = guest_inbox.next().unwrap();
        assert_eq!(lobby["classic"], "starmap");
        assert_eq!(lobby["players"].as_array().unwrap().len(), 1);
        assert_eq!(lobby["phase"], "lobby");
        hub.message(guest, r#"{"type":"start"}"#, deadline, || 0);
        let grid = std::iter::from_fn(|| guest_inbox.next())
            .find(|event| event["type"] == "classicState")
            .unwrap();
        assert_eq!(grid["ships"].as_array().unwrap().len(), 1);
        assert_eq!(grid["ships"][0]["finished"], false);
        assert_eq!(grid["ships"][0]["tick"], 0);
    }

    #[test]
    fn repeated_entropy_produces_distinct_codes_up_to_the_room_limit() {
        let mut hub = Rooms::default();
        let create = json!({
            "type":"create", "public":true, "bots":0,
            "player":{"name":"Pilot","skin":{"hull":0,"color":"#221133","accent":"#aaccee","pattern":0}},
            "track":{
                "name":"Circuit", "theme":1, "width":160, "laps":1,
                "points":[[1000,400],[1540,520],[1620,1070],[1100,1350],[510,1140],[470,650]],
                "boosts":[]
            }
        }).to_string();
        for _ in 0..MAX_ROOMS {
            let id = hub.connect(Inbox::default());
            hub.message(id, &create, Duration::ZERO, || 0);
        }
        let listings = hub.rooms();
        assert_eq!(listings.len(), MAX_ROOMS);
        assert!(listings.iter().any(|room| room.code == "AAAAAA"));
        assert!(
            listings
                .windows(2)
                .all(|rooms| rooms[0].code != rooms[1].code)
        );

        let mailbox = Inbox::default();
        let id = hub.connect(mailbox.clone());
        hub.message(id, &create, Duration::ZERO, || 0);
        assert_eq!(
            mailbox.next().unwrap()["message"],
            "Room limit reached. Try again later"
        );
    }

    #[test]
    fn first_finisher_shortens_deadline_and_host_can_reopen_room() {
        let mut hub = Rooms::default();
        let guest_messages = Inbox::default();
        let guest = hub.connect(guest_messages.clone());
        let host = hub.connect(Inbox::default());
        let player = json!({"name":"Pilot","skin":{"hull":0,"color":"#221133","accent":"#aaccee","pattern":0}});
        hub.command(
            host,
            serde_json::from_value(json!({
                "type":"create", "player":player, "public":true, "bots":1,
                "track": {
                    "name":"Deadline", "theme":1, "width":160, "laps":1,
                    "points":[[1000,400],[1540,520],[1620,1070],[1100,1350],[510,1140],[470,650]],
                    "boosts":[]
                }
            }))
            .unwrap(),
            Duration::ZERO,
            || 0,
        )
        .unwrap();
        let code = hub.rooms()[0].code.clone();
        hub.command(
            guest,
            serde_json::from_value(json!({"type":"join","player":player,"code":code})).unwrap(),
            Duration::ZERO,
            || 0,
        )
        .unwrap();
        hub.command(host, Command::Start, hub.now, || 0).unwrap();
        hub.disconnect(host);
        let start = COUNTDOWN;
        hub.advance(start);

        {
            let room = hub.rooms.get_mut(&code).unwrap();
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
        guest_messages.clear();
        let first_finish = start + Duration::from_millis(50);
        hub.advance(first_finish);
        let snapshot: Value = guest_messages.next().unwrap();
        assert_eq!(snapshot["tick"], 3);
        assert_eq!(snapshot["done"], false);
        assert_eq!(snapshot["remainingMs"], millis(FINISH_GRACE));

        hub.advance(first_finish + FINISH_GRACE);
        let results: Value = guest_messages.next().unwrap();
        assert_eq!(results["done"], true);
        assert_eq!(results["remainingMs"], 0);
        assert_eq!(results["ships"][1]["finished"], Value::Null);
        assert_eq!(results["ships"][2]["finished"], 2);
        let lobby: Value = guest_messages.next().unwrap();
        assert_eq!(lobby["phase"], "results");
        assert_eq!(lobby["host"], guest);
        assert!(hub.rooms().is_empty());

        hub.command(guest, Command::Rematch, hub.now, || 0).unwrap();
        let lobby: Value = guest_messages.next().unwrap();
        assert_eq!(lobby["phase"], "lobby");
        assert_eq!(lobby["players"].as_array().unwrap().len(), 1);
        assert_eq!(hub.rooms()[0].players, 1);
        assert_eq!(hub.rooms()[0].code, code);

        hub.command(guest, Command::Start, hub.now, || 0).unwrap();
        let next_start = first_finish + FINISH_GRACE + COUNTDOWN;
        hub.advance(next_start);
        guest_messages.clear();
        hub.advance(next_start + RACE_LIMIT);
        let results: Value = guest_messages.next().unwrap();
        assert_eq!(results["ships"].as_array().unwrap().len(), 2);
        assert_eq!(results["done"], true);
        assert_eq!(results["tick"], 0);
        assert_eq!(results["ships"][0]["finished"], Value::Null);
    }

    #[test]
    fn arena_results_publish_at_the_map_tick_limit_and_rematch_resets_state() {
        let mut hub = Rooms::default();
        let messages = Inbox::default();
        let host = hub.connect(messages.clone());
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
        hub.command(host, command, Duration::ZERO, || 0).unwrap();
        let code = hub.rooms()[0].code.clone();
        hub.command(host, Command::Start, hub.now, || 0).unwrap();
        let start = COUNTDOWN;
        hub.advance(start);
        messages.clear();

        let end_tick = 60 * spacerace_core::TICK_RATE;
        {
            let room = hub.rooms.get_mut(&code).unwrap();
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
        let state: Value = messages.next().unwrap();
        assert_eq!(state["type"], "arenaState");
        assert_eq!(state["state"]["tick"], end_tick);
        assert_eq!(state["state"]["scores"], json!([2, 1]));
        assert_eq!(state["done"], true);
        let lobby: Value = messages.next().unwrap();
        assert_eq!(lobby["phase"], "results");
        assert!(hub.rooms().is_empty());

        hub.command(host, Command::Rematch, hub.now, || 0).unwrap();
        assert_eq!(hub.rooms()[0].arena, Some(true));
        hub.command(host, Command::Start, hub.now, || 0).unwrap();
        let states = std::iter::from_fn(|| messages.next());
        let reset = states
            .filter(|message| message["type"] == "arenaState")
            .last()
            .unwrap();
        assert_eq!(reset["state"]["tick"], 0);
        assert_eq!(reset["state"]["scores"], json!([0, 0]));
        assert_eq!(reset["done"], false);
    }
}
