//! A summary of a recorded session: where the player went, what happened, and a short timeline.
//!
//! It is made from the recording's files the first time it is asked for, and kept next to them as
//! `<id>.summary.json`, so it can always be made again. It reads the frames through
//! [`DashboardFrame`], so it sees the data the way the deck shows it.
//!
//! The game sends events (downed, died, respawned) in the frame they happen in; a frame the deck
//! never received is not in the recording, so those counts can come out low.

use std::collections::BTreeMap;
use std::path::Path;

use sc_telemetry_proto::v1::{game_event::GameEventType, TelemetryStreamResponse};
use serde::{Deserialize, Serialize};

use crate::dashboard::{DashboardFrame, PlayerContext};
use crate::game_log::{Notice, Stamped};
use crate::recording;

/// Bumped when the summary changes, so that older saved summaries are made again.
pub const VERSION: u32 = 2;
/// A longer gap between frames (a lost connection, say) does not count as time spent.
const MAX_GAP_MS: i64 = 2_000;
/// A place counts once the player has stayed this long, so passing through does not fill the list.
const PLACE_SETTLE_MS: i64 = 10_000;
const MAX_MOMENTS: usize = 400;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Summary {
    pub version: u32,
    /// The first frame's game time, UTC.
    pub started_unix_ms: Option<i64>,
    /// From the first frame to the last.
    pub length_s: u64,
    /// Seconds in each part of the game: "menu", "on_foot", "eva", "flight", "mining", "salvage",
    /// "gunner".
    pub time_s: BTreeMap<String, u64>,
    pub ships: Vec<String>,
    /// The places the player stayed at, in order.
    pub places: Vec<String>,
    pub jumps: Vec<Jump>,
    pub balance_start: Option<i64>,
    pub balance_end: Option<i64>,
    pub crime_stat_max: u32,
    /// The lowest hull health of any ship, in percent.
    pub lowest_hull: Option<u8>,
    pub downed: u32,
    pub deaths: u32,
    pub respawns: u32,
    pub contracts: Vec<ContractSeen>,
    /// The station of each refinery job that finished.
    pub refinery_jobs: Vec<String>,
    /// Hangar requests that completed.
    pub hangar_requests: u32,
    /// Crimes the game said another player committed against the player. A recording keeps no names.
    pub crimes_against_you: u32,
    /// The player's own ships destroyed or disabled, and ships the player destroyed.
    pub ships_lost: u32,
    pub ships_destroyed: u32,
    pub timeline: Vec<Moment>,
    /// True when the timeline had more than [`MAX_MOMENTS`] moments and was cut short.
    pub timeline_cut: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Jump {
    /// Seconds from the start of the recording.
    pub at_s: u64,
    pub destination: Option<String>,
    /// `None` if the recording ended during the jump.
    pub seconds: Option<u64>,
    /// In percentage points of the tank.
    pub quantum_fuel_used: Option<u8>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ContractSeen {
    pub title: String,
    pub completed: u32,
    pub total: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Moment {
    pub at_s: u64,
    pub text: String,
}

/// The saved summary, or a new one made (and saved) from the recording's files.
pub fn for_recording(folder: &Path, id: u64) -> Result<Summary, String> {
    let path = recording::summary_path(folder, id);
    let saved = std::fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str::<Summary>(&text).ok());
    if let Some(saved) = saved.filter(|s| s.version == VERSION) {
        return Ok(saved);
    }
    let frames = recording::read_frames(&recording::frames_path(folder, id))
        .map_err(|e| format!("Could not read the recording: {e}"))?;
    let started = i64::try_from(id).ok().map(|seconds| seconds * 1000);
    let summary = summarize(&frames, &recording::notices(folder, id), started);
    if let Ok(json) = serde_json::to_string_pretty(&summary) {
        let _ = std::fs::write(&path, json); // Only a cache: it is made again if missing.
    }
    Ok(summary)
}

fn context_key(context: PlayerContext) -> &'static str {
    match context {
        PlayerContext::Menu => "menu",
        PlayerContext::OnFoot => "on_foot",
        PlayerContext::Eva => "eva",
        PlayerContext::Flight => "flight",
        PlayerContext::Mining => "mining",
        PlayerContext::Salvage => "salvage",
        PlayerContext::Gunner => "gunner",
    }
}

fn clock(seconds: u64) -> String {
    let (m, s) = (seconds / 60, seconds % 60);
    if m >= 60 { format!("{}:{:02}:{s:02}", m / 60, m % 60) } else { format!("{m}:{s:02}") }
}

/// Game times before this are not real dates: mock data counts from zero.
const REAL_TIME_MS: i64 = 946_684_800_000; // 2000-01-01

/// `recorded_at_unix_ms` is when the recording started by this computer's clock. Notices are timed
/// by the game's log, so they are placed against the frames' game time when that is a real date,
/// and against `recorded_at_unix_ms` otherwise.
pub fn summarize(frames: &[TelemetryStreamResponse], notices: &[Stamped], recorded_at_unix_ms: Option<i64>) -> Summary {
    let mut summary = Summary { version: VERSION, ..Summary::default() };
    // Frames without a header (not seen in practice) count as 50 ms apart.
    let times: Vec<i64> = frames
        .iter()
        .enumerate()
        .map(|(i, f)| f.header.as_ref().map_or(i as i64 * 50, |h| h.game_time_unix_ms))
        .collect();
    let (Some(&t0), Some(&last)) = (times.first(), times.last()) else { return summary };
    let real = t0 >= REAL_TIME_MS;
    summary.started_unix_ms = if real { Some(t0) } else { recorded_at_unix_ms };
    let notice_t0 = if real { t0 } else { recorded_at_unix_ms.unwrap_or(t0) };
    summary.length_s = ((last - t0).max(0) / 1000) as u64;
    let at = |t: i64| ((t - t0).max(0) / 1000) as u64;
    let mut moments = Vec::new();
    let mut moment = |t: i64, text: String| moments.push(Moment { at_s: at(t), text });

    let mut time_ms: BTreeMap<&'static str, i64> = BTreeMap::new();
    let mut previous: Option<(i64, PlayerContext)> = None;
    let mut ship: Option<String> = None;
    let (mut place, mut settling): (Option<String>, Option<(String, i64)>) = (None, None);
    let mut quantum_was: Option<&'static str> = None;
    // The open jump: its index, start time and quantum fuel then.
    let mut open_jump: Option<(usize, i64, Option<u8>)> = None;
    let mut crime: Option<u32> = None;
    let mut contracts: BTreeMap<String, usize> = BTreeMap::new();

    for (raw, &t) in frames.iter().zip(&times) {
        let f = DashboardFrame::new(raw, "REPLAY");
        if let Some((before, context)) = previous {
            *time_ms.entry(context_key(context)).or_default() += (t - before).clamp(0, MAX_GAP_MS);
        }
        previous = Some((t, f.context));

        if let Some(s) = &f.ship {
            if ship.as_deref() != Some(s.name.as_str()) && !s.name.is_empty() {
                ship = Some(s.name.clone());
                if !summary.ships.contains(&s.name) {
                    summary.ships.push(s.name.clone());
                }
                moment(t, format!("Boarded {}", s.name));
            }
            if let Some(health) = s.health {
                summary.lowest_hull = Some(summary.lowest_hull.map_or(health, |low| low.min(health)));
            }
        }

        if let Some(here) = f.location.as_ref().filter(|here| place.as_ref() != Some(*here)) {
            match &settling {
                Some((name, since)) if name == here => {
                    if t - since >= PLACE_SETTLE_MS {
                        if summary.places.last() != Some(here) {
                            summary.places.push(here.clone());
                        }
                        moment(*since, format!("At {here}"));
                        place = Some(here.clone());
                        settling = None;
                    }
                }
                _ => settling = Some((here.clone(), t)),
            }
        } else {
            settling = None;
        }

        let quantum = f.ship.as_ref().and_then(|s| s.quantum.as_ref());
        let state = quantum.and_then(|q| q.state);
        if state == Some("Traveling") && quantum_was != Some("Traveling") {
            summary.jumps.push(Jump {
                at_s: at(t),
                destination: quantum.and_then(|q| q.destination.clone()),
                seconds: None,
                quantum_fuel_used: None,
            });
            open_jump = Some((summary.jumps.len() - 1, t, f.qt_fuel));
        } else if state != Some("Traveling") {
            if let Some((index, start, fuel)) = open_jump.take() {
                let jump = &mut summary.jumps[index];
                jump.seconds = Some(((t - start).max(0) / 1000) as u64);
                jump.quantum_fuel_used = fuel.zip(f.qt_fuel).map(|(before, after)| before.saturating_sub(after));
            }
        }
        quantum_was = state;

        if let Some(balance) = f.balance {
            summary.balance_start.get_or_insert(balance);
            summary.balance_end = Some(balance);
        }
        if let Some(pilot) = &f.pilot {
            if crime.is_some_and(|was| was != pilot.crime_stat) {
                moment(t, format!("CrimeStat {}", pilot.crime_stat));
            }
            crime = Some(pilot.crime_stat);
            summary.crime_stat_max = summary.crime_stat_max.max(pilot.crime_stat);
        }

        for event in raw.events.iter().flat_map(|e| &e.events) {
            match event.r#type() {
                GameEventType::ActorDowned => {
                    summary.downed += 1;
                    moment(t, "Downed".into());
                }
                GameEventType::ActorDead => {
                    summary.deaths += 1;
                    moment(t, "Died".into());
                }
                GameEventType::ActorRespawn => {
                    summary.respawns += 1;
                    moment(t, "Respawned".into());
                }
                _ => {}
            }
        }

        let details = raw
            .actor
            .as_ref()
            .and_then(|a| a.state.as_ref())
            .and_then(|s| s.tracked_contract.as_ref())
            .and_then(|c| c.details.as_ref());
        if let Some(d) = details.filter(|d| !d.title.is_empty()) {
            match contracts.get(&d.title) {
                None => {
                    contracts.insert(d.title.clone(), summary.contracts.len());
                    summary.contracts.push(ContractSeen {
                        title: d.title.clone(),
                        completed: d.objectives_completed,
                        total: d.objectives_total,
                    });
                    moment(t, format!("Tracking {}", d.title));
                }
                Some(&index) => {
                    let seen = &mut summary.contracts[index];
                    if d.objectives_completed > seen.completed {
                        moment(t, format!("{}: {} of {} objectives", d.title, d.objectives_completed, d.objectives_total));
                    }
                    seen.completed = seen.completed.max(d.objectives_completed);
                    seen.total = seen.total.max(d.objectives_total);
                }
            }
        }
    }

    if let Some((index, _, _)) = open_jump {
        summary.jumps[index].seconds = None; // Still under way when the recording ended.
    }
    for jump in &summary.jumps {
        let to = jump.destination.as_deref().map_or(String::new(), |d| format!(" to {d}"));
        let took = jump.seconds.map_or(", still under way at the end".to_owned(), |s| format!(" ({})", clock(s)));
        moments.push(Moment { at_s: jump.at_s, text: format!("Quantum jump{to}{took}") });
    }

    let at = |t: i64| ((t - notice_t0).max(0) / 1000) as u64;
    for stamped in notices {
        let t = stamped.at_unix_ms;
        match &stamped.notice {
            Notice::RefineryDone { station } => {
                summary.refinery_jobs.push(station.clone());
                moments.push(Moment { at_s: at(t), text: format!("Refinery job done at {station}") });
            }
            Notice::HangarReady => {
                summary.hangar_requests += 1;
                moments.push(Moment { at_s: at(t), text: "Hangar ready".into() });
            }
            // The first line of a queue notice; its details follow in a second notice.
            Notice::HangarQueue { place: None, .. } => {
                moments.push(Moment { at_s: at(t), text: "Joined hangar queue".into() });
            }
            Notice::HangarQueue { .. } => {}
            // Contracts come from the telemetry; these are for the deck's contract list.
            Notice::ContractAccepted { .. } | Notice::ContractKind { .. } | Notice::ContractEnded { .. } | Notice::ContractsActive { .. }
            | Notice::Objective { .. } | Notice::ObjectivePlace { .. } | Notice::ObjectiveDone { .. } | Notice::PartDelivered { .. }
            | Notice::PickupBegun { .. } | Notice::CargoOrdered => {}
            Notice::GameVersion { .. } => {}
            // No names here, even from a recording made before they were taken out.
            Notice::CrimeAgainstYou { crime, .. } => {
                summary.crimes_against_you += 1;
                moments.push(Moment { at_s: at(t), text: format!("Crime against you: {crime}") });
            }
            Notice::VehicleDestroyed { class, reason, destroyed, yours, .. } => {
                let ship = class.replace('_', " ");
                let what = if *destroyed { "destroyed" } else { "disabled" };
                let text = if *yours {
                    summary.ships_lost += 1;
                    format!("Your {ship} was {what} ({reason})")
                } else {
                    summary.ships_destroyed += 1;
                    format!("You {what} a {ship} ({reason})")
                };
                moments.push(Moment { at_s: at(t), text });
            }
            Notice::RestrictedArea { relocated } => {
                let text = if *relocated { "Relocated out of a restricted area" } else { "Restricted area: vehicles will be impounded" };
                moments.push(Moment { at_s: at(t), text: text.into() });
            }
        }
    }

    summary.time_s = time_ms.into_iter().map(|(k, ms)| (k.to_owned(), (ms / 1000) as u64)).collect();
    moments.sort_by_key(|m| m.at_s); // Stable: moments of one second keep their order.
    summary.timeline_cut = moments.len() > MAX_MOMENTS;
    moments.truncate(MAX_MOMENTS);
    summary.timeline = moments;
    summary
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mock::{frame, Scene};
    use sc_telemetry_proto::v1::FrameHeader;

    /// `seconds` of a scene at 20 frames a second, from `start_ms`.
    fn scene(scene: Scene, start_ms: i64, seconds: i64) -> Vec<TelemetryStreamResponse> {
        let count = seconds * 20;
        (0..count)
            .map(|i| TelemetryStreamResponse {
                header: Some(FrameHeader { sequence: i as u64, game_time_unix_ms: start_ms + i * 50 }),
                ..frame(scene, i as f32 / count as f32)
            })
            .collect()
    }

    #[test]
    fn summarizes_a_session() {
        let start = 1_797_860_000_000;
        let mut frames = scene(Scene::OnFoot, start, 20);
        frames.extend(scene(Scene::Flight, start + 20_000, 30));
        frames.extend(scene(Scene::EvaCritical, start + 50_000, 5));
        let notices = [Stamped {
            at_unix_ms: start + 25_000,
            notice: Notice::RefineryDone { station: "MIC-L1 Shallow Frontier Station".into() },
        }];
        let summary = summarize(&frames, &notices, Some(start + 500));

        assert_eq!(summary.version, VERSION);
        assert_eq!(summary.started_unix_ms, Some(start));
        assert_eq!(summary.length_s, 54);
        assert!(summary.time_s["on_foot"] >= 19 && summary.time_s["flight"] >= 29, "{:?}", summary.time_s);
        assert!(!summary.ships.is_empty());
        assert!(summary.places.contains(&"Area18".to_owned()), "{:?}", summary.places);
        assert!(!summary.jumps.is_empty(), "the mock flight scene makes a jump");
        assert_eq!(summary.jumps[0].destination.as_deref(), Some("Hurston"));
        assert!(summary.jumps[0].seconds.is_some());
        assert!(summary.deaths >= 1, "the mock's critical EVA scene ends in death");
        assert_eq!(summary.refinery_jobs, ["MIC-L1 Shallow Frontier Station"]);
        let refinery = summary.timeline.iter().find(|m| m.text.starts_with("Refinery")).unwrap();
        assert_eq!(refinery.at_s, 25);
        assert!(summary.timeline.windows(2).all(|w| w[0].at_s <= w[1].at_s));
    }

    #[test]
    fn notices_follow_the_recording_start_when_the_frames_have_no_real_time() {
        let frames = scene(Scene::OnFoot, 0, 10); // Mock data: game time counts from zero.
        let recorded_at = 1_797_860_000_000;
        let notices = [Stamped { at_unix_ms: recorded_at + 4_000, notice: Notice::HangarReady }];
        let summary = summarize(&frames, &notices, Some(recorded_at));
        assert_eq!(summary.started_unix_ms, Some(recorded_at));
        let ready = summary.timeline.iter().find(|m| m.text == "Hangar ready").unwrap();
        assert_eq!(ready.at_s, 4);
    }

    #[test]
    fn an_empty_recording_has_an_empty_summary() {
        let summary = summarize(&[], &[], None);
        assert_eq!(summary.length_s, 0);
        assert!(summary.timeline.is_empty());
    }

    #[test]
    fn a_long_gap_does_not_count_as_time_spent() {
        let start = 1_000_000;
        let mut frames = scene(Scene::OnFoot, start, 2);
        frames.extend(scene(Scene::OnFoot, start + 600_000, 2)); // Ten minutes without frames.
        let summary = summarize(&frames, &[], None);
        assert!(summary.length_s >= 600);
        assert!(summary.time_s["on_foot"] < 10, "{:?}", summary.time_s);
    }
}
