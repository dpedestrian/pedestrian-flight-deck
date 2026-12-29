//! Looks up a ship's cargo grids on FleetYards.net, for the cargo planner's fit estimate.
//!
//! Off by default: the deck calls this only when the player turned on the FleetYards lookup in
//! Settings. It sends a ship's class name and, if
//! that does not find the ship, up to three words of its name as a search, never anything about
//! the player, to one fixed host, and keeps only the holds.
//!
//! FleetYards' grid data comes from the game files, which the deck otherwise never uses; this
//! lookup is an opt-in exception. The API is public but undocumented, so a change on their side
//! makes the lookup fail with a message, and the planner falls back to boxes and totals.

use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::web;

const API: &str = "https://api.fleetyards.net/v1/models";
const USER_AGENT: &str = concat!("PedestrianFlightDeck/", env!("CARGO_PKG_VERSION"), " (cargo planner)");
const TIMEOUT: Duration = Duration::from_secs(20);
/// One ship is about 60 KB; a name search returns a few. More than this is not a ship.
const MAX_BYTES: u64 = 8 << 20;
/// Name searches to try when the class name does not give the ship's id straight away.
const MAX_SEARCHES: usize = 3;

/// A ship's cargo grids, as the window gets them.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ShipCargo {
    pub name: String,
    /// FleetYards' id for the ship. The window uses only `holds`; the name, id and total are kept
    /// so the answer keeps its shape.
    pub slug: String,
    pub scu: f64,
    pub holds: Vec<Hold>,
    /// FleetYards' docking size, "XS" to "XL", if it tells.
    pub dock: Option<&'static str>,
    /// The ends of the ship with a ramp or cargo door, "front" and "rear", as far as the names of its
    /// doors tell. Many are just "ramp".
    pub ramps: Vec<&'static str>,
}

/// One cargo grid. Its size is in 1.25 m cells: `x` and `y` across the floor, `z` up.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Hold {
    pub scu: f64,
    pub x: u32,
    pub y: u32,
    pub z: u32,
    /// The largest box it takes, in SCU (FleetYards' maxContainerSize). FleetYards' "limits" are
    /// not used: they disagree with maxContainerSize and the game (a 2 SCU maximum for the Cutlass
    /// main grid, a 32 SCU minimum for the Hull C, which takes smaller boxes too).
    pub max_box: u32,
    /// Where it is in the ship, or none if FleetYards does not say or it does not stand upright: the
    /// Hull C, for one, carries its boxes outside, on their sides.
    pub place: Option<HoldPlace>,
}

/// The middle of a cargo grid, in metres from the middle of the ship.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct HoldPlace {
    /// Negative is left.
    pub across: f64,
    /// Negative is towards the front.
    pub along: f64,
    pub height: f64,
    /// Whether the grid is a quarter turn round: its `x` is along the ship, and its `y` across.
    pub turned: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    name: String,
    slug: String,
    #[serde(default)]
    sc_identifier: Option<String>,
    #[serde(default)]
    cargo_holds: Vec<RawHold>,
    #[serde(default)]
    metrics: Metrics,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Metrics {
    dock_size: Option<String>,
    #[serde(default)]
    hull_doors: Vec<Door>,
}

