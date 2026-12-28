//! Watches the game's own log, `Game.log`, for HUD notifications that the telemetry does not
//! carry: a refinery work order that finishes, hangar requests, contracts with their objectives
//! (the telemetry gives only the tracked contract's top objective), and for the incident log,
//! crimes committed against the player, the player's own ships destroyed or disabled (and ships the
//! player destroyed), restricted-area warnings, and the game's version from the log's head.
//!
//! These come from the log because the telemetry does not carry them. It is not a supported
//! feed: the line formats below come from a 5.0 log, not from documentation, so a patch can change
//! them and the notices then simply stop. The file is only read, a few kilobytes a second, never
//! held open between reads. Only these notices leave this module: nothing else in the log (the
//! player's own handle and account id, server addresses, voice channels) is kept or sent to the
//! window. For contracts, a few more kinds of line give only ids and states: the game's own
//! "MissionEnded" and "EndMission" lines (a contract can end with no HUD notice, abandoned or
//! expired), its objective updates, and the objective markers each login makes for every contract
//! still active (see [`Login`]), with the position of each cargo pickup and drop-off.
//!
//! The player's account id is held here only to tell their ships and contracts from others'.
//!
//! Other players' names do leave it, in crime notices and as a ship's killer: the incident log
//! exists to say who did what. [`Stamped::for_recording`] takes them out of recordings.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Notice {
    /// "A Refinery Work Order has been Completed at MIC-L1 Shallow Frontier Station".
    RefineryDone { station: String },
    /// "Joined hangar queue. Your place: 1. Max. estimated wait: 100 s." The details come on the
    /// log's next line, so they are sent in a second notice when they are found.
    HangarQueue { place: Option<u32>, wait_s: Option<u32> },
    /// "Hangar Request Completed".
    HangarReady,
    /// "Contract Accepted: <title>". `mission` is the game's id of this accepted contract.
    ContractAccepted { mission: String, title: String },
    /// "Contract Complete", "Contract Failed" or "Contract Withdrawn: <title>". Also from the game's
    /// "MissionEnded" message and from its "EndMission" line for an abandoned contract, which have
    /// no title (`title` is empty) but between them come for every contract.
    ContractEnded { mission: String, title: String, outcome: Outcome },
    /// The contracts still active after a login that began at `since`; none if the list is empty. A
    /// contract from before `since` that is not here is gone from the game, though no notice said so.
    ContractsActive { since: i64, missions: Vec<String> },
    /// "New Objective", "Objective Complete" or "Objective Withdrawn: <text>". A new objective comes
    /// again with the same id when its progress changes ("Deliver 32/596 SCU of Waste to …").
    /// Objective ids repeat across contracts: only `mission` and `objective` together are unique.
    Objective { mission: String, objective: String, text: String, state: ObjectiveState },
    /// The contract definition an accepted contract was made from, from its objective markers. The
    /// telemetry gives the same id for the tracked contract (`contract_id`), which tells contracts
    /// with the same title apart. Often comes just before "Contract Accepted".
    ContractKind { mission: String, definition: String },
    /// Where a cargo pickup (`pickup_…`) or drop-off (`dropoff_…`) is, from its objective marker: its
    /// position in metres, from the centre of the planet, moon or Lagrange point it belongs to. The
    /// line does not say which. A station has the same position in every session. `zone` is the
    /// station's own number on this server, for the two stations that share a position.
    ObjectivePlace { mission: String, objective: String, x: i64, y: i64, z: i64, zone: Option<i64> },
    /// An objective is done, from the game's "ObjectiveUpserted" message. It has no text, but comes
    /// for every contract, tracked or not. Its ids say what it was: `pickup_…` or `dropoff_…`.
    ObjectiveDone { mission: String, objective: String },
    /// Some of a drop-off's cargo was delivered, from the same message. It gives no amount: some
    /// elevators send one a box, others one a batch.
    PartDelivered { mission: String, objective: String },
    /// Some of a pickup's cargo was called up at a freight elevator, from the same message, but the game
    /// does not count the pickup as done. With several pickups it often never does.
    PickupBegun { mission: String, objective: String },
    /// The player ordered cargo up at a freight elevator's kiosk. The line does not say what. The
    /// messages above follow for the contracts it is for: within 6 s in the author's logs.
    CargoOrdered,
    /// The game's version and build, from the head of its log ("FileVersion: 5.0.205.33738" and
    /// "Build(13468618)"), for incident reports.
    GameVersion { version: String, build: Option<String> },
    /// "<player> committed Aggravated Assault against you". `by` is the name as the HUD shows it.
    CrimeAgainstYou { by: String, crime: String },
    /// A "Vehicle Destroyed" line about one of the player's own ships (`yours`), or a ship the
    /// player destroyed (`by_you`). The game logs every ship destroyed near the player; the rest
    /// are dropped. `destroyed` false means disabled. `by` is the killer as the game names it: a
    /// player, or an entity such as `PU_Pilots-Human-Criminal-Pilot_Light_100000000002`; `None`
    /// when unknown, when it was the player, or when it was the ship itself (self-destruct).
    VehicleDestroyed {
        vehicle: String,
        class: String,
        reason: String,
        destroyed: bool,
        yours: bool,
        by_you: bool,
        by: Option<String>,
    },
    /// "Restricted Area - Vehicles Will Be Impounded", or with `relocated`, "Restricted Area: For
    /// your safety, you've been relocated."
    RestrictedArea { relocated: bool },
}

/// What a recording keeps of a player's name.
pub const A_PLAYER: &str = "a player";

/// A killer named like a game entity, with its id at the end (`ANVL_Arrow_100000000002`), is not
/// a player. Player handles are short and never end in a long number like that.
pub fn is_entity_name(name: &str) -> bool {
    name.rsplit_once('_').is_some_and(|(_, id)| id.len() >= 9 && id.bytes().all(|b| b.is_ascii_digit()))
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Complete,
    Failed,
    Withdrawn,
    Abandoned,
    /// "MISSION_STATE_ENDED": ended some other way, such as running out of time.
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObjectiveState {
    Active,
    Complete,
    Withdrawn,
}

impl Notice {
    /// A contract or incident notice stays true later, so one from before the deck connected is
    /// still worth reading; a refinery, hangar or elevator notice is news only when it comes.
    pub fn lasts(&self) -> bool {
        !matches!(self, Self::RefineryDone { .. } | Self::HangarQueue { .. } | Self::HangarReady | Self::CargoOrdered)
    }
}

impl Stamped {
    /// The notice as a recording keeps it: without other players' names, since recordings are
    /// shared. Entity killers (an NPC pilot, a turret) stay.
    pub fn for_recording(&self) -> Self {
        let notice = match &self.notice {
            Notice::CrimeAgainstYou { crime, .. } => Notice::CrimeAgainstYou { by: A_PLAYER.into(), crime: crime.clone() },
            Notice::VehicleDestroyed { vehicle, class, reason, destroyed, yours, by_you, by } => Notice::VehicleDestroyed {
                vehicle: vehicle.clone(),
                class: class.clone(),
                reason: reason.clone(),
                destroyed: *destroyed,
                yours: *yours,
                by_you: *by_you,
                by: by.as_ref().map(|by| if is_entity_name(by) { by.clone() } else { A_PLAYER.into() }),
            },
            other => other.clone(),
        };
        Self { at_unix_ms: self.at_unix_ms, notice }
    }
}

/// A notice with the time of its log line, as a recording keeps it: one JSON object a line in
/// `<id>.notices.jsonl`, such as
/// `{"at_unix_ms":1797868763064,"kind":"refinery_done","station":"MIC-L1 Shallow Frontier Station"}`.
/// The time is UTC, the same clock as the frames' `game_time_unix_ms`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Stamped {
    pub at_unix_ms: i64,
    #[serde(flatten)]
    pub notice: Notice,
}

