//! Looks up contracts and stations on the Star Citizen Wiki (api.star-citizen.wiki), for the
//! Contracts window: who a contract is for, its reputation, its largest box, its pickup, and which
//! stations have a freight elevator or a loading dock. The list of stations also gives the markers a
//! ship can jump to and the stars, planets and moons, for the way to an asteroid belt and for saved places.
//!
//! Off by default: the deck calls this only when the player turned on the wiki lookup in Settings.
//! Stations come as whole lists, the same for everyone. A contract is asked for by the id of its
//! kind (the same for every player who takes it), so the wiki can see that this PC asked about that
//! kind of contract. The wiki lacks some variants of a contract: those are asked for by title.
//! Nothing about the player or their session is sent. The window keeps the answers
//! until the wiki has a new game version, which it asks at most once a day.
//!
//! The wiki's data comes from the game files. As with FleetYards, this lookup is an opt-in
//! exception: the deck itself reads none, and none of the wiki's data is shipped with it.

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::web;

const API: &str = "https://api.star-citizen.wiki/api";
const USER_AGENT: &str = concat!("PedestrianFlightDeck/", env!("CARGO_PKG_VERSION"), " (contracts)");
const TIMEOUT: Duration = Duration::from_secs(30);
/// All positions are about 0.5 MB, and a page of 200 stations about as much.
const MAX_BYTES: u64 = 8 << 20;
/// The kinds of location cargo can go to. The rest are asteroids, moons and the like.
const PLACE_TYPES: [&str; 4] = ["Manmade", "Manmade_VisibleOnInteraction", "LandingZone", "Outpost"];
/// Outposts are 5 pages of 200. More than this is not the list the deck expects.
const MAX_PAGES: u32 = 15;
/// What a jump can't go through, and what turns under a saved place. All of them fit on one page.
const BODY_TYPES: &str = "Star,Planet,Moon";
/// The wiki allows 60 requests a minute.
const PAUSE: Duration = Duration::from_millis(1100);
const MAX_TEXT: usize = 80;
const MAX_TITLE: usize = 200;
/// Stations at a Lagrange point are up to some 40,000 km from it, and the points much further apart.
const AT_POINT_M: f64 = 1e8;

/// A station, city or outpost, as the window gets it. The position is in metres, in its star system.
/// Without `elevator` and `dock` the wiki lists no cargo facility, which can also be a gap in the wiki.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Place {
    pub name: String,
    pub system: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// The position from the centre of its planet or moon, or of the Lagrange point it is at, as the game's
    /// log counts it; none if it is at neither. Most centres are at height 0, but not ArcCorp's Lagrange points.
    pub local: Option<[f64; 3]>,
    /// A city: its spaceport, where the cargo goes, is some kilometres from the wiki's one position.
    pub city: bool,
    pub elevator: bool,
    pub dock: bool,
    /// The largest hangar and landing pad listed there: "XS" to "XL".
    pub hangar: Option<&'static str>,
    pub pad: Option<&'static str>,
}

/// A marker in space that a ship can jump to: a station, or a Lagrange point without one. In metres.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Marker {
    pub name: String,
    pub system: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// The wiki calls it a quantum destination.
    pub quantum: bool,
}

/// A star, planet or moon, in metres.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Body {
    pub name: String,
    pub system: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// Its surface, from its middle.
    pub radius: f64,
    /// How far from its middle a jump is blocked: a little above the surface.
    pub blocks: f64,
    pub moon: bool,
    /// The wiki calls it a quantum destination.
    pub quantum: bool,
}

/// What the window keeps of the wiki's lists of locations.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Lists {
    pub places: Vec<Place>,
    pub markers: Vec<Marker>,
    pub bodies: Vec<Body>,
}

const SIZES: [&str; 5] = ["XS", "S", "M", "L", "XL"];

/// What the wiki says of a kind of contract.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Contract {
    pub giver: Option<String>,
    pub reputation: Vec<Reputation>,
    /// Its description says to bring a handheld tractor beam.
    pub tractor_beam: bool,
    pub illegal: bool,
    /// The largest box of its cargo, in SCU.
    pub max_box: Option<u32>,
    /// Where its cargo is picked up, if the wiki has one name for that.
    pub pickup: Option<String>,
    /// The wiki does not have this very kind: this is what all its contracts of the same title share.
    pub by_title: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Reputation {
    pub scope: String,
    pub amount: i64,
}

