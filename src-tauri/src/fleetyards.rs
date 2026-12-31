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
/// Requests for one ship, besides the id list: guessed ids and name searches together.
const MAX_REQUESTS: usize = 4;

/// Ships whose class name in the game is not FleetYards' `scIdentifier`, though it is the same ship
/// (checked by hand, December 2026): class name, FleetYards' identifier. The MPUV is not one of them:
/// "argo-mpuv" there is the MPUV-1T, a class of its own in the game, and not the MPUV Cargo, "ARGO_MPUV".
const KNOWN_IDS: [(&str, &str); 1] = [("aegs_idris_m", "aegs_idris_m_pu")];

/// Endings of class names that mark a version of a ship with the same cargo grids: rewards, special
/// paints and editions. "drak_cutlass_black_exec_stealth" is a Cutlass Black. FleetYards has few of
/// them. Checked against the wiki's SCU for all of them (December 2026). This is the only list: the window gets
/// the result as `base`. Never match by the start of a name instead: a Golem OX is not a Golem.
const VERSION_ENDINGS: [&str; 9] =
    ["btala", "civilian", "pirate", "expedition", "emerald", "stealth", "military", "shipshowdown", "plat"];
/// These are followed by a year: "_citizencon2018", "_bis2950".
const DATED_ENDINGS: [&str; 2] = ["citizencon", "bis"];
/// These come before one more word: "_collector_indust", "_exec_military".
const VERSION_MARKS: [&str; 2] = ["collector", "exec"];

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
    /// For a version of a ship, the class name of the ship it is a version of, in lower case.
    pub base: Option<String>,
    /// That ship's name, if all of this is its data because FleetYards does not have the version.
    pub grids_of: Option<String>,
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
    /// FleetYards' name for it, such as "hardpoint_cargogrid_top_front_left_upper", if it is short and plain.
    pub name: Option<String>,
    /// Where it is in the ship, or none if FleetYards does not say or it does not stand upright: the
    /// Hull C, for one, carries its boxes outside, on their sides.
    pub place: Option<HoldPlace>,
    /// Where it is and how it is turned, however that is, or none if FleetYards does not say.
    pub pose: Option<HoldPose>,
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

/// The middle of a grid, as in `HoldPlace`, and where its own `x`, `y` and up (`z`) point in the ship:
/// [across, height, along], each of length 1. Unlike `HoldPlace` it tells an upside-down grid from an upright one.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct HoldPose {
    pub across: f64,
    pub along: f64,
    pub height: f64,
    pub x: [f64; 3],
    pub y: [f64; 3],
    pub z: [f64; 3],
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
    #[serde(default)]
    name: Option<String>,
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
/// The longest name of a grid that is passed on. FleetYards' longest is 65 characters (December 2026).
const MAX_NAME: usize = 120;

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

/// The same for a grid turned any way. None if FleetYards does not say.
fn hold_pose(position: Option<&[f64]>, orientation: Option<&[f64]>) -> Option<HoldPose> {
    let &[across, height, along] = position? else { return None };
    let &[x, y, z, w] = orientation? else { return None };
    if (x * x + y * y + z * z + w * w - 1.0).abs() > 0.01 {
        return None; // Not a turn.
    }
    Some(HoldPose {
        across,
        along,
        height,
        x: [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + w * z), 2.0 * (x * z - w * y)],
        y: [2.0 * (x * z + w * y), 2.0 * (y * z - w * x), 1.0 - 2.0 * (x * x + y * y)],
        z: [2.0 * (x * y - w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + w * x)],
    })
}