/// The time at the start of a log line, such as `<2026-12-21T13:39:23.064Z>`, in Unix milliseconds.
pub fn line_time(line: &str) -> Option<i64> {
    let stamp = line.strip_prefix('<')?.get(..24)?;
    let field = |range: std::ops::Range<usize>| stamp.get(range)?.parse::<i64>().ok();
    let (year, month, day) = (field(0..4)?, field(5..7)?, field(8..10)?);
    let (hour, minute, second, milli) = (field(11..13)?, field(14..16)?, field(17..19)?, field(20..23)?);
    let shape = [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':'), (19, b'.'), (23, b'Z')];
    if !shape.iter().all(|(at, c)| stamp.as_bytes()[*at] == *c) || !(1..=12).contains(&month) {
        return None;
    }
    // Days from 1970-01-01 to the date, for the proleptic Gregorian calendar.
    let (y, m) = if month <= 2 { (year - 1, month + 9) } else { (year, month - 3) };
    let era = y.div_euclid(400);
    let year_of_era = y - era * 400;
    let day_of_year = (153 * m + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;
    Some(((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000 + milli)
}

pub fn now_unix_ms() -> i64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

const ADDED: &str = "<SHUDEvent_OnNotification> Added notification \"";
const REFINERY: &str = "A Refinery Work Order has been Completed at ";

/// The contract notices, by the start of their text.
const CONTRACT_NOTICES: [&str; 7] = [
    "Contract Accepted:",
    "Contract Complete:",
    "Contract Failed:",
    "Contract Withdrawn:",
    "New Objective:",
    "Objective Complete:",
    "Objective Withdrawn:",
];
/// A notice's text can run onto further log lines ("Objective Complete" always does); its ids
/// come after the text. Lines it may take at most.
const MAX_CONTINUATION: usize = 3;

const VEHICLE_DESTROYED: &str = "<Vehicle Destroyed> ";
const LOGIN_CHARACTER: &str = "<AccountLoginCharacterStatus_Character> ";
const RESTRICTED: &str = "Restricted Area";
/// `<MissionEnded> Received MissionEnded push message for: mission_id <id> - mission_state
/// MISSION_STATE_COMPLETED`.
const MISSION_ENDED: &str = "<MissionEnded> ";
/// `<EndMission> Ending mission for player. MissionId[<id>] Player[…] PlayerId[<id>]
/// CompletionType[Abandon] Reason[Player left] …`: the player abandoned a contract. Mostly the only
/// line about it: in the author's logs "MissionEnded" came with 1 in 34 of them.
const END_MISSION: &str = "<EndMission> ";
const LEFT_CONTRACT: &str = "CompletionType[Abandon] Reason[Player left]";
/// `<ObjectiveUpserted> Received ObjectiveUpserted push message for: mission_id <id> - objective_id
/// pickup_<id>_0 - state MISSION_OBJECTIVE_STATE_COMPLETED - created 0 …`. Also sent, in another
/// state, for each step of progress, but without an amount.
const OBJECTIVE_UPSERTED: &str = "<ObjectiveUpserted> ";
/// `<CEntityComponentFreightElevatorUIProvider::FillUnstowRequest> […] <kiosk> - Processed bindings into
/// transfer request - Entities: 0, Location: … - RequestId: 2, …`.
const CARGO_ORDERED: &str = "<CEntityComponentFreightElevatorUIProvider::FillUnstowRequest> ";
/// `<CLocalMissionPhaseMarker::CreateMarker> Creating objective marker: missionId [<id>], …,
/// contractDefinitionId[<id>], objectiveId [<id>], …, position [x: 1.0, y: 2.0, z: 3.0] …`.
const MARKER: &str = "<CLocalMissionPhaseMarker::CreateMarker> ";
/// `<Join PU> address[…] …`: a login to the persistent universe begins. One log can hold several.
const JOIN: &str = "<Join PU>";
/// `<ContextEstablisherTaskFinished> … taskname="InGame" … gamerules="SC_Default" …`: the player is
/// in the game. The front end has the same line with `SC_Frontend`.
const TASK_FINISHED: &str = "<ContextEstablisherTaskFinished>";
const IN_GAME: &str = "taskname=\"InGame\"";
const PU_RULES: &str = "gamerules=\"SC_Default\"";
/// How long after the player is in the game a contract still counts as announced by the login. In
/// the author's logs (2025-12 to 2026-12) they came from 34 s before to 5 s after.
const LOGIN_SETTLE_MS: i64 = 30 * 1000;

/// A login under way. The game announces every contract that is still active again, with objective
/// markers and "Contract Accepted", while it loads or just after. No announcement: it is gone. A
/// login that never reaches the game (a crash while loading) gives no list.
struct Login {
    since: i64,
    in_game: Option<i64>,
    missions: Vec<String>,
}

const IMPOUND: &str = "Restricted Area - Vehicles Will Be Impounded";

/// Turns log lines into notices.
#[derive(Default)]
pub struct Parser {
    /// The last line started a hangar queue notice; its details may follow.
    queue: bool,
    /// The last line started a restricted-area notice; "you've been relocated" may follow.
    restricted: bool,
    /// A contract notice whose text has not ended yet, and how many lines it has taken.
    contract: Option<(String, usize)>,
    /// The player's account id, from the login near the start of the log. Never sent anywhere:
    /// it tells the player's own ships, and what the player destroyed, from everyone else's.
    me: Option<String>,
    /// From the log's head, until its version line comes.
    build: Option<String>,
    /// The login under way, until its list of active contracts is sent.
    login: Option<Login>,
    /// The contracts whose definition has been sent: a contract has many markers.
    kinds_sent: HashSet<String>,
    /// The place sent for each objective: it has a marker for each elevator, and again at each login.
    places_sent: HashMap<(String, String), Marked>,
    /// Notices found while reading a line, besides its own.
    pending: Vec<Notice>,
}

impl Parser {
    pub fn line(&mut self, line: &str) -> Option<Notice> {
        self.follow_login(line);
        let notice = self.other_line(line).or_else(|| self.notification(line));
        if let Some(Notice::ContractAccepted { mission, .. }) = &notice {
            self.still_active(mission);
        }
        notice
    }

    /// Notices that came with the last line, before that line's own: take them first.
    pub fn take_pending(&mut self) -> Vec<Notice> {
        std::mem::take(&mut self.pending)
    }

    /// Starts a list of active contracts at each login, and sends it, empty or not, once the player
    /// has been in the game for [`LOGIN_SETTLE_MS`].
    fn follow_login(&mut self, line: &str) {
        let Some(at) = line_time(line) else { return };
        if line.contains(JOIN) {
            self.login = Some(Login { since: at, in_game: None, missions: Vec::new() });
            return;
        }
        let Some(login) = self.login.as_mut() else { return };
        match login.in_game {
            None if line.contains(TASK_FINISHED) && line.contains(IN_GAME) && line.contains(PU_RULES) => login.in_game = Some(at),
            Some(in_game) if at > in_game + LOGIN_SETTLE_MS => {
                self.pending.extend(self.login.take().map(|l| Notice::ContractsActive { since: l.since, missions: l.missions }));
            }
            _ => {}
        }
    }

    fn still_active(&mut self, mission: &str) {
        if let Some(login) = self.login.as_mut() {
            if !login.missions.iter().any(|m| m == mission) {
                login.missions.push(mission.to_owned());
            }
        }
    }

    /// The lines that are not HUD notifications: the log's head, the login, a ship destroyed,
    /// contract markers and ends.
    fn other_line(&mut self, line: &str) -> Option<Notice> {
        if line.contains(ADDED) {
            return None;
        }
        // After the time: "<2026-12-22T13:07:03.493Z> FileVersion: 5.0.205.33738".
        let after_time = line_time(line).and_then(|_| line.get(27..)).unwrap_or("");
        if let Some(rest) = after_time.strip_prefix("BackupNameAttachment=") {
            self.build = rest.split_once("Build(").and_then(|(_, b)| b.split_once(')')).map(|(b, _)| b.to_owned());
            return None;
        }
        if let Some(version) = after_time.strip_prefix("FileVersion: ") {
            let version = version.trim();
            return (!version.is_empty())
                .then(|| Notice::GameVersion { version: version.to_owned(), build: self.build.take() });
        }
        if line.contains(LOGIN_CHARACTER) && line.contains("state STATE_CURRENT") {
            if let Some(id) = word_after(line, " geid ") {
                self.me = Some(id.to_owned());
            }
            return None;
        }
        if line.contains(VEHICLE_DESTROYED) {
            return self.vehicle(line);
        }
        if line.contains(MARKER) {
            let id = bracket_after(line, "missionId [").filter(|id| valid_mission(id))?;
            self.still_active(id);
            if let Some(definition) = bracket_after(line, "contractDefinitionId[").filter(|d| valid_mission(d)) {
                if self.kinds_sent.insert(id.to_owned()) {
                    self.pending.push(Notice::ContractKind { mission: id.to_owned(), definition: definition.to_owned() });
                }
            }
            return self.place(id, line);
        }
        if line.contains(OBJECTIVE_UPSERTED) {
            let mission = word_after(line, "mission_id ").filter(|id| valid_mission(id))?.to_owned();
            let objective = word_after(line, "objective_id ").filter(|id| !id.is_empty())?.to_owned();
            return match word_after(line, " state ")? {
                "MISSION_OBJECTIVE_STATE_COMPLETED" => Some(Notice::ObjectiveDone { mission, objective }),
                "MISSION_OBJECTIVE_STATE_INPROGRESS" if objective.starts_with("dropoff_") => {
                    Some(Notice::PartDelivered { mission, objective })
                }
                "MISSION_OBJECTIVE_STATE_INPROGRESS" if objective.starts_with("pickup_") => {
                    Some(Notice::PickupBegun { mission, objective })
                }
                _ => None,
            };
        }
        if line.contains(CARGO_ORDERED) {
            return Some(Notice::CargoOrdered);
        }
        if line.contains(END_MISSION) && line.contains(LEFT_CONTRACT) {
            // Someone else leaving a shared contract does not end it for the player.
            if bracket_after(line, "PlayerId[")? != self.me.as_deref()? {
                return None;
            }
            let mission = bracket_after(line, "MissionId[").filter(|id| valid_mission(id))?;
            return Some(Notice::ContractEnded { mission: mission.to_owned(), title: String::new(), outcome: Outcome::Abandoned });
        }
        if line.contains(MISSION_ENDED) {
            let mission = word_after(line, "mission_id ").filter(|id| valid_mission(id))?;
            let outcome = match word_after(line, "mission_state ")? {
                "MISSION_STATE_COMPLETED" => Outcome::Complete,
                "MISSION_STATE_FAILED" => Outcome::Failed,
                "MISSION_STATE_WITHDRAWN" => Outcome::Withdrawn,
                "MISSION_STATE_ABANDONED" => Outcome::Abandoned,
                "MISSION_STATE_ENDED" => Outcome::Ended,
                _ => return None,
            };
            return Some(Notice::ContractEnded { mission: mission.to_owned(), title: String::new(), outcome });
        }
        None
    }

    /// Where a marker's cargo pickup or drop-off is, if that was not sent yet.
    fn place(&mut self, mission: &str, line: &str) -> Option<Notice> {
        let objective = bracket_after(line, "objectiveId [").filter(|o| o.starts_with("pickup_") || o.starts_with("dropoff_"))?;
        let at = position(bracket_after(line, "position [")?)?;
        let key = (mission.to_owned(), objective.to_owned());
        let zone = bracket_after(line, "zoneHostId [").and_then(|id| id.parse().ok());
        if self.places_sent.insert(key, (at, zone)) == Some((at, zone)) {
            return None;
        }
        let (x, y, z) = at;
        Some(Notice::ObjectivePlace { mission: mission.to_owned(), objective: objective.to_owned(), x, y, z, zone })
    }

    /// `<Vehicle Destroyed> Vehicle 'CRUS_Starlifter_C2_100000000001' [100000000001] class
    /// 'CRUS_Starlifter_C2' (owner player [200…], driver [0]) destroyed: reason [Combat] level [0]
    /// -> [2] flags [16482] killer 'NAME' [200…] authority [0] [Team_CGP4][Vehicle]`
    fn vehicle(&self, line: &str) -> Option<Notice> {
        let me = self.me.as_deref()?;
        let vehicle = quoted_after(line, "Vehicle '")?;
        let class = quoted_after(line, "class '")?;
        let owner = bracket_after(line, "owner player [")?;
        let reason = bracket_after(line, "reason [")?;
        let from: u8 = bracket_after(line, " level [")?.parse().ok()?;
        let to: u8 = bracket_after(line, "] -> [")?.parse().ok()?;
        let killer = quoted_after(line, "killer '").unwrap_or("");
        let killer_id = bracket_after(line, &format!("killer '{killer}' [")).unwrap_or("0");
        let (yours, by_you) = (owner == me, killer_id == me);
        if !(yours || by_you) || to <= from {
            return None;
        }
        let by = (!by_you && !killer.is_empty() && killer != "unknown" && killer != vehicle).then(|| killer.to_owned());
        Some(Notice::VehicleDestroyed {
            vehicle: vehicle.to_owned(),
            class: class.to_owned(),
            reason: reason.to_owned(),
            destroyed: to >= 2,
            yours,
            by_you,
            by,
        })
    }

    fn notification(&mut self, line: &str) -> Option<Notice> {
        // A new notice ends one that never finished: drop that, and read this line on its own.
        if let Some((mut text, lines)) = self.contract.take().filter(|_| !line.contains(ADDED)) {
            // A continuation line has its own time in front: "<2026-…Z> : " [28] to queue. …".
            let rest = if line_time(line).is_some() { line.get(27..).unwrap_or("") } else { line };
            text.push('\n');
            text.push_str(rest);
            if rest.contains("MissionId:") {
                return contract(&text);
            }
            if lines < MAX_CONTINUATION {
                self.contract = Some((text, lines + 1));
            }
            return None;
        }
        if std::mem::take(&mut self.queue) && line.contains("Your place:") {
            return Some(Notice::HangarQueue {
                place: number_after(line, "Your place:").map(|n| n.round() as u32),
                wait_s: number_after(line, "estimated wait:").map(|n| n.round() as u32),
            });
        }
        if std::mem::take(&mut self.restricted) && line.contains("you've been relocated") {
            return Some(Notice::RestrictedArea { relocated: true });
        }
        let text = &line[line.find(ADDED)? + ADDED.len()..];
        // "<player> committed Homicide against you" (and on the next line, "Press 'Decline' to
        // forgive or the crime will be reported").
        if let Some((by, rest)) = text.split_once(" committed ") {
            let crime = rest.split_once(" against you").map(|(crime, _)| crime.trim());
            let by = by.trim();
            if let Some(crime) = crime.filter(|c| !c.is_empty() && !by.is_empty() && !by.contains(' ')) {
                return Some(Notice::CrimeAgainstYou { by: by.to_owned(), crime: crime.to_owned() });
            }
        }
        if text.starts_with(IMPOUND) {
            return Some(Notice::RestrictedArea { relocated: false });
        }
        if text == RESTRICTED {
            self.restricted = true; // Its text goes on, on the next line.
            return None;
        }
        if CONTRACT_NOTICES.iter().any(|start| text.starts_with(start)) {
            if text.contains("MissionId:") {
                return contract(text);
            }
            self.contract = Some((text.to_owned(), 1));
            return None;
        }
        if let Some(rest) = text.strip_prefix(REFINERY) {
            let station = rest.split(": \"").next().unwrap_or(rest).trim();
            let station = station.strip_suffix(':').unwrap_or(station).trim();
            return (!station.is_empty()).then(|| Notice::RefineryDone { station: station.to_owned() });
        }
        if text.starts_with("Hangar Request Completed") {
            return Some(Notice::HangarReady);
        }
        if text.starts_with("Joined hangar queue") {
            self.queue = true;
            return Some(Notice::HangarQueue { place: None, wait_s: None });
        }
        None
    }
}

/// A contract notice from its text and what follows it: `Contract Accepted:  Title: " [6] to
/// queue. New queue size: 1, MissionId: [0866705c-…], ObjectiveId: [] […]`.
fn contract(text: &str) -> Option<Notice> {
    let id = |label: &str| -> Option<String> {
        let rest = &text[text.find(label)? + label.len()..];
        Some(rest[..rest.find(']')?].trim().to_owned())
    };
    let mission = id("MissionId: [").filter(|m| valid_mission(m))?;
    let body = &text[..text.find("\" [")?];
    let (kind, rest) = body.split_once(':')?;
    // The title or objective, without the HUD's trailing ":" and with its line breaks as spaces.
    let words = rest.split_whitespace().collect::<Vec<_>>().join(" ");
    let words = words.strip_suffix(':').unwrap_or(&words).trim().to_owned();
    if words.is_empty() {
        return None;
    }
    let ended = |outcome| Some(Notice::ContractEnded { mission: mission.clone(), title: words.clone(), outcome });
    let objective = |state| {
        let objective = id("ObjectiveId: [").filter(|o| !o.is_empty())?;
        Some(Notice::Objective { mission: mission.clone(), objective, text: words.clone(), state })
    };
    match kind {
        "Contract Accepted" => Some(Notice::ContractAccepted { mission: mission.clone(), title: words.clone() }),
        "Contract Complete" => ended(Outcome::Complete),
        "Contract Failed" => ended(Outcome::Failed),
        "Contract Withdrawn" => ended(Outcome::Withdrawn),
        "New Objective" => objective(ObjectiveState::Active),
        "Objective Complete" => objective(ObjectiveState::Complete),
        "Objective Withdrawn" => objective(ObjectiveState::Withdrawn),
        _ => None,
    }
}

/// A mission id: hex digits and dashes, not all zero (the id of notices that belong to no contract).
fn valid_mission(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') && !id.chars().all(|c| c == '0' || c == '-')
}

/// A marker's position and station number.
type Marked = ((i64, i64, i64), Option<i64>);

/// `x: -315346.452214, y: 302409.057066, z: -100477.857041`, to the metre.
fn position(text: &str) -> Option<(i64, i64, i64)> {
    let mut axes = text.split(',').zip(["x:", "y:", "z:"]).map(|(part, axis)| {
        let metres: f64 = part.trim().strip_prefix(axis)?.trim().parse().ok()?;
        // Far beyond any star system: not a position.
        (metres.abs() < 1e14).then(|| metres.round() as i64)
    });
    Some((axes.next()??, axes.next()??, axes.next()??))
}

/// The text between `label` (which ends with its opening quote) and the next `'`.
fn quoted_after<'a>(line: &'a str, label: &str) -> Option<&'a str> {
    let rest = &line[line.find(label)? + label.len()..];
    Some(&rest[..rest.find('\'')?])
}