#[derive(Deserialize)]
struct Door {
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawHold {
    capacity: f64,
    dimensions: Dimensions,
    #[serde(default)]
    max_container_size: Option<Size>,
    /// Across (right), up, along (to the rear), in metres.
    #[serde(default)]
    position: Option<Vec<f64>>,
    /// A quaternion: x, y, z, w.
    #[serde(default)]
    orientation: Option<Vec<f64>>,
}

#[derive(Deserialize)]
struct Dimensions {
    x: f64,
    y: f64,
    z: f64,
}

#[derive(Deserialize)]
struct Size {
    size: f64,
}

#[derive(Deserialize)]
struct Page {
    items: Vec<Model>,
}

const CELL_M: f64 = 1.25;

fn cells(metres: f64) -> u32 {
    (metres / CELL_M).round().max(0.0) as u32
}

fn hold_place(position: Option<&[f64]>, orientation: Option<&[f64]>) -> Option<HoldPlace> {
    let &[across, height, along] = position? else { return None };
    let &[x, y, z, w] = orientation? else { return None };
    // Where the grid's own up and across point once it is turned. Some are upside down, which is as good.
    let up = 1.0 - 2.0 * (x * x + z * z);
    let across_stays = 1.0 - 2.0 * (y * y + z * z);
    let across_to_along = 2.0 * (x * z - w * y);
    let straight = |part: f64| part.abs() > 0.99;
    let turned = straight(across_to_along);
    (straight(up) && (turned || straight(across_stays))).then_some(HoldPlace { across, along, height, turned })
}

/// The ends of the ship that the names of its doors give: "hardpoint_door_rear", "hardpoint_front_ramp".
/// Airlocks and lifts have words of their own and do not count.
fn ramps(doors: &[Door]) -> Vec<&'static str> {
    let at = |end: &str| {
        doors.iter().any(|door| {
            let name = door.name.to_ascii_lowercase();
            let words: Vec<&str> = name.split('_').collect();
            words.contains(&end)
                && (words.contains(&"ramp") || words.contains(&"door"))
                && !["airlock", "docking", "elevator", "lift", "interior", "inner"].iter().any(|w| words.contains(w))
        })
    };
    ["front", "rear"].into_iter().filter(|end| at(end)).collect()
}

fn ship_cargo(model: Model) -> ShipCargo {
    let holds: Vec<Hold> = model
        .cargo_holds
        .iter()
        .map(|h| Hold {
            scu: h.capacity,
            x: cells(h.dimensions.x),
            y: cells(h.dimensions.y),
            z: cells(h.dimensions.z),
            max_box: h.max_container_size.as_ref().map_or(32, |s| s.size.round() as u32),
            place: hold_place(h.position.as_deref(), h.orientation.as_deref()),
        })
        .collect();
    let dock = match model.metrics.dock_size.as_deref() {
        Some("extra_small") => Some("XS"),
        Some("small") => Some("S"),
        Some("medium") => Some("M"),
        Some("large") => Some("L"),
        Some("extra_large") => Some("XL"),
        _ => None,
    };
    ShipCargo { name: model.name, slug: model.slug, scu: holds.iter().map(|h| h.scu).sum(), holds, dock, ramps: ramps(&model.metrics.hull_doors) }
}

/// FleetYards' usual id for a class name: "DRAK_Cutlass_Black" is "drak-cutlass-black". Some
/// differ ("CRUS_Starlifter_C2" is "crus-c2-hercules"), so the id list decides.
fn guessed_slug(class_name: &str) -> String {
    class_name.to_ascii_lowercase().replace('_', "-")
}

/// Words of the ship's display name worth searching for, longest first, without the maker's
/// name: "Crusader C2 Hercules Starlifter" by "Crusader Industries" gives Starlifter, Hercules, C2.
fn search_words(display_name: &str, manufacturer: &str) -> Vec<String> {
    let maker: Vec<String> = manufacturer.split_whitespace().map(str::to_ascii_lowercase).collect();
    let mut words: Vec<String> = display_name
        .split_whitespace()
        .map(|w| w.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect::<String>())
        .filter(|w| w.len() >= 2 && !maker.contains(&w.to_ascii_lowercase()))
        .collect();
    words.sort_by_key(|w| std::cmp::Reverse(w.len())); // Stable: words of one length keep their order.
    words.truncate(MAX_SEARCHES);
    words
}