#[derive(Deserialize)]
struct Answer<T> {
    data: T,
    #[serde(default)]
    meta: Meta,
}

#[derive(Default, Deserialize)]
struct Meta {
    #[serde(default)]
    last_page: u32,
}

#[derive(Deserialize)]
struct RawVersion {
    code: String,
}

#[derive(Deserialize)]
struct RawPosition {
    uuid: String,
    name: String,
    system: String,
    #[serde(default)]
    hidden: bool,
    #[serde(default)]
    qt_valid: bool,
    #[serde(default, rename = "type")]
    kind: String,
    parent_uuid: Option<String>,
    x: f64,
    y: f64,
    z: f64,
}

#[derive(Deserialize)]
struct RawLocation {
    uuid: String,
    #[serde(default)]
    amenities: Vec<Amenity>,
}

#[derive(Deserialize)]
struct RawBody {
    uuid: String,
    size: Option<f64>,
    quantum_travel: Option<RawTravel>,
}

#[derive(Deserialize)]
struct RawTravel {
    obstruction_radius: Option<f64>,
}

#[derive(Deserialize)]
struct Amenity {
    name: String,
}

#[derive(Deserialize)]
struct RawContract {
    #[serde(default)]
    title: String,
    mission_giver: Option<String>,
    description: Option<String>,
    reputation_gained: Option<Vec<RawReputation>>,
    #[serde(default)]
    illegal: bool,
    hauling_orders: Option<Vec<RawOrder>>,
    /// What can stand in each gap of its text, such as "Location|Address": lists of names. Any shape, as only one of them is used.
    #[serde(default)]
    mission_tokens: serde_json::Value,
}

#[derive(Deserialize)]
struct RawReputation {
    scope: Option<String>,
    amount: Option<f64>,
}

#[derive(Deserialize)]
struct RawOrder {
    max_container_size: Option<f64>,
}

/// A name from the wiki, or none if it is empty, too long, or holds markup or an unfilled
/// placeholder ("[Location|Address]", "~mission(Owner)", "<= UNINITIALIZED =>").
fn plain(text: &str) -> Option<String> {
    let text = text.trim();
    let good = !text.is_empty() && text.chars().count() <= MAX_TEXT && !text.chars().any(|c| c.is_control() || "<>[]{}|~".contains(c));
    good.then(|| text.to_owned())
}

fn answer<T: for<'a> Deserialize<'a>>(body: &[u8]) -> Result<Answer<T>, String> {
    serde_json::from_slice(body).map_err(|e| format!("an answer the deck does not understand ({e})"))
}

fn get(agent: &ureq::Agent, path: &str) -> Result<Vec<u8>, String> {
    web::get(agent, &format!("{API}/{path}"), USER_AGENT, MAX_BYTES)
}

/// The game version the wiki's data is for, such as "5.0.0-LIVE.13486822". Blocking, like the others.
pub fn version() -> Result<String, String> {
    let found: Answer<RawVersion> = answer(&get(&web::wiki_agent(TIMEOUT), "game-versions/default")?)?;
    plain(&found.data.code).ok_or_else(|| "no game version".into())
}

fn shown(p: &RawPosition) -> bool {
    !p.hidden && [p.x, p.y, p.z].iter().all(|axis| axis.is_finite())
}

/// Far more than the wiki has (77 markers, 32 bodies): the page tries every pair of markers, so a wrong answer must not be huge.
const MOST_POSITIONS: usize = 500;

/// The markers in space. Not the comm arrays: they stand beside a planet, which is a marker itself, and there are
/// many. The wiki hides a Lagrange point that has a station, so the points shown are those without one.
fn markers(positions: &[RawPosition]) -> Vec<Marker> {
    let station = |p: &RawPosition| p.kind.starts_with("Manmade") && p.qt_valid && !p.name.starts_with("Comm Array");
    let point = |p: &RawPosition| p.kind == "LagrangePoint" && !p.name.contains('-');
    positions
        .iter()
        .filter(|p| shown(p) && (station(p) || point(p)))
        .filter_map(|p| Some(Marker { name: plain(&p.name)?, system: plain(&p.system)?, x: p.x, y: p.y, z: p.z, quantum: p.qt_valid }))
        .take(MOST_POSITIONS)
        .collect()
}