/// The text between `label` (which ends with `[`) and the next `]`.
fn bracket_after<'a>(line: &'a str, label: &str) -> Option<&'a str> {
    let rest = &line[line.find(label)? + label.len()..];
    Some(rest[..rest.find(']')?].trim())
}

fn word_after<'a>(line: &'a str, label: &str) -> Option<&'a str> {
    let rest = line[line.find(label)? + label.len()..].trim_start();
    rest.split_whitespace().next().filter(|w| !w.is_empty())
}

fn number_after(line: &str, label: &str) -> Option<f32> {
    let rest = line[line.find(label)? + label.len()..].trim_start();
    let end = rest.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(rest.len());
    rest[..end].trim_end_matches('.').parse().ok()
}

/// What one [`Tail::read`] found.
#[derive(Debug, Default, PartialEq)]
pub struct Lines {
    /// The whole lines added since the last read.
    pub lines: Vec<String>,
    /// The game started a new log under the same name, so these lines are from its start and
    /// whatever was being followed in the old log (contracts, the player) is gone.
    pub new_log: bool,
}

/// Reads the lines added to a file since the last read.
pub struct Tail {
    path: PathBuf,
    pos: u64,
    /// The file's first bytes. Each game log begins with the time to the millisecond, so a new log
    /// under the same name starts differently. Windows can give a new file the old one's creation
    /// time, and a new log can outgrow the old position between two reads, so neither tells.
    head: Vec<u8>,
    /// The start of a line that is still being written.
    rest: Vec<u8>,
    /// More was there than one read takes.
    behind: bool,
}