fn valid_class(class_name: &str) -> bool {
    !class_name.is_empty() && class_name.len() <= 80 && class_name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn get(agent: &ureq::Agent, url: &str) -> Result<Vec<u8>, String> {
    web::get(agent, url, USER_AGENT, MAX_BYTES)
}

/// FleetYards' ids, fetched once a run (about 5 KB).
static SLUGS: Mutex<Option<Vec<String>>> = Mutex::new(None);

fn slugs(agent: &ureq::Agent) -> Result<Vec<String>, String> {
    if let Some(known) = SLUGS.lock().map_err(|e| e.to_string())?.clone() {
        return Ok(known);
    }
    let list: Vec<String> = serde_json::from_slice(&get(agent, &format!("{API}/slugs"))?).map_err(|e| e.to_string())?;
    *SLUGS.lock().map_err(|e| e.to_string())? = Some(list.clone());
    Ok(list)
}

/// The search result for the ship: the one with its class name, or failing that (FleetYards' own
/// identifier can differ, as "rsi_aurora_gs_mr" for the Aurora MR) the only one whose name ends the
/// game's display name: "Aurora Mk I MR" for "RSI Aurora Mk I MR".
fn pick(items: Vec<Model>, wanted: &str, display_name: &str) -> Option<Model> {
    let display = format!(" {}", display_name.trim().to_ascii_lowercase());
    let mut by_name = Vec::new();
    for model in items {
        if model.sc_identifier.as_deref() == Some(wanted) {
            return Some(model);
        }
        if display.ends_with(&format!(" {}", model.name.trim().to_ascii_lowercase())) {
            by_name.push(model);
        }
    }
    (by_name.len() == 1).then(|| by_name.remove(0))
}

/// The cargo grids of the ship with this class name. Blocking: run it off the async runtime.
pub fn lookup(class_name: &str, display_name: &str, manufacturer: &str) -> Result<ShipCargo, String> {
    if !valid_class(class_name) {
        return Err("Not a ship's class name".into());
    }
    let agent = web::agent(TIMEOUT);
    let wanted = class_name.to_ascii_lowercase();
    let guess = guessed_slug(class_name);
    if slugs(&agent)?.contains(&guess) {
        let model: Model = serde_json::from_slice(&get(&agent, &format!("{API}/{guess}"))?).map_err(|e| e.to_string())?;
        return Ok(ship_cargo(model));
    }
    for word in search_words(display_name, manufacturer) {
        let page: Page = serde_json::from_slice(&get(&agent, &format!("{API}?q%5BnameCont%5D={word}&perPage=10"))?)
            .map_err(|e| e.to_string())?;
        if let Some(model) = pick(page.items, &wanted, display_name) {
            return Ok(ship_cargo(model));
        }
    }
    Err(format!("FleetYards.net has no ship for {display_name}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_holds_in_cells() {
        // Trimmed from FleetYards' answer for the Cutlass Black.
        let json = r#"{"name":"Cutlass Black","slug":"drak-cutlass-black","scIdentifier":"drak_cutlass_black","other":1,"metrics":{"dockSize":"small","size":"medium","hullDoors":[{"name":"hardpoint_door_right","health":1},{"name":"hardpoint_door_rear"}]},
            "cargoHolds":[
              {"limits":{"max":{"capacity":2},"min":{"capacity":1}},"capacity":40,"dimensions":{"x":5,"y":6.25,"z":2.5},
               "maxContainerSize":{"size":16,"dimensions":{"x":5,"y":2.5,"z":2.5}},"name":"hardpoint_cargogrid_main",
               "position":[0,-2,4.5],"orientation":[0,-1,0,0]},
              {"limits":{"min":{"capacity":32}},"capacity":6,"dimensions":{"x":1.25,"y":3.75,"z":2.5},"maxContainerSize":{"size":2}}]}"#;
        let ship = ship_cargo(serde_json::from_str(json).unwrap());
        assert_eq!(ship.slug, "drak-cutlass-black");
        assert_eq!(ship.scu, 46.0);
        assert_eq!(ship.dock, Some("S"));
        assert_eq!(ship.ramps, ["rear"]);
        assert_eq!(ship.holds[0], Hold { scu: 40.0, x: 4, y: 5, z: 2, max_box: 16, place: Some(HoldPlace { across: 0.0, along: 4.5, height: -2.0, turned: false }) });
        assert_eq!(ship.holds[1], Hold { scu: 6.0, x: 1, y: 3, z: 2, max_box: 2, place: None });
    }

    #[test]
    fn reads_ends_from_door_names() {
        let ends = |names: &[&str]| ramps(&names.iter().map(|n| Door { name: (*n).into() }).collect::<Vec<_>>());
        assert_eq!(ends(&["hardpoint_rear_ramp", "hardpoint_front_door_left", "hardpoint_front_ramp"]), ["front", "rear"]);
        assert!(ends(&["hardpoint_ramp", "hardpoint_door_rear_airlock", "hardpoint_front_lift", "door_FrontElevator"]).is_empty());
    }

    #[test]
    fn places_only_upright_holds() {
        let at = Some([1.0, 2.0, 3.0].as_slice());
        let turned = |q: [f64; 4]| hold_place(at, Some(&q)).map(|p| p.turned);
        let h = std::f64::consts::FRAC_1_SQRT_2;
        assert_eq!(turned([0.0, 0.0, 0.0, 1.0]), Some(false));
        assert_eq!(turned([0.0, -h, 0.0, h]), Some(true)); // The Caterpillar's modules.
        assert_eq!(turned([0.0, 0.0, 1.0, 0.0]), Some(false)); // The RAFT's, upside down.
        assert_eq!(turned([h, 0.0, 0.0, h]), None); // The Hull C's, on their sides.
        assert_eq!(turned([0.0, 0.0, 0.4, 0.92]), None); // The Hull B's, at an angle.
        assert_eq!(hold_place(None, Some(&[0.0, 0.0, 0.0, 1.0])), None);
        assert_eq!(hold_place(at, None), None);
    }

    /// Calls FleetYards.net: run by hand with `cargo test -- --ignored live_lookup`.
    #[test]
    #[ignore = "calls FleetYards.net"]
    fn live_lookup() {
        let cutlass = lookup("DRAK_Cutlass_Black", "Drake Cutlass Black", "Drake Interplanetary").unwrap();
        assert_eq!((cutlass.slug.as_str(), cutlass.scu), ("drak-cutlass-black", 46.0));
        // Their ids differ from the class names: found by a name search.
        let c2 = lookup("CRUS_Starlifter_C2", "Crusader C2 Hercules Starlifter", "Crusader Industries").unwrap();
        assert_eq!((c2.slug.as_str(), c2.dock), ("crus-c2-hercules", Some("L")));
        assert_eq!(c2.ramps, ["front", "rear"]);
        assert_eq!(cutlass.ramps, ["rear"]);
        let centaurus = lookup("RSI_Constellation_Mk5_Centaurus", "RSI Constellation Mk V Centaurus", "Roberts Space Industries").unwrap();
        assert_eq!(centaurus.holds[0].max_box, 32);
        // FleetYards calls it rsi_aurora_gs_mr: found by its name.
        let aurora = lookup("RSI_Aurora_MR", "RSI Aurora Mk I MR", "Roberts Space Industries").unwrap();
        assert_eq!(aurora.slug, "rsi-aurora-mk-i-mr");
        assert!(lookup("XXXX_Not_A_Ship", "Nothing", "").is_err());
    }

    #[test]
    fn picks_by_class_or_else_by_one_matching_name() {
        let model = |name: &str, id: &str| Model { name: name.into(), slug: name.into(), sc_identifier: Some(id.into()), cargo_holds: vec![], metrics: Metrics::default() };
        let items = || vec![model("Aurora Mk I LN", "rsi_aurora_gs_ln"), model("Aurora Mk I MR", "rsi_aurora_gs_mr")];
        assert_eq!(pick(items(), "rsi_aurora_gs_ln", "x").unwrap().name, "Aurora Mk I LN");
        assert_eq!(pick(items(), "rsi_aurora_mr", "RSI Aurora Mk I MR").unwrap().name, "Aurora Mk I MR");
        assert!(pick(items(), "rsi_aurora_mr", "RSI Aurora").is_none());
        // Two names that end the display name: no guess.
        let twins = vec![model("MR", "a"), model("Mk I MR", "b")];
        assert!(pick(twins, "c", "RSI Aurora Mk I MR").is_none());
    }

    #[test]
    fn finds_ids_and_search_words() {
        assert_eq!(guessed_slug("DRAK_Cutlass_Black"), "drak-cutlass-black");
        assert_eq!(search_words("Crusader C2 Hercules Starlifter", "Crusader Industries"), ["Starlifter", "Hercules", "C2"]);
        assert_eq!(search_words("RSI Constellation Mk V Centaurus", "Roberts Space Industries"), ["Constellation", "Centaurus", "RSI"]);
        assert!(valid_class("RSI_Constellation_Mk5_Centaurus"));
        assert!(!valid_class("../x") && !valid_class("a b") && !valid_class(""));
    }
}
