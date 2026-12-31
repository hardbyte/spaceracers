//! Fixed-timestep race simulation shared by the server and the browser.

mod arena;
mod classic;
mod race;
mod track;
mod vector;

pub use arena::{
    Arena, ArenaControl, ArenaMap, ArenaNode, ArenaShip, ArenaState, ArenaWall, ArenaWallPosition,
};
pub use classic::{ClassicCourse, ClassicMap, ClassicRace, ClassicState};
pub use race::{Input, Order, Race, Sensors, Ship, TICK_RATE};
pub use track::{GatePose, Track};