const HEAD_BYTES: usize = 64;

fn read_head(file: &mut File) -> io::Result<Vec<u8>> {
    let mut head = Vec::with_capacity(HEAD_BYTES);
    file.seek(SeekFrom::Start(0))?;
    file.take(HEAD_BYTES as u64).read_to_end(&mut head)?;
    Ok(head)
}

/// At most this much is read at a time, so a large backlog is read over several polls.
const MAX_READ: u64 = 1 << 20;
/// A longer "line" is not a log line: drop it.
const MAX_LINE: usize = 64 << 10;

impl Tail {
    /// `from_start` false skips what is already there.
    pub fn open(path: &Path, from_start: bool) -> io::Result<Self> {
        let mut file = File::open(path)?;
        let head = read_head(&mut file)?;
        let len = file.metadata()?.len();
        Ok(Self {
            path: path.to_owned(),
            pos: if from_start { 0 } else { len },
            head: if from_start { Vec::new() } else { head },
            rest: Vec::new(),
            behind: false,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The last read left more to read.
    pub fn behind(&self) -> bool {
        self.behind
    }

    pub fn read(&mut self) -> io::Result<Lines> {
        if std::fs::metadata(&self.path)?.len() == self.pos {
            return Ok(Lines::default()); // The usual case: nothing new, and the file is not opened.
        }
        let mut file = File::open(&self.path)?; // Rust lets the game keep writing and renaming it.
        let head = read_head(&mut file)?;
        let len = file.metadata()?.len();
        // The game starts a new log each time it starts.
        let new_log = len < self.pos || !head.starts_with(&self.head);
        if new_log {
            self.pos = 0;
            self.rest.clear();
        }
        self.head = head;
        let lines = self.read_lines(&mut file, len)?;
        Ok(Lines { lines, new_log })
    }

    fn read_lines(&mut self, file: &mut File, len: u64) -> io::Result<Vec<String>> {
        if len == self.pos {
            return Ok(Vec::new());
        }
        file.seek(SeekFrom::Start(self.pos))?;
        let before = self.rest.len();
        file.take(MAX_READ).read_to_end(&mut self.rest)?;
        self.pos += (self.rest.len() - before) as u64;
        self.behind = self.pos < len;

        let Some(end) = self.rest.iter().rposition(|b| *b == b'\n') else {
            if self.rest.len() > MAX_LINE {
                self.rest.clear();
            }
            return Ok(Vec::new());
        };
        let done: Vec<u8> = self.rest.drain(..=end).collect();
        Ok(String::from_utf8_lossy(&done).lines().map(|l| l.trim_end_matches('\r').to_owned()).collect())
    }
}

/// Stops its watcher when dropped.
pub struct Watch {
    stop: Arc<AtomicBool>,
}

impl Watch {
    /// Runs `body` on its own thread with a flag that turns true when the `Watch` is dropped.
    pub fn spawn(body: impl FnOnce(Arc<AtomicBool>) + Send + 'static) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&stop);
        std::thread::spawn(move || body(flag));
        Self { stop }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

const POLL: Duration = Duration::from_secs(1);
/// How often to look again for the newest log, in case another channel (such as PTU) starts.
const RESCAN: Duration = Duration::from_secs(30);

/// Between reads of a backlog, so that reading a long log does not take a whole core from the game.
const BACKLOG_PAUSE: Duration = Duration::from_millis(20);

/// Watches the newest `Game.log` of the installed game and sends each notice, with the time of its
/// log line (or now, if the line has none). The log is read from its start, for what happened
/// before the deck connected; of that, only the notices that last ([`Notice::lasts`]: contracts,
/// incidents and the game version) are sent.
pub fn watch(send: impl Fn(Stamped) + Send + 'static) -> Watch {
    Watch::spawn(move |stop| {
        let started_ms = now_unix_ms();
        let mut tail: Option<Tail> = None;
        let mut parser = Parser::default();
        let mut scanned: Option<Instant> = None;
        while !stop.load(Ordering::Relaxed) {
            if scanned.is_none_or(|at| at.elapsed() >= RESCAN) {
                scanned = Some(Instant::now());
                if let Some(path) = crate::game_profile::newest_log() {
                    if tail.as_ref().is_none_or(|t| t.path() != path) {
                        // Every log is read from its start: the first for its contracts, and one
                        // that began after the deck connected for all of it.
                        tail = Tail::open(&path, true).ok();
                        parser = Parser::default();
                    }
                }
            }
            if let Some(t) = tail.as_mut() {
                // A failed read (the game renaming its log, say) is tried again next time.
                let read = t.read().unwrap_or_default();
                if read.new_log {
                    // A new game under the same file name: nothing carries over from the old log.
                    parser = Parser::default();
                }
                for line in read.lines {
                    let own = parser.line(&line);
                    for notice in parser.take_pending().into_iter().chain(own) {
                        if stop.load(Ordering::Relaxed) {
                            return;
                        }
                        let at_unix_ms = line_time(&line).unwrap_or_else(now_unix_ms);
                        if at_unix_ms >= started_ms || notice.lasts() {
                            send(Stamped { at_unix_ms, notice });
                        }
                    }
                }
                if t.behind() {
                    std::thread::sleep(BACKLOG_PAUSE);
                    continue;
                }
            }
            std::thread::sleep(POLL);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Lines as a 5.0 log writes them, with the numbers changed.
    const REFINERY_LINE: &str = r#"<2026-12-21T13:39:23.064Z> [Notice] <SHUDEvent_OnNotification> Added notification "A Refinery Work Order has been Completed at MIC-L1 Shallow Frontier Station: " [2] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
    const QUEUE_1: &str = r#"<2026-12-21T15:59:53.851Z> [Notice] <SHUDEvent_OnNotification> Added notification "Joined hangar queue."#;
    const QUEUE_2: &str = r#"<2026-12-21T15:59:53.851Z> Your place: 3. Max. estimated wait: 100.000000 s.: " [41] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
    const READY: &str = r#"<2026-12-21T16:00:34.997Z> [Notice] <SHUDEvent_OnNotification> Added notification "Hangar Request Completed: " [42] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;

    #[test]
    fn reads_the_three_notices_and_nothing_else() {
        let mut parser = Parser::default();
        let notices: Vec<_> = [
            REFINERY_LINE,
            QUEUE_1,
            QUEUE_2,
            // The same text again, as the HUD updates it: not a new notice.
            r#"<2026-12-21T15:59:53.854Z> [Notice] <UpdateNotificationItem> Notification "Joined hangar queue."#,
            r#"<2026-12-21T15:59:53.854Z> Your place: 3. Max. estimated wait: 100.000000 s.: " [41], Action: Next"#,
            r#"<2026-12-21T13:39:05.724Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entered Monitored Space: " [0] to queue."#,
            READY,
        ]
        .iter()
        .filter_map(|line| parser.line(line))
        .collect();
        assert_eq!(notices, [
            Notice::RefineryDone { station: "MIC-L1 Shallow Frontier Station".into() },
            Notice::HangarQueue { place: None, wait_s: None },
            Notice::HangarQueue { place: Some(3), wait_s: Some(100) },
            Notice::HangarReady,
        ]);
    }

    // Contract notices as a 5.0 log writes them, with the ids shortened.
    const ACCEPTED: &str = r#"<2026-12-22T13:17:50.227Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Experienced Hauler Needed for Direct Large Shipment: " [6] to queue. New queue size: 1, MissionId: [0866705c-b720], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
    const NEW_OBJECTIVE: &str = r#"<2026-12-22T13:40:54.886Z> [Notice] <SHUDEvent_OnNotification> Added notification "New Objective: Deliver 32/596 SCU of Waste to Checkmate at the L4 Lagrange of Pyro II: " [7] to queue. New queue size: 2, MissionId: [0866705c-b720], ObjectiveId: [dropoff_f74ba760_0] [Team_CoreGameplayFeatures][Missions][Comms]"#;
    const COMPLETE_1: &str = r#"<2026-12-14T16:47:48.901Z> [Notice] <SHUDEvent_OnNotification> Added notification "Objective Complete: Go to the asteroids surrounding Yela"#;
    const COMPLETE_2: &str = r#"<2026-12-14T16:47:48.901Z>  : " [28] to queue. New queue size: 1, MissionId: [8ab6760a-77f0], ObjectiveId: [55e35ab0-b8b6] [Team_CoreGameplayFeatures][Missions][Comms]"#;
    const FAILED: &str = r#"<2026-06-08T14:16:35.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Failed:  CRITICAL REFUEL REQUEST: Crusader Ares Star Fighter Ion: " [21] to queue. New queue size: 1, MissionId: [033349eb-bfbd], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
    const SHARED: &str = r#"<2026-12-14T16:40:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Shared: Combat Gauntlet - Scenario #1: " [20] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;

    #[test]
    fn reads_contracts_and_their_objectives() {
        let mut parser = Parser::default();
        let notices: Vec<_> =
            [ACCEPTED, NEW_OBJECTIVE, COMPLETE_1, COMPLETE_2, FAILED, SHARED].iter().filter_map(|l| parser.line(l)).collect();
        assert_eq!(notices, [
            Notice::ContractAccepted {
                mission: "0866705c-b720".into(),
                title: "Experienced Hauler Needed for Direct Large Shipment".into(),
            },
            Notice::Objective {
                mission: "0866705c-b720".into(),
                objective: "dropoff_f74ba760_0".into(),
                text: "Deliver 32/596 SCU of Waste to Checkmate at the L4 Lagrange of Pyro II".into(),
                state: ObjectiveState::Active,
            },
            Notice::Objective {
                mission: "8ab6760a-77f0".into(),
                objective: "55e35ab0-b8b6".into(),
                text: "Go to the asteroids surrounding Yela".into(),
                state: ObjectiveState::Complete,
            },
            Notice::ContractEnded {
                mission: "033349eb-bfbd".into(),
                title: "CRITICAL REFUEL REQUEST: Crusader Ares Star Fighter Ion".into(),
                outcome: Outcome::Failed,
            },
        ]);
        assert!(notices.iter().all(Notice::lasts));
        assert!(!Notice::HangarReady.lasts());
    }

    // The game's own end message and objective markers, with the ids shortened and the rest trimmed.
    const ENDED_PUSH: &str = "<2026-12-22T14:00:00.000Z> [Notice] <MissionEnded> Received MissionEnded push message for: mission_id 0866705c-b720 - mission_state MISSION_STATE_ABANDONED [Team_GameServices][Missions]";
    fn marker(time: &str, id: &str) -> String {
        format!("<2026-12-22T{time}Z> [Notice] <CLocalMissionPhaseMarker::CreateMarker> Creating objective marker: missionId [{id}], generator name [RedWind_Hauling], contract [X], contractDefinitionId[abc], objectiveId [pickup_1], markerEntityId [7630], zoneHostId [1], position [x: -1.0, y: 2.0, z: -3.0] [Team_MissionFeatures][Missions]")
    }

    fn join(time: &str) -> String {
        format!("<2026-12-22T{time}Z> [Notice] <Join PU> address[192.0.2.1] port[64376] shard[pub_x] locationId[1] [Team_GameServices][GIM][Matchmaking]")
    }
    fn in_game(time: &str, rules: &str) -> String {
        format!(r#"<2026-12-22T{time}Z> [Notice] <ContextEstablisherTaskFinished> establisher="CReplicationModel" message="CET completed" taskname="InGame" state=eCVS_InGame(17) status="Finished" runningTime=0.000013 numRuns=1 map="megamap" gamerules="{rules}" sessionId="x" [Team_Network]"#)
    }

    #[test]
    fn an_abandoned_contract_ends_without_the_games_end_message() {
        let left = |player: &str, how: &str| format!("<2026-12-22T14:00:00.000Z> [Notice] <EndMission> Ending mission for player. MissionId[aaaa-1] Player[NAME] PlayerId[{player}] {how} [Team_MissionFeatures][Missions]");
        let mut parser = Parser { me: Some("100".into()), ..Parser::default() };
        assert_eq!(parser.line(&left("100", LEFT_CONTRACT)), Some(Notice::ContractEnded {
            mission: "aaaa-1".into(),
            title: String::new(),
            outcome: Outcome::Abandoned,
        }));
        assert_eq!(parser.line(&left("200", LEFT_CONTRACT)), None); // Someone else left it.
        // "MissionEnded" tells of every other end.
        assert_eq!(parser.line(&left("100", "CompletionType[Complete] Reason[Mission Ended]")), None);
    }

    #[test]
    fn a_contract_announced_only_by_its_notice_is_still_active() {
        let mut parser = Parser::default();
        parser.line(&join("14:01:00.000"));
        parser.line(&in_game("14:01:30.000", "SC_Default"));
        parser.line(r#"<2026-12-22T14:01:31.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  A title: " [6] to queue. New queue size: 1, MissionId: [aaaa-1], ObjectiveId: [] [Missions]"#);
        parser.line("<2026-12-22T14:02:01.000Z> anything");
        assert!(matches!(&parser.take_pending()[..], [Notice::ContractsActive { missions, .. }] if *missions == ["aaaa-1"]));
    }

    #[test]
    fn reads_contract_ends_and_the_contracts_a_session_carries() {
        let mut parser = Parser::default();
        assert_eq!(parser.line(ENDED_PUSH), Some(Notice::ContractEnded {
            mission: "0866705c-b720".into(),
            title: String::new(),
            outcome: Outcome::Abandoned,
        }));
        assert_eq!(parser.line("<2026-12-22T14:00:00.000Z> [Notice] <MissionEnded> Received MissionEnded push message for: mission_id 00000000-0000 - mission_state MISSION_STATE_COMPLETED"), None);
        let mut sent = Vec::new();
        let time = |t: &str| line_time(&marker(t, "a")).unwrap();
        for line in [
            join("14:01:00.000"),
            in_game("14:01:01.000", "SC_Frontend"), // Not the game itself.
            marker("14:01:40.000", "aaaa-1"),
            marker("14:01:40.600", "aaaa-1"),
            in_game("14:01:50.000", "SC_Default"),
            marker("14:01:52.000", "bbbb-2"),
            ENDED_PUSH.replace("14:00:00", "14:02:21"), // After the login settled: the list comes first.
            marker("14:30:00.000", "dddd-4"),           // Taken later: no list.
            ENDED_PUSH.replace("14:00:00", "14:40:00"),
            // Back to the menu and in again, with nothing left.
            join("15:00:00.000"),
            in_game("15:00:40.000", "SC_Default"),
            ENDED_PUSH.replace("14:00:00", "15:01:11"),
            // A login that never gets there, then one that does.
            join("16:00:00.000"),
            ENDED_PUSH.replace("14:00:00", "16:10:00"),
            join("16:20:00.000"),
            marker("16:20:20.000", "dddd-4"),
            in_game("16:20:40.000", "SC_Default"),
            ENDED_PUSH.replace("14:00:00", "16:21:11"),
        ] {
            let own = parser.line(&line);
            sent.extend(parser.take_pending().into_iter().chain(own));
        }
        // Each contract's definition once, however many markers it has.
        sent.retain(|n| !matches!(n, Notice::ObjectivePlace { .. }));
        let (kinds, sent): (Vec<_>, Vec<_>) = sent.into_iter().partition(|n| matches!(n, Notice::ContractKind { .. }));
        let kind = |id: &str| Notice::ContractKind { mission: id.into(), definition: "abc".into() };
        assert_eq!(kinds, ["aaaa-1", "bbbb-2", "dddd-4"].map(kind));
        assert_eq!(sent[0], Notice::ContractsActive { since: time("14:01:00.000"), missions: vec!["aaaa-1".into(), "bbbb-2".into()] });
        assert!(matches!(sent[1], Notice::ContractEnded { outcome: Outcome::Abandoned, .. }));
        let lists: Vec<_> = sent.iter().filter(|n| matches!(n, Notice::ContractsActive { .. })).skip(1).collect();
        assert_eq!(lists, [
            &Notice::ContractsActive { since: time("15:00:00.000"), missions: vec![] },
            &Notice::ContractsActive { since: time("16:20:00.000"), missions: vec!["dddd-4".into()] },
        ]);
        assert!(sent.iter().all(Notice::lasts));
        let json = serde_json::to_string(&sent[0]).unwrap();
        assert!(json.starts_with(r#"{"kind":"contracts_active","since":"#), "{json}");
    }

    #[test]
    fn reads_where_cargo_goes_once_an_objective() {
        let mut parser = Parser::default();
        let place = |objective: &str, x| Notice::ObjectivePlace { mission: "aaaa-1".into(), objective: objective.into(), x, y: 2, z: -3, zone: Some(1) };
        let line = marker("14:00:00.000", "aaaa-1");
        assert_eq!(parser.line(&line), Some(place("pickup_1", -1)));
        assert_eq!(parser.take_pending(), [Notice::ContractKind { mission: "aaaa-1".into(), definition: "abc".into() }]);
        assert_eq!(parser.line(&line), None); // One marker for each elevator.
        assert!(parser.take_pending().is_empty());
        assert_eq!(parser.line(&line.replace("pickup_1", "dropoff_1")), Some(place("dropoff_1", -1)));
        assert_eq!(parser.line(&line.replace("x: -1.0", "x: -70.6")), Some(place("pickup_1", -71))); // Moved.
        // On another server the station has another number.
        assert!(matches!(parser.line(&line.replace("zoneHostId [1]", "zoneHostId [2]")), Some(Notice::ObjectivePlace { zone: Some(2), .. })));
        assert_eq!(parser.line(&line.replace("pickup_1", "55e35ab0-b8b6")), None); // Not cargo.
        assert_eq!(parser.line(&line.replace("pickup_1", "pickup_2").replace("y: 2.0", "y: ?")), None);
        assert!(place("pickup_1", -1).lasts());
    }

    #[test]
    fn reads_objectives_done_without_a_notice() {
        let line = |state: &str| format!("<2026-12-27T03:26:17.042Z> [Notice] <ObjectiveUpserted> Received ObjectiveUpserted push message for: mission_id 0866705c-b720 - objective_id pickup_f74ba760_0 - state MISSION_OBJECTIVE_STATE_{state} - created 0 - flags=ShowInLog| [Team_GameServices][Missions]");
        let done = Notice::ObjectiveDone { mission: "0866705c-b720".into(), objective: "pickup_f74ba760_0".into() };
        assert!(done.lasts());
        assert_eq!(Parser::default().line(&line("COMPLETED")), Some(done));
        let begun = Notice::PickupBegun { mission: "0866705c-b720".into(), objective: "pickup_f74ba760_0".into() };
        assert!(begun.lasts());
        assert_eq!(Parser::default().line(&line("INPROGRESS")), Some(begun));
        assert_eq!(Parser::default().line(&line("INPROGRESS").replace("pickup_f74ba760_0", "f74ba760")), None);
        assert_eq!(Parser::default().line(&line("INPROGRESS").replace("pickup_", "dropoff_")), Some(Notice::PartDelivered {
            mission: "0866705c-b720".into(),
            objective: "dropoff_f74ba760_0".into(),
        }));
    }

    #[test]
    fn reads_cargo_ordered_at_an_elevator() {
        let line = "<2026-12-28T05:48:18.500Z> [Notice] <CEntityComponentFreightElevatorUIProvider::FillUnstowRequest> [FreightElevatorKioskUIProvider] FreightElevatorKiosk_FreightElevator_Util_HangarLarge_Rund[100000000001] - Processed bindings into transfer request - Entities: 0, Location: 1000000001 - RequestId: 4, ItemBank: 0 [Team_CoreGameplayFeatures][Cargo][Inventory][Missions]";
        assert_eq!(Parser::default().line(line), Some(Notice::CargoOrdered));
        assert!(!Notice::CargoOrdered.lasts()); // An order from before the deck connected is no news.
    }

    #[test]
    fn an_unfinished_contract_notice_does_not_swallow_the_next_notice() {
        let mut parser = Parser::default();
        assert_eq!(parser.line(COMPLETE_1), None);
        assert_eq!(parser.line(READY), Some(Notice::HangarReady));
    }

    // Incident lines as a 5.0 log writes them, with made-up names and ids.
    const HEAD_BUILD: &str = r#"<2026-12-22T13:07:03.493Z> BackupNameAttachment=" Build(13468618) 22 Dec 26 (06 06 58)"  -- used by backup system"#;
    const HEAD_VERSION: &str = "<2026-12-22T13:07:03.493Z> FileVersion: 5.0.205.33738";
    const LOGIN: &str = "<2026-12-22T13:07:12.331Z> [Notice] <AccountLoginCharacterStatus_Character> Character: createdAt 1797616157450 - updatedAt 1797616157784 - geid 200000000042 - accountId 1234 - name Test_Pilot - state STATE_CURRENT [Team_GameServices][Login]";
    const CRIME_1: &str = r#"<2026-12-18T22:30:05.874Z> [Notice] <SHUDEvent_OnNotification> Added notification "Some_Player committed Homicide against you"#;
    const CRIME_2: &str = r#"<2026-12-18T22:30:05.874Z> Press 'Decline' to forgive or the crime will be reported: " [31] to queue. New queue size: 2, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
    const CRIME_UPDATE: &str = r#"<2026-12-18T22:30:06.000Z> [Notice] <UpdateNotificationItem> Notification "Some_Player committed Homicide against you"#;
    const OWN_SELF_DESTRUCT: &str = "<2026-12-16T06:01:15.364Z> [Notice] <Vehicle Destroyed> Vehicle 'CRUS_Starlifter_C2_100000000001' [100000000001] class 'CRUS_Starlifter_C2' (owner player [200000000042], driver [0]) destroyed: reason [SelfDestruct] level [0] -> [2] flags [16482] killer 'CRUS_Starlifter_C2_100000000001' [100000000001] authority [0] [Team_CGP4][Vehicle]";
    const OWN_SHOT_DOWN: &str = "<2026-12-16T06:01:16.000Z> [Notice] <Vehicle Destroyed> Vehicle 'DRAK_Cutlass_Black_111111111111' [111111111111] class 'DRAK_Cutlass_Black' (owner player [200000000042], driver [0]) destroyed: reason [Combat] level [0] -> [1] flags [4066] killer 'Some_Player' [200000000077] authority [0] [Team_CGP4][Vehicle]";
    const YOU_DESTROYED: &str = "<2026-12-21T18:21:36.794Z> [Notice] <Vehicle Destroyed> Vehicle 'ANVL_Arrow_PU_AI_CRIM_100000000002' [100000000002] class 'ANVL_Arrow_PU_AI_CRIM' (owner player [0], driver [0]) destroyed: reason [Combat] level [0] -> [2] flags [4066] killer 'Test_Pilot' [200000000042] authority [0] [Team_CGP4][Vehicle]";
    const SOMEONE_ELSES: &str = "<2026-12-22T15:15:43.022Z> [Notice] <Vehicle Destroyed> Vehicle 'AEGS_Gladius_PU_AI_CIV_100000000003' [100000000003] class 'AEGS_Gladius_PU_AI_CIV' (owner player [0], driver [0]) destroyed: reason [Collision] level [0] -> [2] flags [4066] killer 'PU_Pilots-Human-Criminal-Pilot_Light_100000000004' [100000000004] authority [0] [Team_CGP4][Vehicle]";
    const IMPOUND_LINE: &str = r#"<2026-12-22T13:23:03.828Z> [Notice] <SHUDEvent_OnNotification> Added notification "Restricted Area - Vehicles Will Be Impounded: " [16] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
    const RELOCATED_1: &str = r#"<2026-12-06T19:44:13.090Z> [Notice] <SHUDEvent_OnNotification> Added notification "Restricted Area"#;
    const RELOCATED_2: &str = r#"<2026-12-06T19:44:13.090Z> For your safety, you've been relocated.: " [64] to queue. New queue size: 5, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;

    #[test]
    fn reads_incidents() {
        let mut parser = Parser::default();
        // Before the login, the parser cannot tell the player's ships from anyone's.
        assert_eq!(parser.line(OWN_SELF_DESTRUCT), None);
        let notices: Vec<_> = [
            HEAD_BUILD, HEAD_VERSION, LOGIN, CRIME_1, CRIME_2, CRIME_UPDATE, OWN_SELF_DESTRUCT, OWN_SHOT_DOWN,
            YOU_DESTROYED, SOMEONE_ELSES, IMPOUND_LINE, RELOCATED_1, RELOCATED_2,
        ]
        .iter()
        .filter_map(|l| parser.line(l))
        .collect();
        assert_eq!(notices, [
            Notice::GameVersion { version: "5.0.205.33738".into(), build: Some("13468618".into()) },
            Notice::CrimeAgainstYou { by: "Some_Player".into(), crime: "Homicide".into() },
            Notice::VehicleDestroyed {
                vehicle: "CRUS_Starlifter_C2_100000000001".into(),
                class: "CRUS_Starlifter_C2".into(),
                reason: "SelfDestruct".into(),
                destroyed: true,
                yours: true,
                by_you: false,
                by: None, // The ship itself.
            },
            Notice::VehicleDestroyed {
                vehicle: "DRAK_Cutlass_Black_111111111111".into(),
                class: "DRAK_Cutlass_Black".into(),
                reason: "Combat".into(),
                destroyed: false,
                yours: true,
                by_you: false,
                by: Some("Some_Player".into()),
            },
            Notice::VehicleDestroyed {
                vehicle: "ANVL_Arrow_PU_AI_CRIM_100000000002".into(),
                class: "ANVL_Arrow_PU_AI_CRIM".into(),
                reason: "Combat".into(),
                destroyed: true,
                yours: false,
                by_you: true,
                by: None,
            },
            Notice::RestrictedArea { relocated: false },
            Notice::RestrictedArea { relocated: true },
        ]);
        assert!(notices.iter().all(Notice::lasts));
        let text = format!("{notices:?}");
        assert!(!text.contains("Test_Pilot") && !text.contains("200000000042"), "the player's own name and id stay here");
    }

    #[test]
    fn a_recording_keeps_no_player_names() {
        let at_unix_ms = 1;
        let crime = Stamped { at_unix_ms, notice: Notice::CrimeAgainstYou { by: "Some_Player".into(), crime: "Homicide".into() } };
        assert_eq!(crime.for_recording().notice, Notice::CrimeAgainstYou { by: A_PLAYER.into(), crime: "Homicide".into() });
        let killed_by = |by: &str| Stamped {
            at_unix_ms,
            notice: Notice::VehicleDestroyed {
                vehicle: "v".into(),
                class: "c".into(),
                reason: "Combat".into(),
                destroyed: true,
                yours: true,
                by_you: false,
                by: Some(by.into()),
            },
        };
        let by = |s: Stamped| match s.notice {
            Notice::VehicleDestroyed { by, .. } => by,
            _ => None,
        };
        assert_eq!(by(killed_by("Some_Player").for_recording()), Some(A_PLAYER.into()));
        let npc = "PU_Pilots-Human-Criminal-Pilot_Light_100000000004";
        assert_eq!(by(killed_by(npc).for_recording()), Some(npc.into()));
        assert!(!is_entity_name("Player_2024") && !is_entity_name("Some_Player"));
    }

    #[test]
    fn reads_the_time_of_a_line() {
        // 2026-12-21T13:39:23.064Z, as JavaScript's Date.UTC gives it.
        assert_eq!(line_time(REFINERY_LINE), Some(1_797_860_363_064));
        assert_eq!(line_time("<1970-01-01T00:00:00.000Z> x"), Some(0));
        assert_eq!(line_time("<2000-03-01T00:00:00.001Z>"), Some(951_868_800_001));
        assert_eq!(line_time("   Your place: 1"), None);
        assert_eq!(line_time("<2026-13-01T00:00:00.000Z>"), None);
    }

    #[test]
    fn a_stamped_notice_is_one_flat_json_object() {
        let stamped = Stamped { at_unix_ms: 5, notice: Notice::HangarQueue { place: Some(2), wait_s: None } };
        let json = serde_json::to_string(&stamped).unwrap();
        assert_eq!(json, r#"{"at_unix_ms":5,"kind":"hangar_queue","place":2,"wait_s":null}"#);
        assert_eq!(serde_json::from_str::<Stamped>(&json).unwrap(), stamped);
    }

    #[test]
    fn a_queue_notice_without_details_does_not_swallow_the_next_line() {
        let mut parser = Parser::default();
        assert_eq!(parser.line(QUEUE_1), Some(Notice::HangarQueue { place: None, wait_s: None }));
        assert_eq!(parser.line(READY), Some(Notice::HangarReady));
    }

    #[test]
    fn tail_reads_only_new_whole_lines_and_follows_a_new_log() {
        use std::io::Write;
        let path = std::env::temp_dir().join(format!("pfd-log-{}.log", std::process::id()));
        std::fs::write(&path, "old line\n").unwrap();
        let mut tail = Tail::open(&path, false).unwrap();
        let same = |lines: &[&str]| Lines { lines: lines.iter().map(|l| (*l).to_owned()).collect(), new_log: false };
        let new = |lines: &[&str]| Lines { new_log: true, ..same(lines) };
        assert_eq!(tail.read().unwrap(), same(&[]), "what was there before is skipped");

        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(b"first\r\nsecond, half").unwrap();
        assert_eq!(tail.read().unwrap(), same(&["first"]));
        file.write_all(b" done\n").unwrap();
        assert_eq!(tail.read().unwrap(), same(&["second, half done"]));
        drop(file);

        std::fs::write(&path, "new\n").unwrap(); // The game starting again: a shorter file.
        assert_eq!(tail.read().unwrap(), new(&["new"]));
        // Again, but the new log has outgrown the old position before the next read.
        std::fs::write(&path, "<2026-12-21T14:00:00.000Z> started\nmore than before\n").unwrap();
        assert_eq!(tail.read().unwrap(), new(&["<2026-12-21T14:00:00.000Z> started", "more than before"]));
        std::fs::write(&path, "<2026-12-21T14:00:00.000Z> started\nmore than before\nand more\n").unwrap();
        assert_eq!(tail.read().unwrap(), same(&["and more"]), "the same log growing is not a new one");
        let mut from_start = Tail::open(&path, true).unwrap();
        assert!(!from_start.read().unwrap().new_log, "the first read from the start is not a new log");
        std::fs::remove_file(&path).unwrap();
    }
}
