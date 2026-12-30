use axum::extract::ws::Utf8Bytes;
use serde::{Deserialize, Serialize};
use spacerace_core::{ArenaMap, ArenaState, Ship, Track};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Command {
    Create {
        player: PlayerProfile,
        track: Track,
        public: bool,
        bots: usize,
    },
    CreateArena {
        player: PlayerProfile,
        arena: ArenaMap,
        public: bool,
    },
    Join {
        player: PlayerProfile,
        code: String,
    },
    Start,
    Input {
        turn: f32,
        throttle: f32,
        boost: bool,
        reset: bool,
        target: Option<i32>,
    },
    Rematch,
    Leave,
    Ping {
        time: f64,
    },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PlayerProfile {
    pub name: String,
    pub skin: Skin,
}

impl PlayerProfile {
    pub fn validate(mut self) -> Result<Self, String> {
        let name = self.name.trim();
        if !(1..=20).contains(&name.chars().count()) || name.chars().any(char::is_control) {
            return Err(
                "Player names must be 1 to 20 characters without control characters".into(),
            );
        }
        self.name = name.to_owned();
        self.skin.validate()?;
        Ok(self)
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Skin {
    hull: u8,
    color: String,
    accent: String,
    pattern: u8,
}

impl Skin {
    fn validate(&self) -> Result<(), String> {
        fn valid_color(color: &str) -> bool {
            color.len() == 7
                && color.starts_with('#')
                && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        }

        if self.hull > 3 || self.pattern > 3 {
            return Err("Skin hull and pattern must be from 0 to 3".into());
        }
        if !valid_color(&self.color) || !valid_color(&self.accent) {
            return Err("Skin colors must be in #rrggbb format".into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LobbyPhase {
    Lobby,
    Countdown,
    Racing,
    Results,
}

#[derive(Serialize)]
pub(crate) struct LobbyPlayer<'a> {
    pub id: u32,
    pub name: &'a str,
    pub skin: &'a Skin,
    pub connected: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoomListing {
    pub code: String,
    pub track_name: String,
    pub players: usize,
    pub capacity: usize,
    pub bots: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arena: Option<bool>,
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Event<'a> {
    Lobby {
        code: &'a str,
        you: u32,
        host: u32,
        players: &'a [LobbyPlayer<'a>],
        #[serde(skip_serializing_if = "Option::is_none")]
        track: Option<&'a Track>,
        #[serde(skip_serializing_if = "Option::is_none")]
        arena: Option<&'a ArenaMap>,
        public: bool,
        bots: usize,
        phase: LobbyPhase,
    },
    Countdown {
        ms: u32,
    },
    State {
        tick: u32,
        ships: &'a [Ship],
        done: bool,
        remaining_ms: u32,
    },
    ArenaState {
        state: &'a ArenaState,
        done: bool,
    },
    Error {
        message: &'a str,
    },
    Left,
    Pong {
        time: f64,
    },
}

impl Event<'_> {
    pub fn encode(&self) -> Utf8Bytes {
        serde_json::to_string(self)
            .expect("server events are serializable")
            .into()
    }
}
