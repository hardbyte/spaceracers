use serde::{Deserialize, Serialize};
use spacerace_core::{ArenaMap, ArenaState, ClassicCourse, ClassicState, Ship, Track};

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
    CreateClassic {
        player: PlayerProfile,
        classic: ClassicCourse,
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
    /// Eight rows of eight painted cells, encoded as exactly two hex digits per row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    insignia: Option<String>,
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
        if self.insignia.as_ref().is_some_and(|mask| {
            mask.len() != 16 || !mask.as_bytes().iter().all(u8::is_ascii_hexdigit)
        }) {
            return Err("Ship insignia must contain exactly 16 hex digits".into());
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
pub(crate) struct ClassicShipView<'a> {
    #[serde(flatten)]
    pub state: &'a ClassicState,
    pub retired: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomListing {
    pub code: String,
    pub track_name: String,
    pub players: usize,
    pub capacity: usize,
    pub bots: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arena: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub classic: Option<bool>,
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
        #[serde(skip_serializing_if = "Option::is_none")]
        classic: Option<ClassicCourse>,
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
    ClassicState {
        tick: u32,
        ships: &'a [ClassicShipView<'a>],
        done: bool,
        remaining_ms: u32,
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
    pub fn encode<T: From<String>>(&self) -> T {
        serde_json::to_string(self)
            .expect("room events are serializable")
            .into()
    }
}

#[cfg(test)]
mod tests {
    use super::Skin;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn only_compact_pixel_masks_can_be_part_of_a_skin() {
        let mut skin = json!({"color":"#abc123","accent":"#ffffff","pattern":2,"hull":0});
        let original: Skin = from_value(skin.clone()).unwrap();
        assert!(original.validate().is_ok());
        assert_eq!(to_value(&original).unwrap(), skin);
        skin["insignia"] = json!("183C7E1818181818");
        let marked: Skin = from_value(skin.clone()).unwrap();
        assert!(marked.validate().is_ok());
        assert_eq!(to_value(&marked).unwrap(), skin);
        for invalid in ["#234", "ffffffffffffffff0", "zzzzzzzzzzzzzzzz", "☀☀☀☀☀a"] {
            skin["insignia"] = json!(invalid);
            assert!(
                from_value::<Skin>(skin.clone())
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
    }
}