/// The stars, planets and moons of which the wiki has both position and size.
fn bodies(positions: &[RawPosition], sizes: Vec<RawBody>) -> Vec<Body> {
    let sizes: HashMap<String, RawBody> = sizes.into_iter().map(|b| (b.uuid.clone(), b)).collect();
    let good = |metres: &f64| metres.is_finite() && *metres > 0.0;
    positions
        .iter()
        .filter(|p| shown(p) && BODY_TYPES.split(',').any(|kind| p.kind == kind))
        .filter_map(|p| {
            let size = sizes.get(&p.uuid)?;
            let radius = size.size.filter(good)?;
            let blocks = size.quantum_travel.as_ref().and_then(|t| t.obstruction_radius).filter(good).unwrap_or(radius);
            Some(Body { name: plain(&p.name)?, system: plain(&p.system)?, x: p.x, y: p.y, z: p.z, radius, blocks, moon: p.kind == "Moon", quantum: p.qt_valid })
        })
        .take(MOST_POSITIONS)
        .collect()
}

fn join(positions: Vec<RawPosition>, locations: Vec<RawLocation>) -> Vec<Place> {
    let amenities: HashMap<String, Vec<Amenity>> = locations.into_iter().map(|l| (l.uuid, l.amenities)).collect();
    let bodies: HashMap<String, ([f64; 3], bool)> = positions
        .iter()
        .filter(|p| p.kind == "Planet" || p.kind == "Moon")
        .map(|p| (p.uuid.clone(), ([p.x, p.y, p.z], p.kind == "Planet")))
        .collect();
    // Not "HUR L5-A" and its like: travel markers beside a point, right at its station.
    let points: Vec<(String, [f64; 3])> = positions
        .iter()
        .filter(|p| p.kind == "LagrangePoint" && !p.name.contains('-'))
        .map(|p| (p.system.clone(), [p.x, p.y, p.z]))
        .collect();
    // The wiki does not say which Lagrange point a station is at: the nearest, if it is near one.
    let point = |p: &RawPosition| {
        let far = |c: &(String, [f64; 3])| (p.x - c.1[0]).hypot(p.y - c.1[1]);
        let near = points.iter().filter(|c| c.0 == p.system).min_by(|a, b| far(a).total_cmp(&far(b)))?;
        (far(near) < AT_POINT_M).then_some(near.1)
    };
    positions
        .into_iter()
        .filter(shown)
        .filter_map(|p| {
            let here = amenities.get(&p.uuid)?; // Else not one of PLACE_TYPES.
            let has = |name: &str| here.iter().any(|a| a.name.ends_with(name));
            let (elevator, dock) = (has("Freight Elevator"), has("Loading Dock"));
            let largest = |what: &str| SIZES.into_iter().rev().find(|size| here.iter().any(|a| a.name == format!("{what} {size}")));
            let body = p.parent_uuid.as_ref().and_then(|id| bodies.get(id));
            Some(Place {
                name: plain(&p.name)?,
                system: plain(&p.system)?,
                x: p.x,
                y: p.y,
                z: p.z,
                local: body.map(|(at, _)| *at).or_else(|| point(&p)).map(|[x, y, z]| [p.x - x, p.y - y, p.z - z]),
                city: p.kind == "LandingZone" && body.is_some_and(|(_, planet)| *planet),
                elevator,
                dock,
                hangar: largest("Hangar"),
                pad: largest("Landing Pad"),
            })
        })
        .collect()
}

/// Every station, city and outpost, the markers in space, and the stars, planets and moons: about eleven requests.
pub fn lists() -> Result<Lists, String> {
    let agent = web::wiki_agent(TIMEOUT);
    let positions: Answer<Vec<RawPosition>> = answer(&get(&agent, "locations/positions")?)?;
    let mut locations = Vec::new();
    for kind in PLACE_TYPES {
        let mut page = 1;
        loop {
            std::thread::sleep(PAUSE);
            let path = format!("locations?filter%5Btype_name%5D={kind}&include=amenities&page%5Bsize%5D=200&page%5Bnumber%5D={page}");
            let found: Answer<Vec<RawLocation>> = answer(&get(&agent, &path)?)?;
            locations.extend(found.data);
            if page >= found.meta.last_page.min(MAX_PAGES) {
                break;
            }
            page += 1;
        }
    }
    std::thread::sleep(PAUSE);
    let path = format!("locations?filter%5Btype_name%5D={BODY_TYPES}&page%5Bsize%5D=200");
    let sizes: Answer<Vec<RawBody>> = answer(&get(&agent, &path)?)?;
    let markers = markers(&positions.data);
    let bodies = bodies(&positions.data, sizes.data);
    let places = join(positions.data, locations);
    if places.is_empty() {
        return Err("no stations in its answer".into());
    }
    Ok(Lists { places, markers, bodies })
}

