//! Looks up contracts and stations on the Star Citizen Wiki (api.star-citizen.wiki), for the
//! Contracts window: who a contract is for, its reputation, its largest box, and which stations
//! have a freight elevator or a loading dock.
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
/// The wiki allows 60 requests a minute.
const PAUSE: Duration = Duration::from_millis(1100);
const MAX_TEXT: usize = 80;
const MAX_TITLE: usize = 200;

/// A place cargo can go to, as the window gets it. The position is in metres, in its star system.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Place {
    pub name: String,
    pub system: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub elevator: bool,
    pub dock: bool,
}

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

fn join(positions: Vec<RawPosition>, locations: Vec<RawLocation>) -> Vec<Place> {
    let amenities: HashMap<String, Vec<Amenity>> = locations.into_iter().map(|l| (l.uuid, l.amenities)).collect();
    positions
        .into_iter()
        .filter(|p| !p.hidden && [p.x, p.y, p.z].iter().all(|axis| axis.is_finite()))
        .filter_map(|p| {
            let has = |name: &str| amenities.get(&p.uuid).is_some_and(|list| list.iter().any(|a| a.name.ends_with(name)));
            let (elevator, dock) = (has("Freight Elevator"), has("Loading Dock"));
            // Only places with one of them: the rest take no cargo.
            (elevator || dock).then_some(())?;
            Some(Place { name: plain(&p.name)?, system: plain(&p.system)?, x: p.x, y: p.y, z: p.z, elevator, dock })
        })
        .collect()
}

/// Every place with a freight elevator or a loading dock: about ten requests.
pub fn places() -> Result<Vec<Place>, String> {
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
    let places = join(positions.data, locations);
    if places.is_empty() {
        return Err("no stations in its answer".into());
    }
    Ok(places)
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
            "illegal":false,"hauling_orders":[{"max_container_size":32},{"max_container_size":null},{"max_container_size":900}]}}"#;
        assert_eq!(contract_from(answer::<RawContract>(json.as_bytes()).unwrap().data), Contract {
            giver: Some("A Hauling Company".into()),
            reputation: vec![Reputation { scope: "Hauling".into(), amount: 1000 }],
            tractor_beam: true,
            illegal: false,
            max_box: Some(32),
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
            by_title: false,
        });
        assert!(answer::<RawContract>(b"<html>").is_err());
    }

    #[test]
    fn contracts_of_one_title_give_only_what_they_share() {
        let made = |giver: &str, amount, max_box| Contract {
            giver: Some(giver.into()),
            reputation: vec![Reputation { scope: "Hauling".into(), amount }],
            tractor_beam: true,
            illegal: amount == 1,
            max_box,
            by_title: false,
        };
        let both = shared(vec![made("A", 1, Some(8)), made("A", 2, Some(8))]).unwrap();
        assert_eq!(both, Contract { giver: Some("A".into()), reputation: vec![], tractor_beam: true, illegal: false, max_box: Some(8), by_title: true });
        assert_eq!(shared(vec![made("A", 1, None), made("B", 1, Some(8))]).unwrap().giver, None);
        assert_eq!(shared(vec![]), None);
        assert_eq!(encoded("What’s #1?"), "What%E2%80%99s%20%231%3F");
    }

    #[test]
    fn joins_stations_and_their_facilities() {
        let at = |uuid: &str, name: &str, hidden| RawPosition { uuid: uuid.into(), name: name.into(), system: "pyro".into(), hidden, x: 1.0, y: 2.0, z: 3.0 };
        let with = |uuid: &str, names: &[&str]| RawLocation { uuid: uuid.into(), amenities: names.iter().map(|n| Amenity { name: (*n).into() }).collect() };
        let places = join(
            vec![at("a", "Station A", false), at("b", "Station B", false), at("c", "Clinic", false), at("d", "Hidden", true), at("e", "<= UNINITIALIZED =>", false)],
            vec![
                with("a", &["Commodity Trading - Freight Elevator", "Commodity Trading - Loading Dock"]),
                with("b", &["Commodity Trading - Freight Elevator", "Docking"]),
                with("c", &["Clinic"]),
                with("d", &["Commodity Trading - Freight Elevator"]),
                with("e", &["Commodity Trading - Freight Elevator"]),
            ],
        );
        let found: Vec<_> = places.iter().map(|p| (p.name.as_str(), p.elevator, p.dock)).collect();
        assert_eq!(found, [("Station A", true, true), ("Station B", true, false)]);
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
        let unlisted = "00000000-0000-4000-8000-000000000001";
        assert_eq!(contract(unlisted, "No contract has this title").unwrap(), None);
        let patrol = contract(unlisted, "See What’s Out There").unwrap().unwrap();
        assert!(patrol.by_title && patrol.giver.as_deref() == Some("Headhunters") && patrol.reputation.len() == 1, "{patrol:?}");
        let places = places().unwrap();
        let gaslight = places.iter().find(|p| p.name == "Gaslight").unwrap();
        assert!(gaslight.elevator && gaslight.dock && gaslight.system == "pyro");
        assert!(places.iter().any(|p| p.name == "Patch City" && !p.dock));
        println!("{} places", places.len());
    }
}
