use std::{collections::BTreeMap, fmt::Write, fs, path::PathBuf};

use roxmltree::{Document, Node};

struct Map {
    width: f32,
    height: f32,
    gravity: f32,
    heading: f32,
    start: Vec<[f32; 2]>,
    finish: Vec<[f32; 2]>,
    walls: Vec<Vec<[f32; 2]>>,
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let root = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let mut code = String::from(
        "// Generated from the original TMX geometry by build.rs.
struct EmbeddedClassicMap {
    width: f32,
    height: f32,
    gravity: f32,
    heading: f32,
    start: &'static [[f32; 2]],
    finish: &'static [[f32; 2]],
    walls: &'static [&'static [[f32; 2]]],
}
",
    );
    let mut select = String::new();
    for (variant, id, heading, skin, ship) in [
        (
            "Starmap",
            "starmap",
            -0.75_f64,
            "testmap_skin.png",
            "spaceship.png",
        ),
        ("Aga", "aga", 2.58_f64, "aga.png", "ferris.png"),
        (
            "Christchurch",
            "christchurch",
            -0.35_f64,
            "christchurch.png",
            "jetboat.png",
        ),
        ("Sydney", "sydney", -1.95_f64, "sydney.svg", "spaceship.png"),
        (
            "Swish",
            "swish",
            -0.74_f64,
            "testmap_skin.png",
            "spaceship.png",
        ),
    ] {
        let relative = format!("../web/classic-assets/maps/{id}.tmx");
        println!("cargo:rerun-if-changed={relative}");
        let xml = fs::read_to_string(root.join(&relative))
            .unwrap_or_else(|error| panic!("Cannot read {relative}: {error}"));
        let map = parse(&xml, heading, skin, ship)
            .unwrap_or_else(|error| panic!("Invalid {relative}: {error}"));
        let static_name = id.to_ascii_uppercase();
        writeln!(
            code,
            "static {static_name}: EmbeddedClassicMap = EmbeddedClassicMap {{"
        )
        .unwrap();
        writeln!(select, "ClassicCourse::{variant} => &{static_name},").unwrap();
        for (name, value) in [
            ("width", map.width),
            ("height", map.height),
            ("gravity", map.gravity),
            ("heading", map.heading),
        ] {
            writeln!(code, "{name}: {},", float(value)).unwrap();
        }
        writeln!(
            code,
            "start: {},\nfinish: {},\nwalls: &[",
            polygon(&map.start),
            polygon(&map.finish)
        )
        .unwrap();
        for wall in &map.walls {
            writeln!(code, "{},", polygon(wall)).unwrap();
        }
        code.push_str("],\n};\n");
    }
    // Select the static geometry before allocating, so every course shares one
    // construction path instead of embedding its own Wasm initialization code.
    writeln!(
        code,
        "#[inline(never)]
fn embedded_map(course: ClassicCourse) -> ClassicMap {{
    let map = match course {{
        {select}
    }};
    ClassicMap {{
        width: map.width,
        height: map.height,
        gravity: map.gravity,
        heading: map.heading,
        start: map.start.to_vec(),
        finish: map.finish.to_vec(),
        walls: map.walls.iter().map(|polygon| polygon.to_vec()).collect(),
    }}
}}"
    )
    .unwrap();
    let output = PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("classic_maps.rs");
    fs::write(output, code).expect("write generated Classic map data");
}

// Emit exact bits rather than formatting decimal literals. The parser performs
// JS-compatible f64 arithmetic, and no second rounding happens in generated Rust.
fn float(value: f32) -> String {
    format!("f32::from_bits({})", value.to_bits())
}

fn polygon(points: &[[f32; 2]]) -> String {
    let points: Vec<_> = points
        .iter()
        .map(|point| format!("[{}, {}]", float(point[0]), float(point[1])))
        .collect();
    format!("&[{}]", points.join(","))
}

fn number(value: &str) -> Result<f64, String> {
    value
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
        .ok_or_else(|| "Classic map contains an invalid number".into())
}

fn attribute(node: Node<'_, '_>, name: &str) -> Result<f64, String> {
    number(node.attribute(name).unwrap_or("0"))
}

fn narrow(value: f64) -> Result<f32, String> {
    let value = value as f32;
    if value.is_finite() {
        Ok(value)
    } else {
        Err("Classic coordinate exceeds f32 range".into())
    }
}

fn parse(xml: &str, heading: f64, skin: &str, ship: &str) -> Result<Map, String> {
    let doc = Document::parse(xml).map_err(|error| format!("Invalid Classic XML: {error}"))?;
    let root = doc.root_element();
    if !root.has_tag_name("map") || root.attribute("orientation") != Some("orthogonal") {
        return Err("Invalid Classic map".into());
    }
    let properties: BTreeMap<_, _> = root
        .children()
        .filter(|node| node.has_tag_name("properties"))
        .flat_map(|node| {
            node.children()
                .filter(|child| child.has_tag_name("property"))
        })
        .filter_map(|node| Some((node.attribute("name")?, node.attribute("value")?)))
        .collect();
    if properties.get("skin") != Some(&skin) || properties.get("ship") != Some(&ship) {
        return Err("Invalid Classic artwork".into());
    }
    let mut start = None;
    let mut finish = None;
    let mut walls = Vec::new();
    let objects: Vec<_> = root
        .children()
        .filter(|node| node.has_tag_name("objectgroup"))
        .flat_map(|node| node.children().filter(|child| child.has_tag_name("object")))
        .collect();
    if objects.len() > 128 {
        return Err("Too many Classic map objects".into());
    }
    for object in objects {
        let Some(polygon) = object.children().find(|node| node.has_tag_name("polygon")) else {
            continue;
        };
        let x = attribute(object, "x")?;
        let y = attribute(object, "y")?;
        let points = polygon
            .attribute("points")
            .unwrap_or("")
            .split_whitespace()
            .map(|point| {
                let (dx, dy) = point.split_once(',').ok_or("Invalid Classic polygon")?;
                // Add offsets as doubles before narrowing, exactly like the original JS.
                Ok([narrow(x + number(dx)?)?, narrow(y + number(dy)?)?])
            })
            .collect::<Result<Vec<_>, String>>()?;
        let kind = object
            .attribute("class")
            .filter(|value| !value.is_empty())
            .or_else(|| object.attribute("type"));
        let zone = match kind {
            Some("start") => &mut start,
            Some("finish") => &mut finish,
            _ => {
                walls.push(points);
                continue;
            }
        };
        if zone.replace(points).is_some() {
            return Err("Multiple Classic start or finish zones".into());
        }
    }
    Ok(Map {
        width: narrow(attribute(root, "width")? * attribute(root, "tilewidth")?)?,
        height: narrow(attribute(root, "height")? * attribute(root, "tileheight")?)?,
        gravity: narrow(number(properties.get("gravity").copied().unwrap_or("0"))?)?,
        heading: narrow(heading)?,
        start: start.ok_or("Classic map needs a start zone")?,
        finish: finish.ok_or("Classic map needs a finish zone")?,
        walls,
    })
}