/// The one name the wiki has for the place where a contract starts. Several names are all the places that the
/// game chooses from, so they tell nothing. A contract with a second pickup has "Location1|Address" and so on too.
fn pickup(tokens: &serde_json::Value) -> Option<String> {
    let more = |key: &String| key.strip_prefix("Location").and_then(|k| k.strip_suffix("|Address")).is_some_and(|nth| !nth.is_empty());
    if tokens.as_object()?.keys().any(more) {
        return None;
    }
    match tokens["Location|Address"].as_array()?.as_slice() {
        [name] => plain(name.as_str()?),
        _ => None,
    }
}

fn contract_from(raw: RawContract) -> Contract {
    let description = raw.description.unwrap_or_default().to_ascii_lowercase();
    Contract {
        giver: raw.mission_giver.as_deref().and_then(plain),
        reputation: raw
            .reputation_gained
            .unwrap_or_default()
            .into_iter()
            .filter_map(|r| {
                let amount = r.amount.filter(|a| a.is_finite() && a.abs() < 1e9)?.round() as i64;
                (amount != 0).then_some(Reputation { scope: r.scope.as_deref().and_then(plain)?, amount })
            })
            .collect(),
        tractor_beam: description.contains("handheld tractor beam"),
        illegal: raw.illegal,
        max_box: raw
            .hauling_orders
            .unwrap_or_default()
            .iter()
            .filter_map(|o| o.max_container_size)
            .filter(|size| (1.0..=32.0).contains(size))
            .map(|size| size as u32)
            .max(),
        pickup: pickup(&raw.mission_tokens),
        by_title: false,
    }
}