/// A grid's name as the window gets it: the window only looks for words such as "left" in it.
fn hold_name(name: Option<&str>) -> Option<String> {
    let name = name?.to_ascii_lowercase();
    let plain = !name.is_empty() && name.len() <= MAX_NAME && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    plain.then_some(name)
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

/// The class name of the ship this is a version of, or none if it has no known ending. Lower case.
fn base_class(class: &str) -> Option<&str> {
    let (rest, last) = class.rsplit_once('_')?;
    let base = match rest.rsplit_once('_') {
        Some((base, mark)) if VERSION_MARKS.contains(&mark) => base,
        _ => {
            let word = last.trim_end_matches(|c: char| c.is_ascii_digit());
            let dated = word.len() < last.len() && DATED_ENDINGS.contains(&word);
            if !dated && !VERSION_ENDINGS.contains(&last) {
                return None;
            }
            rest
        }
    };
    base.contains('_').then_some(base) // A maker's name alone is not a ship.
}

/// Whether FleetYards' identifier is that of the ship with this class name (lower case).
fn same_ship(model: &Model, class: &str) -> bool {
    model.sc_identifier.as_deref().is_some_and(|id| {
        let id = id.to_ascii_lowercase();
        id == class || KNOWN_IDS.contains(&(class, id.as_str()))
    })
}

fn ship_cargo(model: Model, wanted: &str) -> ShipCargo {
    let base = base_class(wanted);
    let grids_of = base.filter(|b| !same_ship(&model, wanted) && same_ship(&model, b)).map(|_| model.name.clone());
    let holds: Vec<Hold> = model
        .cargo_holds
        .iter()
        .map(|h| Hold {
            scu: h.capacity,
            x: cells(h.dimensions.x),
            y: cells(h.dimensions.y),
            z: cells(h.dimensions.z),
            max_box: h.max_container_size.as_ref().map_or(32, |s| s.size.round() as u32),
            name: hold_name(h.name.as_deref()),
            place: hold_place(h.position.as_deref(), h.orientation.as_deref()),
            pose: hold_pose(h.position.as_deref(), h.orientation.as_deref()),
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
    ShipCargo {
        name: model.name,
        slug: model.slug,
        scu: holds.iter().map(|h| h.scu).sum(),
        holds,
        dock,
        ramps: ramps(&model.metrics.hull_doors),
        base: base.map(str::to_owned),
        grids_of,
    }
}

/// FleetYards' usual id for a class name: "DRAK_Cutlass_Black" is "drak-cutlass-black". Some
/// differ ("CRUS_Starlifter_C2" is "crus-c2-hercules"), so the id list decides.
fn guessed_slug(class_name: &str) -> String {
    class_name.to_ascii_lowercase().replace('_', "-")
}

/// Words of the ship's display name worth searching for, longest first, without the maker's
/// name: "Crusader C2 Hercules Starlifter" by "Crusader Industries" gives Starlifter, Hercules, C2.
/// Signs and letters with accents part a word, as FleetYards may write them differently: "San'tok.yāi"
/// gives San and tok.
fn search_words(display_name: &str, manufacturer: &str) -> Vec<String> {
    let maker: Vec<String> = manufacturer.split_whitespace().map(str::to_ascii_lowercase).collect();
    let mut words: Vec<String> = display_name
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
        .filter(|w| w.len() >= 2 && !maker.contains(&w.to_ascii_lowercase()))
        .map(str::to_owned)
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
    let display = format!(" {}", display_name.trim().to_lowercase());
    let mut by_name = Vec::new();
    for model in items {
        if same_ship(&model, wanted) {
            return Some(model);
        }
        if display.ends_with(&format!(" {}", model.name.trim().to_lowercase())) {
            by_name.push(model);
        }
    }
    (by_name.len() == 1).then(|| by_name.remove(0))
}

/// Finds the ship: by the id its class name gives, then by the id of the ship it is a version of, then by
/// name searches. `get` fetches a path below the API. A ship found by its id must also have the game's
/// class name, so that a wrong one is never taken.
fn find(
    class_name: &str,
    display_name: &str,
    manufacturer: &str,
    ids: &[String],
    get: &mut dyn FnMut(&str) -> Result<Vec<u8>, String>,
) -> Result<ShipCargo, String> {
    let wanted = class_name.to_ascii_lowercase();
    let base = base_class(&wanted);
    let mut asked = 0;
    for class in [Some(wanted.as_str()), base].into_iter().flatten() {
        let guess = guessed_slug(class);
        if ids.contains(&guess) {
            asked += 1;
            let model: Model = serde_json::from_slice(&get(&format!("/{guess}"))?).map_err(|e| e.to_string())?;
            if same_ship(&model, class) {
                return Ok(ship_cargo(model, &wanted));
            }
        }
    }
    // The version itself goes before the ship it is a version of, whichever search gives it.
    let mut of_base = None;
    for word in search_words(display_name, manufacturer).iter().take(MAX_REQUESTS - asked) {
        let page: Page = serde_json::from_slice(&get(&format!("?q%5BnameCont%5D={word}&perPage=10"))?).map_err(|e| e.to_string())?;
        let (bases, others): (Vec<Model>, Vec<Model>) = page.items.into_iter().partition(|m| base.is_some_and(|b| same_ship(m, b)));
        if let Some(model) = pick(others, &wanted, display_name) {
            return Ok(ship_cargo(model, &wanted));
        }
        of_base = of_base.or(bases.into_iter().next());
    }
    of_base.map(|model| ship_cargo(model, &wanted)).ok_or_else(|| format!("FleetYards.net has no ship for {display_name}"))
}

/// The cargo grids of the ship with this class name. Blocking: run it off the async runtime.
pub fn lookup(class_name: &str, display_name: &str, manufacturer: &str) -> Result<ShipCargo, String> {
    if !valid_class(class_name) {
        return Err("Not a ship's class name".into());
    }
    let agent = web::agent(TIMEOUT);
    let ids = slugs(&agent)?;
    find(class_name, display_name, manufacturer, &ids, &mut |path| get(&agent, &format!("{API}{path}")))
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
        let ship = ship_cargo(serde_json::from_str(json).unwrap(), "drak_cutlass_black");
        assert_eq!((ship.base.as_deref(), ship.grids_of.as_deref()), (None, None));
        assert_eq!(ship.slug, "drak-cutlass-black");
        assert_eq!(ship.scu, 46.0);
        assert_eq!(ship.dock, Some("S"));
        assert_eq!(ship.ramps, ["rear"]);
        assert_eq!(ship.holds[0], Hold { scu: 40.0, x: 4, y: 5, z: 2, max_box: 16, name: Some("hardpoint_cargogrid_main".into()), place: Some(HoldPlace { across: 0.0, along: 4.5, height: -2.0, turned: false }),
            pose: Some(HoldPose { across: 0.0, along: 4.5, height: -2.0, x: [-1.0, 0.0, 0.0], y: [0.0, 0.0, -1.0], z: [0.0, 1.0, 0.0] }) });
        assert_eq!(ship.holds[1], Hold { scu: 6.0, x: 1, y: 3, z: 2, max_box: 2, name: None, place: None, pose: None });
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

    #[test]
    fn tells_how_holds_are_turned() {
        let at = Some([1.0, 2.0, 3.0].as_slice());
        let h = std::f64::consts::FRAC_1_SQRT_2;
        assert_eq!(hold_pose(None, Some(&[h, 0.0, 0.0, h])), None);
        assert_eq!(hold_pose(at, Some(&[0.0, 0.0, 0.0, 0.0])), None);
        let near = |a: [f64; 3], b: [f64; 3]| a.iter().zip(b).all(|(p, q)| (p - q).abs() < 1e-9);
        let up = |q: [f64; 4]| hold_pose(at, Some(&q)).unwrap().z;
        assert!(near(up([0.0, 0.0, 0.0, 1.0]), [0.0, 1.0, 0.0]) && near(up([0.0, 0.0, 1.0, 0.0]), [0.0, -1.0, 0.0])); // Upright, and upside down.
        // A quarter turn about the axis across the ship: up is to the rear.
        let pose = hold_pose(at, Some(&[h, 0.0, 0.0, h])).unwrap();
        assert_eq!((pose.across, pose.height, pose.along), (1.0, 2.0, 3.0));
        assert!(near(pose.x, [1.0, 0.0, 0.0]) && near(pose.y, [0.0, -1.0, 0.0]) && near(pose.z, [0.0, 0.0, 1.0]));
        // About the ship's length: up is to the left.
        let pose = hold_pose(at, Some(&[0.0, 0.0, h, h])).unwrap();
        assert!(near(pose.x, [0.0, 1.0, 0.0]) && near(pose.y, [0.0, 0.0, 1.0]) && near(pose.z, [-1.0, 0.0, 0.0]));
    }

    #[test]
    fn passes_on_plain_names_only() {
        assert_eq!(hold_name(Some("hardpoint_Cargo-grid_01")).as_deref(), Some("hardpoint_cargo-grid_01"));
        for name in ["", "cargo grid", "<b>", "lädt", "a".repeat(MAX_NAME + 1).as_str()] {
            assert_eq!(hold_name(Some(name)), None, "{name}");
        }
        assert_eq!(hold_name(None), None);
    }

    #[test]
    fn knows_versions_by_their_ending_only() {
        for (class, base) in [
            ("drak_cutlass_black_exec_stealth", "drak_cutlass_black"),
            ("argo_raft_collector_indust", "argo_raft"),
            ("drak_golem_ox_collector_indust", "drak_golem_ox"),
            ("anvl_carrack_expedition", "anvl_carrack"),
            ("rsi_constellation_taurus_gs_military", "rsi_constellation_taurus_gs"),
            ("cnou_mustang_alpha_citizencon2018", "cnou_mustang_alpha"),
            ("aegs_eclipse_bis2950", "aegs_eclipse"),
            ("argo_mole_btala", "argo_mole"),
        ] {
            assert_eq!(base_class(class), Some(base), "{class}");
        }
        for class in ["drak_golem_ox", "drak_ironclad_assault", "rsi_zeus_cl", "misc_starfarer_gemini", "rsi_galaxy_temp_cargo", "aegs_military",
            "aegs_ship_bis", "aegs_ship_stealth2", "collector_x", "raft", ""] {
            assert_eq!(base_class(class), None, "{class}");
        }
    }

    /// Runs `find` on a made-up FleetYards of (id in its address, name, scIdentifier). Gives the answer and what was asked.
    fn find_in(ships: &[(&str, &str, &str)], class: &str, display: &str, maker: &str) -> (Result<ShipCargo, String>, Vec<String>) {
        let json = |(slug, name, id): &(&str, &str, &str)| {
            serde_json::json!({ "slug": slug, "name": name, "scIdentifier": id,
                "cargoHolds": [{ "capacity": 2, "dimensions": { "x": 1.25, "y": 2.5, "z": 1.25 } }] })
        };
        let ids: Vec<String> = ships.iter().map(|s| s.0.to_owned()).collect();
        let mut asked = Vec::new();
        let found = find(class, display, maker, &ids, &mut |path| {
            asked.push(path.to_owned());
            let answer = match path.strip_prefix('/') {
                Some(slug) => json(ships.iter().find(|s| s.0 == slug).ok_or("not found (404)")?),
                None => {
                    let word = path.trim_start_matches("?q%5BnameCont%5D=").trim_end_matches("&perPage=10").to_lowercase();
                    serde_json::json!({ "items": ships.iter().filter(|s| s.1.to_lowercase().contains(&word)).map(json).collect::<Vec<_>>() })
                }
            };
            Ok(answer.to_string().into_bytes())
        });
        (found, asked)
    }

    #[test]
    fn never_takes_a_ship_with_another_class_name() {
        // The id fits, the ship does not: the searches go on, and here find nothing.
        let (found, asked) = find_in(&[("drak-thing", "Other", "drak_other")], "DRAK_Thing", "Drake Thing One Two", "Drake Interplanetary");
        assert!(found.is_err());
        assert_eq!(asked.len(), 4);
        // The MPUV-1T has the id that the MPUV Cargo's class name gives.
        let ships = [("aegs-idris-m", "Idris-M", "aegs_idris_m_pu"), ("argo-mpuv", "MPUV", "argo_mpuv_1t")];
        assert!(find_in(&ships, "ARGO_MPUV", "Argo MPUV Cargo", "Argo Astronautics").0.is_err());
        assert_eq!(find_in(&ships, "ARGO_MPUV_1T", "Argo MPUV", "Argo Astronautics").0.unwrap().slug, "argo-mpuv");
        // The known difference.
        assert_eq!(find_in(&ships, "AEGS_Idris_M", "Aegis Idris-M", "Aegis Dynamics").0.unwrap().slug, "aegs-idris-m");
    }

    #[test]
    fn gives_versions_the_base_ships_grids_and_says_so() {
        let ships = [
            ("drak-cutlass-black", "Cutlass Black", "drak_cutlass_black"),
            ("crus-a2-hercules", "A2 Hercules", "crus_starlifter_a2"),
            ("drak-golem", "Golem", "drak_golem"),
            ("aegs-idris-m", "Idris-M", "aegs_idris_m_pu"),
        ];
        let (found, asked) = find_in(&ships, "DRAK_Cutlass_Black_Exec_Stealth", "Cutlass Black PYAM Exec", "Drake Interplanetary");
        let ship = found.unwrap();
        assert_eq!((ship.grids_of.as_deref(), ship.base.as_deref()), (Some("Cutlass Black"), Some("drak_cutlass_black")));
        assert_eq!(asked, ["/drak-cutlass-black"]);
        // The base ship's id differs from its class name: found by a search.
        let (found, asked) = find_in(&ships, "CRUS_Starlifter_A2_Collector_Military", "Crusader A2 Hercules Starlifter Wikelo War Special", "Crusader Industries");
        assert_eq!(found.unwrap().grids_of.as_deref(), Some("A2 Hercules"));
        assert!(asked.len() <= MAX_SEARCHES);
        // Through a known difference.
        assert_eq!(find_in(&ships, "AEGS_Idris_M_Collector_Military", "x", "").0.unwrap().grids_of.as_deref(), Some("Idris-M"));
        // Not a version: a Golem OX that FleetYards does not have yet is not a Golem.
        assert!(find_in(&ships, "DRAK_Golem_OX", "Drake Golem OX", "Drake Interplanetary").0.is_err());
        // The base ship is not there either.
        assert!(find_in(&ships, "ARGO_RAFT_Collector_Indust", "ARGO RAFT Wikelo Work Special", "Argo Astronautics").0.is_err());
    }

    #[test]
    fn takes_the_version_itself_if_fleetyards_has_it() {
        // By its own id, and by a search that also gives the base ship.
        let ships = [("anvl-carrack", "Carrack", "anvl_carrack"), ("anvl-carrack-expedition", "Carrack Expedition", "anvl_carrack_expedition")];
        let ship = find_in(&ships, "ANVL_Carrack_Expedition", "Anvil Carrack Expedition", "Anvil Aerospace").0.unwrap();
        assert_eq!((ship.slug.as_str(), ship.base.as_deref(), ship.grids_of), ("anvl-carrack-expedition", Some("anvl_carrack"), None));
        let ships = [("rsi-ursa", "Ursa", "rsi_ursa_rover"), ("rsi-ursa-fortuna", "Ursa Fortuna", "rsi_ursa_rover_emerald")];
        let ship = find_in(&ships, "RSI_Ursa_Rover_Emerald", "RSI Ursa Fortuna", "Roberts Space Industries").0.unwrap();
        assert_eq!((ship.slug.as_str(), ship.grids_of), ("rsi-ursa-fortuna", None));
    }

    #[test]
    fn asks_at_most_four_times_for_a_ship() {
        // Both guessed ids give the wrong ship.
        let ships = [("argo-raft", "A", "x"), ("argo-raft-collector-indust", "B", "y")];
        let (found, asked) = find_in(&ships, "ARGO_RAFT_Collector_Indust", "One Two Three Four", "");
        assert!(found.is_err());
        assert_eq!(asked.len(), MAX_REQUESTS);
    }

    #[test]
    fn finds_names_with_accents() {
        let ships = [("xnaa-san-tok-yai", "San'tok.yāi", "xnaa_santokyai")];
        assert_eq!(search_words("Aopoa San'tok.yāi", "Aopoa"), ["San", "tok"]);
        assert_eq!(find_in(&ships, "XNAA_SanTokYai", "Aopoa San'tok.yāi", "Aopoa").0.unwrap().slug, "xnaa-san-tok-yai");
        assert_eq!(find_in(&ships, "XNAA_SanTokYai", "Aopoa San'tok.yai", "Aopoa").0.unwrap().slug, "xnaa-san-tok-yai");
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
        let exec = lookup("DRAK_Cutlass_Black_Exec_Stealth", "Cutlass Black PYAM Exec", "Drake Interplanetary").unwrap();
        assert_eq!((exec.grids_of.as_deref(), exec.scu), (Some("Cutlass Black"), 46.0));
        let a2 = lookup("CRUS_Starlifter_A2_Collector_Military", "Crusader A2 Hercules Starlifter Wikelo War Special", "Crusader Industries").unwrap();
        assert_eq!((a2.slug.as_str(), a2.scu), ("crus-a2-hercules", 216.0));
        assert_eq!(lookup("XNAA_SanTokYai", "Aopoa San'tok.yāi", "Aopoa").unwrap().slug, "xnaa-san-tok-yai");
        assert_eq!(lookup("AEGS_Idris_M", "Aegis Idris-M", "Aegis Dynamics").unwrap().slug, "aegs-idris-m");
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
