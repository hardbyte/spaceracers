use serde::{Deserialize, Serialize};
use std::str::FromStr;

use super::{ClassicMap, ClassicRace};

/// The checked-in Classic courses, shared by native and Wasm hosts.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ClassicCourse {
    Starmap,
    Aga,
    Christchurch,
    Sydney,
    Swish,
}

impl FromStr for ClassicCourse {
    type Err = String;

    fn from_str(id: &str) -> Result<Self, Self::Err> {
        match id {
            "starmap" => Ok(Self::Starmap),
            "aga" => Ok(Self::Aga),
            "christchurch" => Ok(Self::Christchurch),
            "sydney" => Ok(Self::Sydney),
            "swish" => Ok(Self::Swish),
            _ => Err("Unknown Classic course".into()),
        }
    }
}

impl ClassicCourse {
    pub fn name(self) -> &'static str {
        match self {
            Self::Starmap => "Starmap",
            Self::Aga => "Aga",
            Self::Christchurch => "Christchurch",
            Self::Sydney => "Sydney Harbour",
            Self::Swish => "Swish",
        }
    }

    pub fn map(self) -> Result<ClassicMap, String> {
        let map = embedded_map(self);
        ClassicRace::new(map.clone())?;
        Ok(map)
    }
}

// Only numeric geometry is linked into native/Wasm executables. XML parsing is
// a host build dependency; Cargo rebuilds this data when any original TMX changes.
include!(concat!(env!("OUT_DIR"), "/classic_maps.rs"));

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn original_courses_preserve_geometry_properties_and_artwork() {
        for (course, id, name, dimensions, gravity, heading, walls, start, finish) in [
            (
                ClassicCourse::Starmap,
                "starmap",
                "Starmap",
                [704.0, 512.0],
                12.0,
                -0.75,
                3,
                [34.6921_f64 as f32, 414.41_f64 as f32],
                [617.471_f64 as f32, 74.7549_f64 as f32],
            ),
            (
                ClassicCourse::Aga,
                "aga",
                "Aga",
                [2332.0, 1458.0],
                0.0,
                2.58,
                8,
                [1592.0, 720.0],
                [108.0, 1116.0],
            ),
            (
                ClassicCourse::Christchurch,
                "christchurch",
                "Christchurch",
                [1590.0, 793.0],
                0.0,
                -0.35,
                2,
                [125.846_f64 as f32, 299.983_f64 as f32],
                [1167.94_f64 as f32, 50.7491_f64 as f32],
            ),
            (
                ClassicCourse::Sydney,
                "sydney",
                "Sydney Harbour",
                [1499.0, 1429.0],
                0.0,
                -1.95,
                82,
                [640.0, 1333.0],
                [881.0, 354.0],
            ),
            (
                ClassicCourse::Swish,
                "swish",
                "Swish",
                [1500.0, 1078.0],
                0.0,
                -0.74,
                2,
                [114.0, 933.0],
                [1364.0, 174.0],
            ),
        ] {
            assert_eq!(id.parse::<ClassicCourse>().unwrap(), course);
            assert_eq!(
                serde_json::from_str::<ClassicCourse>(&format!("\"{id}\"")).unwrap(),
                course
            );
            assert_eq!(serde_json::to_string(&course).unwrap(), format!("\"{id}\""));
            assert_eq!(course.name(), name);
            let map = course.map().unwrap();
            assert_eq!([map.width, map.height], dimensions);
            assert_eq!(map.gravity, gravity);
            assert_eq!(map.heading, heading);
            assert_eq!(map.walls.len(), walls);
            assert_eq!(map.start[0], start);
            assert_eq!(map.finish[0], finish);
            ClassicRace::new(map).unwrap();
        }
    }

    #[test]
    fn coordinates_add_in_double_precision_before_conversion() {
        let map = ClassicCourse::Aga.map().unwrap();
        assert_eq!(
            map.walls[0][1],
            [(324.667_f64 + 44.6667) as f32, (605.333_f64 - 44.0) as f32]
        );
        let map = ClassicCourse::Christchurch.map().unwrap();
        assert_eq!(
            map.walls[0][1],
            [
                (2.34372_f64 + 280.343) as f32,
                (0.35659_f64 + 0.741743) as f32
            ]
        );
    }

    #[test]
    fn course_ids_are_exact_and_unknown_ids_are_rejected() {
        for id in [
            "",
            "Starmap",
            "AGA",
            " starmap",
            "aga ",
            "../starmap",
            "unknown",
        ] {
            assert!(id.parse::<ClassicCourse>().is_err());
            assert!(serde_json::from_str::<ClassicCourse>(&format!("\"{id}\"")).is_err());
        }
    }
}