fn valid_definition(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

/// What contracts share: each thing that all of them say, and nothing that they differ on.
fn shared(contracts: Vec<Contract>) -> Option<Contract> {
    let first = contracts.first()?.clone();
    let all = |same: &dyn Fn(&Contract) -> bool| contracts.iter().all(same);
    Some(Contract {
        giver: first.giver.clone().filter(|_| all(&|c| c.giver == first.giver)),
        reputation: if all(&|c| c.reputation == first.reputation) { first.reputation.clone() } else { vec![] },
        tractor_beam: all(&|c| c.tractor_beam),
        illegal: all(&|c| c.illegal),
        max_box: first.max_box.filter(|_| all(&|c| c.max_box == first.max_box)),
        pickup: None, // Contracts of one title start at many places, and the wiki may lack some of them.
        by_title: true,
    })
}

/// Text for an address: everything but letters and digits as %XX.
fn encoded(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

fn titled(agent: &ureq::Agent, title: &str) -> Result<Option<Contract>, String> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > MAX_TITLE {
        return Ok(None);
    }
    std::thread::sleep(PAUSE);
    let path = format!("missions?page%5Bsize%5D=200&filter%5Btitle%5D={}", encoded(title));
    let found: Answer<Vec<RawContract>> = answer(&get(agent, &path)?)?;
    if found.meta.last_page > 1 {
        return Ok(None); // Not all of them are here, so what they share is not known.
    }
    Ok(shared(found.data.into_iter().filter(|c| c.title.trim() == title).map(contract_from).collect()))
}

/// A kind of contract by its definition id, else by its title, or `None` if the wiki has neither.
pub fn contract(definition: &str, title: &str) -> Result<Option<Contract>, String> {
    if !valid_definition(definition) {
        return Err("not a contract's id".into());
    }
    let url = format!("{API}/missions/{definition}");
    let agent = web::wiki_agent(TIMEOUT);
    match web::get_if_found(&agent, &url, USER_AGENT, MAX_BYTES)? {
        Some(body) => Ok(Some(contract_from(answer::<RawContract>(&body)?.data))),
        None => titled(&agent, title),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_contract() {
        let json = r#"{"data":{"mission_giver":"A Hauling Company","other":1,"description":"Bring a <EM4>handheld tractor beam</EM4>.",
            "reputation_gained":[{"scope":"Hauling","amount":1000,"tier":"x"},{"scope":null,"amount":5},{"scope":"Affinity","amount":null}],
            "illegal":false,"hauling_orders":[{"max_container_size":32},{"max_container_size":null},{"max_container_size":900}],
            "mission_tokens":{"Contractor":["A Hauling Company"],"Location|Address":["Made Station"]}}}"#;
        assert_eq!(contract_from(answer::<RawContract>(json.as_bytes()).unwrap().data), Contract {
            giver: Some("A Hauling Company".into()),
            reputation: vec![Reputation { scope: "Hauling".into(), amount: 1000 }],
            tractor_beam: true,
            illegal: false,
            max_box: Some(32),
            pickup: Some("Made Station".into()),
            by_title: false,
        });
        // A bounty: most of it is null.
        let bare = r#"{"data":{"mission_giver":null,"description":null,"reputation_gained":null,"hauling_orders":null}}"#;
        assert_eq!(contract_from(answer::<RawContract>(bare.as_bytes()).unwrap().data), Contract {
            giver: None,
            reputation: vec![],
            tractor_beam: false,
            illegal: false,
            max_box: None,
            pickup: None,
            by_title: false,
        });
        assert!(answer::<RawContract>(b"<html>").is_err());
    }

    #[test]
    fn names_a_pickup_only_if_there_is_one() {
        let named = |tokens: &str| contract_from(answer::<RawContract>(format!(r#"{{"data":{{"mission_tokens":{tokens}}}}}"#).as_bytes()).unwrap().data).pickup;
        assert_eq!(named(r#"{"Location|Address":[" Made Station at the L4 Lagrange of Made I "]}"#).as_deref(), Some("Made Station at the L4 Lagrange of Made I"));
        // Several to choose from, a second pickup, no clean name, and shapes the deck does not expect.
        for none in [
            r#"{"Location|Address":["Station A","Station B"]}"#,
            r#"{"Location|Address":["Station A"],"Location1|Address":["Station B"]}"#,
            r#"{"Location|Address":["<EM4>Station A</EM4>"]}"#,
            r#"{"Location|Address":["[Location|Address]"]}"#,
            r#"{"Location|Address":[]}"#,
            r#"{"Location|Address":[7]}"#,
            r#"{"Location|Address":"Station A"}"#,
            r#"{"Destination|Address":["Station A"]}"#,
            "[]",
            "null",
            "7",
        ] {
            assert_eq!(named(none), None, "{none}");
        }
    }

    #[test]
    fn contracts_of_one_title_give_only_what_they_share() {
        let made = |giver: &str, amount, max_box| Contract {
            giver: Some(giver.into()),
            reputation: vec![Reputation { scope: "Hauling".into(), amount }],
            tractor_beam: true,
            illegal: amount == 1,
            max_box,
            pickup: Some("Made Station".into()),
            by_title: false,
        };
        let both = shared(vec![made("A", 1, Some(8)), made("A", 2, Some(8))]).unwrap();
        assert_eq!(both, Contract { giver: Some("A".into()), reputation: vec![], tractor_beam: true, illegal: false, max_box: Some(8), pickup: None, by_title: true });
        assert_eq!(shared(vec![made("A", 1, None), made("B", 1, Some(8))]).unwrap().giver, None);
        assert_eq!(shared(vec![]), None);
        assert_eq!(encoded("What’s #1?"), "What%E2%80%99s%20%231%3F");
    }

    #[test]
    fn joins_stations_and_their_facilities() {
        let at = |uuid: &str, name: &str, hidden| RawPosition { uuid: uuid.into(), name: name.into(), system: "pyro".into(), hidden, qt_valid: true, kind: String::new(), parent_uuid: None, x: 1.0, y: 2.0, z: 3.0 };
        let with = |uuid: &str, names: &[&str]| RawLocation { uuid: uuid.into(), amenities: names.iter().map(|n| Amenity { name: (*n).into() }).collect() };
        let places = join(
            vec![at("a", "Station A", false), at("b", "Station B", false), at("c", "Clinic", false), at("d", "Hidden", true), at("e", "<= UNINITIALIZED =>", false)],
            vec![
                with("a", &["Commodity Trading - Freight Elevator", "Commodity Trading - Loading Dock"]),
                with("b", &["Commodity Trading - Freight Elevator", "Docking", "Hangar XL", "Landing Pad S", "Landing Pad L", "Landing Pad M"]),
                with("c", &["Clinic"]),
                with("d", &["Commodity Trading - Freight Elevator"]),
                with("e", &["Commodity Trading - Freight Elevator"]),
            ],
        );
        let found: Vec<_> = places.iter().map(|p| (p.name.as_str(), p.elevator, p.dock)).collect();
        assert_eq!(found, [("Station A", true, true), ("Station B", true, false), ("Clinic", false, false)]);
        assert!(places.iter().all(|p| p.local.is_none() && !p.city));
        assert_eq!((places[0].hangar, places[0].pad), (None, None));
        assert_eq!((places[1].hangar, places[1].pad), (Some("XL"), Some("L")));

        let of = |uuid: &str, kind: &str, x| RawPosition { kind: kind.into(), parent_uuid: Some("p".into()), x, ..at(uuid, uuid, false) };
        let places = join(
            vec![
                RawPosition { hidden: true, ..of("p", "Planet", 10.0) },
                RawPosition { parent_uuid: None, z: 9.0, ..of("HUR L5", "LagrangePoint", 5e8) },
                RawPosition { parent_uuid: None, ..of("HUR L5-A", "LagrangePoint", 5e8 - 7.0) },
                of("city", "LandingZone", 13.0),
                RawPosition { y: 6.0, ..of("post", "Outpost", 13.0) },
                RawPosition { parent_uuid: None, ..of("station", "Manmade", 5e8 - 7.0) },
            ],
            vec![with("city", &[]), with("post", &[]), with("station", &[])],
        );
        let found: Vec<_> = places.iter().map(|p| (p.name.as_str(), p.local, p.city)).collect();
        assert_eq!(found, [("city", Some([3.0, 0.0, 0.0]), true), ("post", Some([3.0, 4.0, 0.0]), false), ("station", Some([-7.0, 0.0, -6.0]), false)]);
    }

    #[test]
    fn finds_markers_and_bodies() {
        let json = r#"{"data":[
            {"uuid":"s","name":"Made Star","system":"made","type":"Star","qt_valid":false,"x":0,"y":0,"z":0},
            {"uuid":"p","name":"Made One","system":"made","type":"Planet","qt_valid":true,"x":9e9,"y":0,"z":0},
            {"uuid":"m","name":"Made Moon","system":"made","type":"Moon","qt_valid":true,"x":9.1e9,"y":0,"z":0},
            {"uuid":"n","name":"No Size","system":"made","type":"Moon","x":9.2e9,"y":0,"z":0},
            {"uuid":"a","name":"MAD-L1 Station","system":"made","type":"Manmade_VisibleOnInteraction","qt_valid":true,"x":1,"y":2,"z":3},
            {"uuid":"b","name":"No Marker","system":"made","type":"Manmade","qt_valid":false,"x":1,"y":2,"z":3},
            {"uuid":"c","name":"Comm Array 1","system":"made","type":"Manmade","qt_valid":true,"x":1,"y":2,"z":3},
            {"uuid":"d","name":"Hidden","system":"made","type":"Manmade","hidden":true,"qt_valid":true,"x":1,"y":2,"z":3},
            {"uuid":"e","name":"Post","system":"made","type":"Outpost","qt_valid":true,"x":1,"y":2,"z":3},
            {"uuid":"f","name":"MAD L1","system":"made","type":"LagrangePoint","hidden":true,"x":1,"y":2,"z":3},
            {"uuid":"g","name":"MAD L2","system":"made","type":"LagrangePoint","x":4,"y":5,"z":6},
            {"uuid":"h","name":"MAD L2-A","system":"made","type":"LagrangePoint","x":4,"y":5,"z":7}]}"#;
        let positions = answer::<Vec<RawPosition>>(json.as_bytes()).unwrap().data;
        let found: Vec<_> = markers(&positions).into_iter().map(|m| (m.name, m.quantum, m.z)).collect();
        assert_eq!(found, [("MAD-L1 Station".into(), true, 3.0), ("MAD L2".into(), false, 6.0)]);

        let json = r#"{"data":[{"uuid":"s","size":700,"quantum_travel":{"obstruction_radius":730}},
            {"uuid":"p","size":100,"quantum_travel":{"obstruction_radius":0}},{"uuid":"m","size":30,"quantum_travel":null},
            {"uuid":"n","size":null},{"uuid":"nowhere","size":5}]}"#;
        let found: Vec<_> = bodies(&positions, answer::<Vec<RawBody>>(json.as_bytes()).unwrap().data).into_iter().map(|b| (b.name, b.radius, b.blocks, b.moon, b.quantum)).collect();
        assert_eq!(found, [("Made Star".into(), 700.0, 730.0, false, false), ("Made One".into(), 100.0, 100.0, false, true), ("Made Moon".into(), 30.0, 30.0, true, true)]);
    }

    #[test]
    fn takes_only_plain_names_and_ids() {
        assert_eq!(plain(" Dudley & Daughters "), Some("Dudley & Daughters".into()));
        for bad in ["", "<b>x</b>", "[Location|Address]", "~mission(Owner)", "a\nb", &"x".repeat(MAX_TEXT + 1)] {
            assert_eq!(plain(bad), None, "{bad}");
        }
        assert!(valid_definition("9af135a8-0296-4758-827b-5c44cd0e068a"));
        assert!(!valid_definition("../game-versions") && !valid_definition(""));
    }

    /// Calls the wiki: run by hand with `cargo test -- --ignored live_wiki`.
    #[test]
    #[ignore = "calls api.star-citizen.wiki"]
    fn live_wiki() {
        assert!(version().unwrap().contains('.'));
        let hauling = contract("9af135a8-0296-4758-827b-5c44cd0e068a", "").unwrap().unwrap();
        assert!(hauling.tractor_beam && hauling.max_box == Some(32) && !hauling.reputation.is_empty(), "{hauling:?}");
        assert_eq!(hauling.pickup, None); // Two pickups, each from many places.
        let direct = contract("c4de1ea8-9853-4caf-9e49-a6f35e0a6c72", "").unwrap().unwrap();
        assert_eq!(direct.pickup.as_deref(), Some("Baijini Point"));
        let unlisted = "00000000-0000-4000-8000-000000000001";
        assert_eq!(contract(unlisted, "No contract has this title").unwrap(), None);
        let patrol = contract(unlisted, "See What’s Out There").unwrap().unwrap();
        assert!(patrol.by_title && patrol.giver.as_deref() == Some("Headhunters") && patrol.reputation.len() == 1, "{patrol:?}");
        let Lists { places, markers, bodies } = lists().unwrap();
        let gaslight = places.iter().find(|p| p.name == "Gaslight").unwrap();
        assert!(gaslight.elevator && gaslight.dock && gaslight.system == "pyro");
        assert_eq!((gaslight.hangar, gaslight.pad), (Some("L"), Some("M")));
        assert!(places.iter().any(|p| p.name == "Patch City" && !p.dock));
        let area18 = places.iter().find(|p| p.name == "Area18").unwrap();
        assert!(area18.city && area18.local.is_some(), "{area18:?}");
        let high_course = places.iter().find(|p| p.name.starts_with("HUR-L5")).unwrap();
        assert!(high_course.local.is_some_and(|[x, ..]| x.abs() > 1e5), "{high_course:?}");
        assert!(places.iter().any(|p| p.name == "Brio's Breaker Yard"));
        assert!(markers.iter().any(|m| m.name.starts_with("HUR-L5 ") && m.quantum) && markers.iter().any(|m| m.name == "CRU L2" && !m.quantum), "{markers:?}");
        let hurston = bodies.iter().find(|b| b.name == "Hurston").unwrap();
        assert!(hurston.radius == 1e6 && hurston.blocks > hurston.radius && hurston.quantum, "{hurston:?}");
        assert!(["stanton", "pyro", "nyx"].iter().all(|s| bodies.iter().any(|b| b.system == *s && b.radius > 1e8)));
        println!("{} places, {} markers, {} bodies", places.len(), markers.len(), bodies.len());
        // For the check of the window's side: `WIKI_OUT=<file>`.
        if let Ok(file) = std::env::var("WIKI_OUT") {
            std::fs::write(file, serde_json::to_vec(&Lists { places, markers, bodies }).unwrap()).unwrap();
        }
    }
}
