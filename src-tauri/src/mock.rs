//! A fake game for debug builds. It listens on a random loopback port, so release builds omit it.

use std::time::Duration;

use sc_telemetry_mock::{ListActions, MockServer};
use sc_telemetry_proto::v1::{
    countermeasures::CountermeasureType, game_event::GameEventType, vehicle_annunciator::AnnunciatorState, ActorCrewRole, EventsFrame, GameEvent, TurretFrame,
    vehicle_door_state::{DoorLockState, DoorOpenState}, ActorContract, ActorEnvironment, ActorFrame, ActorLocation, ActorLocomotionState, ActorOperatorMode,
    ActorState, ActorVitals, Availability, ContractDetails, ContractObjective, Countermeasures, FrameHeader, GameDebugInfo, GameFrame, GameState, Gauge, LocationName, NetworkStats,
    QuantumTravelState, ServerPerformance, TelemetryStreamResponse, TriggerableAction,
    VehicleAnnunciator, VehicleComponentDeploymentState, VehicleDoorState, VehicleFlight, VehicleFlightInstruments, VehicleFlightSettings, VehicleFlightState,
    VehicleFrame, VehicleMasterMode, VehicleMasterModeState, VehiclePowerState,
    VehicleQuantumTravel, VehicleShields, VehicleState, VehicleThrusterBoost,
    VehicleType, VideoMemory, WeaponState, WeaponsFrame, WeaponsSettings,
};

pub const PASSPHRASE: &str = "mock";

/// When the mock contract ends, in the mock game's own clock, which starts at 0.
pub const CONTRACT_END_MS: i64 = 45 * 60 * 1000;
const INTERVAL: Duration = Duration::from_millis(50);
const FRAMES_PER_SCENE: usize = 100; // 5 seconds
const LANDING_FRAMES: usize = 300; // 15 seconds: time for every ground call-out.
const SKIRMISH_FRAMES: usize = 400; // 20 seconds: hits with gaps, and a missile.
const STREAM_FRAMES: usize = 10 * 60 * 20; // About 10 minutes; then the stream ends and the client reconnects.

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Scene {
    OnFoot,
    Eva,
    Flight,
    Mining,
    Salvage,
    // Test scenes, for the alert colours and for missing data. Their location names say what each tests.
    Injured,
    EvaCritical,
    Skirmish,
    Combat,
    Landing,
    Gunner,
    Ground,
    Gravlev,
    Boat,
    Sparse,
    Loading,
}

/// Every scene, in the order the mock plays them.
pub const SCENES: [Scene; 16] = [
    Scene::OnFoot,
    Scene::Eva,
    Scene::Flight,
    Scene::Mining,
    Scene::Salvage,
    Scene::Injured,
    Scene::EvaCritical,
    Scene::Skirmish,
    Scene::Combat,
    Scene::Landing,
    Scene::Gunner,
    Scene::Ground,
    Scene::Gravlev,
    Scene::Boat,
    Scene::Sparse,
    Scene::Loading,
];

/// Made-up log notices for mock data, on a 30 s loop: a hangar queue that moves up, the hangar
/// ready, a refinery order done, and contracts: the tracked "Mock bounty", and a delivery whose
/// objectives move on and which ends. Seconds into the loop, and the notice.
pub fn notices(send: impl Fn(crate::game_log::Stamped) + Send + 'static) -> crate::game_log::Watch {
    use crate::game_log::{now_unix_ms, Notice, ObjectiveState, Outcome, Stamped};
    use std::sync::atomic::Ordering;
    let accepted = |mission: &str, title: &str| Notice::ContractAccepted { mission: mission.into(), title: title.into() };
    let objective = |mission: &str, objective: &str, text: &str, state| Notice::Objective {
        mission: mission.into(),
        objective: objective.into(),
        text: text.into(),
        state,
    };
    let place = |mission: &str, objective: &str, (x, y, z): (i64, i64, i64)| Notice::ObjectivePlace {
        mission: mission.into(),
        objective: objective.into(),
        x,
        y,
        z,
        zone: None,
    };
    const GASLIGHT: (i64, i64, i64) = (-19125581, 10432691, 17665446);
    const CHECKMATE: (i64, i64, i64) = (-11023700, -25541100, 2570900);
    const NOWHERE: (i64, i64, i64) = (1234567, 2345678, 3456789); // No place the deck knows.
    const LOOP_S: u64 = 30;
    crate::game_log::Watch::spawn(move |stop| {
        let mut timeline = [
            (2, Notice::HangarQueue { place: None, wait_s: None }),
            (2, Notice::HangarQueue { place: Some(2), wait_s: Some(100) }),
            (7, Notice::HangarQueue { place: Some(1), wait_s: Some(40) }),
            (12, Notice::HangarReady),
            (18, Notice::RefineryDone { station: "MIC-L1 Shallow Frontier Station".into() }),
            (0, accepted("mock-dropped", "Mock contract the game dropped")),
            (1, accepted("mock-bounty", "Mock bounty")),
            // Cargo: one with its drop-offs announced (8 SCU boxes), one without (4 SCU boxes). One place is unknown.
            (1, accepted("mock-haul", "Member Rank - Mock Medium Cargo Haul")),
            (1, objective("mock-haul", "drop-1", "Deliver 0/18 SCU of Waste to Checkmate", ObjectiveState::Active)),
            (1, objective("mock-haul", "drop-2", "Deliver 0/10 SCU of Aluminum to Lorville", ObjectiveState::Active)),
            (1, place("mock-haul", "pickup_1", GASLIGHT)),
            (2, accepted("mock-haul-small", "Rookie Rank - Mock Small Cargo Haul")),
            (2, place("mock-haul-small", "pickup_1", NOWHERE)),
            (2, place("mock-haul-small", "dropoff_1", CHECKMATE)),
            (1, objective("mock-bounty", "find", "Go to the last known location", ObjectiveState::Active)),
            (3, accepted("mock-delivery", "Mock delivery")),
            (3, objective("mock-delivery", "pickup", "Collect 4 boxes at Area18", ObjectiveState::Active)),
            (9, objective("mock-delivery", "pickup", "Collect 4 boxes at Area18", ObjectiveState::Complete)),
            (9, objective("mock-delivery", "dropoff", "Deliver 0/4 boxes to Lorville", ObjectiveState::Active)),
            (15, objective("mock-delivery", "dropoff", "Deliver 2/4 boxes to Lorville", ObjectiveState::Active)),
            (22, objective("mock-delivery", "dropoff", "Deliver 4/4 boxes to Lorville", ObjectiveState::Complete)),
            (23, Notice::ContractEnded {
                mission: "mock-delivery".into(),
                title: "Mock delivery".into(),
                outcome: Outcome::Complete,
            }),
            // The game lists what it still has: everything but the dropped one. Its `since` is set when sent.
            (4, Notice::ContractsActive {
                since: 0,
                missions: ["mock-bounty", "mock-haul", "mock-haul-small", "mock-delivery"].map(String::from).to_vec(),
            }),
            // Incidents. The names start with "Mock", which the deck's saved incident log refuses.
            (0, Notice::GameVersion { version: "Mock 0.0".into(), build: None }),
            (5, Notice::VehicleDestroyed {
                vehicle: "Mock_Arrow_PU_AI_CRIM_1000000000001".into(),
                class: "Mock_Arrow_PU_AI_CRIM".into(),
                reason: "Combat".into(),
                destroyed: true,
                yours: false,
                by_you: true,
                by: None,
            }),
            (20, Notice::CrimeAgainstYou { by: "Mock_Player".into(), crime: "Aggravated Assault".into() }),
            (24, Notice::VehicleDestroyed {
                vehicle: "Mock_Cutlass_1000000000002".into(),
                class: "Mock_Cutlass".into(),
                reason: "Combat".into(),
                destroyed: false,
                yours: true,
                by_you: false,
                by: Some("Mock_Player".into()),
            }),
            (26, Notice::RestrictedArea { relocated: false }),
        ];
        timeline.sort_by_key(|(at, _)| *at); // Stable: notices of one second keep their order.
        let started = std::time::Instant::now();
        let mut next = 0;
        while !stop.load(Ordering::Relaxed) {
            let (at, notice) = &timeline[next % timeline.len()];
            let due = Duration::from_secs(next as u64 / timeline.len() as u64 * LOOP_S + at);
            if started.elapsed() >= due {
                let at_unix_ms = now_unix_ms();
                let notice = match notice {
                    Notice::ContractsActive { missions, .. } => Notice::ContractsActive { since: at_unix_ms - 500, missions: missions.clone() },
                    other => other.clone(),
                };
                send(Stamped { at_unix_ms, notice });
                next += 1;
            } else {
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    })
}

pub async fn start() -> MockServer {
    let cycle: Vec<(Scene, f32)> = SCENES
        .into_iter()
        .flat_map(|scene| {
            let n = match scene {
                Scene::Landing => LANDING_FRAMES,
                Scene::Skirmish => SKIRMISH_FRAMES,
                _ => FRAMES_PER_SCENE,
            };
            (0..n).map(move |k| (scene, k as f32 / n as f32))
        })
        .collect();
    let frames = (0..STREAM_FRAMES / cycle.len() * cycle.len()).map(move |i| {
        let (scene, progress) = cycle[i % cycle.len()];
        let mut response = TelemetryStreamResponse {
            header: Some(FrameHeader {
                sequence: i as u64 + 1,
                game_time_unix_ms: i as i64 * 50,
            }),
            ..frame(scene, progress)
        };
        // The balance goes up 2,500 aUEC every 15 s, for the session earnings.
        if let Some(state) = response.actor.as_mut().and_then(|a| a.state.as_mut()) {
            state.uec_balance += i as i64 / 300 * 2_500;
        }
        response
    });
    let actions = [
        ("v_toggle_landing_system", "spaceship_general", false),
        ("v_lights", "spaceship_general", false),
        ("v_toggle_all_doors", "spaceship_general", false),
        ("v_power_toggle_weapons", "spaceship_power", false),
        ("v_power_toggle_shields", "spaceship_power", false),
        ("v_invoke_ping", "spaceship_radar", true),
        ("v_set_scan_mode", "seat_general", false),
        ("v_operator_mode_cycle_forward", "seat_general", false),
        ("v_mining_use_consumable1", "spaceship_mining", false),
        ("v_salvage_increase_beam_spacing", "spaceship_salvage", false),
        ("v_eject", "spaceship_general", false),
        ("v_atc_request", "spaceship_movement", false),
        ("v_atc_loading_area_request", "spaceship_movement", false),
        ("v_flightready", "spaceship_general", false),
        ("v_open_all_doors", "seat_general", false),
        ("v_close_all_doors", "seat_general", false),
        ("v_unlock_all_doors", "seat_general", false),
        ("v_lock_all_doors", "seat_general", false),
    ]
    .map(|(name, category, holdable)| TriggerableAction {
        action_name: name.to_owned(),
        category: category.to_owned(),
        holdable,
    });

    serve(frames, actions.into()).await
}

/// Sends `frames` once. Then the stream ends, and the client reconnects and gets them again.
pub async fn serve(
    frames: impl IntoIterator<Item = TelemetryStreamResponse>,
    actions: Vec<TriggerableAction>,
) -> MockServer {
    MockServer::builder()
        .frames(frames)
        .interval(INTERVAL)
        .end_stream()
        .passphrase(PASSPHRASE)
        .list_actions(ListActions::Ok(actions))
        .start()
        .await
}

/// One frame of `scene`. `progress` runs from 0 to 1 and drains the gauges.
pub fn frame(scene: Scene, progress: f32) -> TelemetryStreamResponse {
    match scene {
        Scene::Sparse => return sparse(),
        Scene::Loading => {
            let mut loading = frame(Scene::Flight, progress);
            loading.game.as_mut().unwrap().set_state(GameState::Loading);
            return loading;
        }
        _ => {}
    }
    let p = progress;
    let seated = |mode| (ActorLocomotionState::Seated, Some(mode));
    let ((locomotion, operator_mode), location) = match scene {
        Scene::OnFoot => ((ActorLocomotionState::OnFoot, None), "Area18"),
        Scene::Eva => ((ActorLocomotionState::Eva, None), "Yela"),
        Scene::Flight => (seated(ActorOperatorMode::QuantumNavigation), "Crusader"),
        Scene::Mining => (seated(ActorOperatorMode::Mining), "Aaron Halo"),
        Scene::Salvage => (seated(ActorOperatorMode::Salvage), "Daymar"),
        Scene::Injured => ((ActorLocomotionState::OnFoot, None), "Test: injured on foot"),
        Scene::EvaCritical => ((ActorLocomotionState::Eva, None), "Test: EVA, oxygen running out"),
        Scene::Skirmish => (seated(ActorOperatorMode::Combat), "Test: red alert, hits and a missile"),
        Scene::Combat => (seated(ActorOperatorMode::Combat), "Test: heavy ship damage"),
        Scene::Landing => (seated(ActorOperatorMode::Flight), "Test: landing, gear up, sink rate"),
        Scene::Gunner => (seated(ActorOperatorMode::Turret), "Test: gunner seat, no vehicle data"),
        Scene::Ground => (seated(ActorOperatorMode::Flight), "Test: ground vehicle"),
        Scene::Gravlev => (seated(ActorOperatorMode::Flight), "Test: gravlev"),
        Scene::Boat => (seated(ActorOperatorMode::Flight), "Test: boat, game paused"),
        Scene::Sparse | Scene::Loading => unreachable!(),
    };
    let gauge = |ratio: f32| {
        Some(Gauge {
            current: 100.0 * ratio,
            max: 100.0,
        })
    };
    let in_space = matches!(scene, Scene::Eva | Scene::EvaCritical);
    // In the test scenes, each limit crosses from warning into danger.
    let (health, oxygen, hunger, thirst) = match scene {
        Scene::Injured => (0.45 - 0.4 * p, 0.6 - 0.3 * p, 0.2, 0.3),
        Scene::EvaCritical => (0.3 - 0.2 * p, 0.25 - 0.23 * p, 0.1, 0.05),
        Scene::Combat => (0.6 - 0.3 * p, 0.5, 0.72, 0.45),
        _ => (1.0 - 0.2 * p, 1.0 - 0.8 * p, 0.72, 0.45),
    };
    let (body_temperature, heart_rate) = match scene {
        Scene::Injured => (38.2 + 1.6 * p, 150.0 + 30.0 * p), // Fever.
        Scene::EvaCritical => (35.4 - 1.2 * p, 40.0),        // Hypothermia.
        _ => (36.8, 72.0 + 40.0 * p),
    };
    // Each event comes in one frame only, as in the game.
    let at = |share: u32| (p * 100.0).round() as u32 == share;
    let event = match scene {
        Scene::OnFoot if at(10) => Some(GameEventType::ActorRespawn),
        Scene::Injured if at(50) => Some(GameEventType::ActorDowned),
        Scene::EvaCritical if at(90) => Some(GameEventType::ActorDead),
        _ => None,
    };
    let (crew_role, seat) = match locomotion {
        // Internal entity names, as the game sends them.
        ActorLocomotionState::Seated if scene == Scene::Gunner => (ActorCrewRole::Gunner, "MOCK_Turret_Seat_1001"),
        ActorLocomotionState::Seated => (ActorCrewRole::Pilot, "MOCK_Ship_Seat_Pilot_1002"),
        _ => (ActorCrewRole::Unspecified, ""),
    };
    let (outside, radiation) = match scene {
        Scene::Injured => (46.0, 0.4 + 0.5 * p),
        Scene::EvaCritical => (-240.0, 1.5),
        _ if in_space => (-120.0, 0.4),
        _ => (21.5, 0.0),
    };

    TelemetryStreamResponse {
        game: Some(GameFrame {
            state: GameState::InGame as i32,
            menu_open: scene == Scene::Boat,
            debug: Some(debug_info(scene, progress)),
            ..Default::default()
        }),
        actor: Some(ActorFrame {
            vitals: Some(ActorVitals {
                health: gauge(health),
                oxygen: gauge(oxygen),
                hunger: gauge(hunger),
                thirst: gauge(thirst),
                body_temperature: Some(Gauge {
                    current: body_temperature,
                    max: 42.0,
                }),
                heart_rate,
                gravity: if in_space { 0.0 } else { 1.0 },
                pressure: if in_space { 0.0 } else { 1.0 },
                intoxication_level: if scene == Scene::Injured { 2 } else { 0 },
            }),
            state: Some(ActorState {
                locomotion: locomotion as i32,
                crew_role: crew_role as i32,
                seat_name: seat.to_owned(),
                player_name: "MockPilot".to_owned(),
                crime_stat: match scene {
                    Scene::Injured => 2,
                    Scene::Combat => 4,
                    _ => 0,
                },
                uec_balance: 1_234_567,
                tracked_contract: match scene {
                    Scene::OnFoot => None,
                    Scene::Injured => Some(overdue_contract()),
                    Scene::EvaCritical => Some(open_contract()),
                    _ => Some(contract()),
                },
                operator_mode: operator_mode.map(|mode| mode as i32),
                location: Some(ActorLocation {
                    hierarchy: ["Stanton", location]
                        .map(|name| LocationName {
                            id: name.to_owned(),
                            display_name: name.to_owned(),
                        })
                        .into(),
                    armistice_zone: scene == Scene::OnFoot,
                    jurisdiction: Some(LocationName {
                        id: "uee".to_owned(),
                        display_name: "UEE".to_owned(),
                    }),
                }),
            }),
            environment: Some(ActorEnvironment {
                external_temperature: outside,
                ambient_radiation_rate: radiation,
                breathable_atmosphere: !in_space,
            }),
        }),
        vehicle: match scene {
            Scene::OnFoot | Scene::Eva | Scene::Injured | Scene::EvaCritical | Scene::Gunner => None,
            _ => Some(VehicleFrame {
                state: Some(vehicle(scene, progress)),
            }),
        },
        weapons: match scene {
            Scene::Flight | Scene::Gunner | Scene::Skirmish => Some(weapons()),
            Scene::Combat => Some(damaged_weapons()),
            _ => None,
        },
        turret: (scene == Scene::Gunner).then_some(TurretFrame {
            light_amplification: true,
        }),
        events: event.map(|kind| EventsFrame {
            events: vec![GameEvent { r#type: kind as i32 }],
        }),
        ..Default::default()
    }
}

/// A frame that leaves out all it can: no vehicle name, type, health or instruments, no vitals,
/// environment, debug info, balance or operator mode.
fn sparse() -> TelemetryStreamResponse {
    TelemetryStreamResponse {
        game: Some(GameFrame {
            state: GameState::InGame as i32,
            ..Default::default()
        }),
        actor: Some(ActorFrame {
            state: Some(ActorState {
                locomotion: ActorLocomotionState::Seated as i32,
                // Kept, so that the deck says which test this is.
                location: Some(ActorLocation {
                    hierarchy: vec![LocationName {
                        id: "test".to_owned(),
                        display_name: "Test: most data missing".to_owned(),
                    }],
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        }),
        vehicle: Some(VehicleFrame {
            state: Some(VehicleState::default()),
        }),
        ..Default::default()
    }
}

fn debug_info(scene: Scene, progress: f32) -> GameDebugInfo {
    if scene == Scene::Combat {
        // A struggling game and server, to check that large values fit.
        return GameDebugInfo {
            fps: 14.0,
            frame_time_ms: 71.4,
            main_thread_ms: 68.9,
            render_thread_ms: 41.0,
            gpu_ms: Some(55.5),
            vram: Some(VideoMemory {
                used_mb: 15_870,
                budget_mb: 16_384,
            }),
            network: Some(NetworkStats {
                ping_ms: 412.0,
                packet_loss_percent: 12.5,
                ..Default::default()
            }),
            server: Some(ServerPerformance {
                fps: 3.0,
                min_frame_time_ms: 180.0,
                max_frame_time_ms: 2_450.0,
                hitch_count: 40,
            }),
            shard_id: Some("pub_test_00000000_000".to_owned()), // Only an ID, no name, as the live game sends; a made-up one in its shape.
            ..Default::default()
        };
    }
    GameDebugInfo {
        fps: 72.0 - 20.0 * progress,
        frame_time_ms: 1000.0 / (72.0 - 20.0 * progress),
        main_thread_ms: 11.4,
        render_thread_ms: 6.2,
        gpu_ms: Some(13.1),
        vram: Some(VideoMemory {
            used_mb: 8_940,
            budget_mb: 12_288,
        }),
        network: Some(NetworkStats {
            ping_ms: 42.0,
            packet_loss_percent: 0.3,
            ..Default::default()
        }),
        server: Some(ServerPerformance {
            fps: 28.0,
            min_frame_time_ms: 21.0,
            max_frame_time_ms: 64.0,
            hitch_count: 2,
        }),
        shard_name: Some("Mock shard 010".to_owned()),
        ..Default::default()
    }
}

fn contract() -> ActorContract {
    ActorContract {
        revision: 1,
        details: Some(ContractDetails {
            contract_id: "mock".to_owned(),
            title: "Mock bounty".to_owned(),
            giver_name: "Mock security".to_owned(),
            current_objective: Some(ContractObjective {
                text: "Go to the last known location".to_owned(),
            }),
            objectives_completed: 1,
            objectives_total: 3,
            ends_at_unix_ms: Some(CONTRACT_END_MS),
        }),
    }
}

/// Out of time, with a long title and the unfilled counter that the game can send.
fn overdue_contract() -> ActorContract {
    ActorContract {
        revision: 2,
        details: Some(ContractDetails {
            contract_id: "mock-overdue".to_owned(),
            title: "Test: a very long mission title that does not fit on one line of the deck".to_owned(),
            giver_name: "Test giver".to_owned(),
            current_objective: Some(ContractObjective {
                text: "Waves Defeated: %ls".to_owned(),
            }),
            objectives_completed: 0,
            objectives_total: 12,
            ends_at_unix_ms: Some(0),
        }),
    }
}

/// No current objective and no time limit.
fn open_contract() -> ActorContract {
    ActorContract {
        revision: 3,
        details: Some(ContractDetails {
            contract_id: "mock-open".to_owned(),
            title: "Test: no objective, no time limit".to_owned(),
            giver_name: String::new(),
            current_objective: None,
            objectives_completed: 3,
            objectives_total: 3,
            ends_at_unix_ms: None,
        }),
    }
}

fn flight_settings() -> VehicleFlightSettings {
    let assist = |active| {
        Some(Availability {
            enabled: true,
            active,
        })
    };
    VehicleFlightSettings {
        ifcs_coupled: assist(true),
        ifcs_g_safe: assist(true),
        ifcs_speed_limiter: assist(true),
        ifcs_gravity_compensation: assist(true),
        ifcs_proximity_assist: assist(false),
        ifcs_stability: assist(true),
        ifcs_esp: assist(true),
        ifcs_cruise_mode: Some(Availability::default()),
        ..Default::default()
    }
}

fn weapons() -> WeaponsFrame {
    let weapon = |name: &str, is_powered, ready_to_fire| WeaponState {
        name: name.to_owned(),
        is_powered,
        ready_to_fire,
        contained_in_preset: true,
    };
    let decoys = |amount| Countermeasures {
        r#type: CountermeasureType::Decoy as i32,
        amount,
    };
    WeaponsFrame {
        preset_name: "All weapons".to_owned(),
        settings: Some(WeaponsSettings {
            gimbals_locked: true,
            use_lag_pips: true,
            ..Default::default()
        }),
        weapons: vec![
            weapon("CF-227 Badger Repeater", true, true),
            weapon("CF-227 Badger Repeater", true, false),
            weapon("Attrition-3 Repeater", false, false),
        ],
        countermeasures: vec![decoys(24), decoys(12)],
        ..Default::default()
    }
}

fn damaged_weapons() -> WeaponsFrame {
    let weapon = |name: &str, is_powered| WeaponState {
        name: name.to_owned(),
        is_powered,
        ready_to_fire: false,
        contained_in_preset: true,
    };
    let empty = |kind: CountermeasureType| Countermeasures {
        r#type: kind as i32,
        amount: 0,
    };
    WeaponsFrame {
        preset_name: "Test group".to_owned(),
        settings: Some(WeaponsSettings {
            staggered_fire: true,
            use_single_pips: true,
            precision_lines: true,
            ..Default::default()
        }),
        weapons: vec![
            weapon("BEHR_LaserCannon_S5_100000000005", true), // An internal name, as the game can send.
            weapon("CF-227 Badger Repeater", false),
        ],
        countermeasures: vec![empty(CountermeasureType::Decoy), empty(CountermeasureType::Noise)],
        ..Default::default()
    }
}

/// The vehicle of `scene`: a healthy ship, with the changes of the test scenes.
fn vehicle(scene: Scene, progress: f32) -> VehicleState {
    let p = progress;
    let mut v = ship(scene, progress);
    let flight = v.flight.as_mut().unwrap();
    let instruments = flight.instruments.as_mut().unwrap();
    let state = flight.state.as_mut().unwrap();
    let settings = flight.settings.as_mut().unwrap();
    let assist = |active| Some(Availability { enabled: true, active });
    match scene {
        Scene::Combat => {
            (v.name, v.class_name) = ("Anvil Arrow".to_owned(), "ANVL_Arrow".to_owned());
            v.health = Some(0.55 - 0.5 * p);
            v.lights_enabled = false;
            v.doors = Some(VehicleDoorState {
                open_state: DoorOpenState::Opened as i32,
                lock_state: DoorLockState::Unlocked as i32,
            });
            v.annunciators = Some(VehicleAnnunciator {
                pwr: AnnunciatorState::MajorFlashing as i32,
                wpn: AnnunciatorState::MinorOn as i32,
                thr: AnnunciatorState::MajorOn as i32,
                shld: AnnunciatorState::MajorOn as i32,
                cool: AnnunciatorState::MajorFlashing as i32,
                qdrv: AnnunciatorState::MinorOn as i32,
                radr: AnnunciatorState::MinorFlashing as i32,
                prox: AnnunciatorState::MinorOn as i32,
                hit: AnnunciatorState::MajorFlashing as i32,
                misl: AnnunciatorState::MajorFlashing as i32,
            });
            *instruments = VehicleFlightInstruments {
                speed: 180.0,
                hydrogen_fuel: 0.3 - 0.28 * p,
                quantum_fuel: Some(0.15),
                g_meter: Some(Gauge {
                    current: 6.8,
                    max: 9.5,
                }),
                boost: Some(VehicleThrusterBoost {
                    engaged: true,
                    output: 1.0,
                    reserves: 0.15 * (1.0 - p),
                    critical: true,
                }),
                altitude: Some(350.0),
                radar_altitude: 40.0 - 30.0 * p,
                vertical_speed_indicator: -60.0,
                atmospheric_density: 1.1,
                heading: 271.0,
            };
            state.gear = Some(VehicleComponentDeploymentState::Retracting as i32);
            settings.ifcs_coupled = assist(false);
            settings.ifcs_g_safe = assist(false);
            settings.ifcs_cruise_mode = assist(true);
            settings.ifcs_esp = assist(false);
            let power = v.power.as_mut().unwrap();
            (power.weapons, power.life_support) = (true, false);
            v.shields = Some(VehicleShields {
                level: 0.2 * (1.0 - p),
                faces: vec![0.0, 0.35 * (1.0 - p), 0.15, 0.6 * (1.0 - p)],
            });
            v.master_mode = Some(VehicleMasterModeState {
                mode: VehicleMasterMode::Scm as i32,
                spooled: true,
            });
            v.quantum_travel = Some(VehicleQuantumTravel {
                state: QuantumTravelState::Cooldown as i32,
                ..Default::default()
            });
        }
        Scene::Skirmish => {
            (v.name, v.class_name) = ("Anvil Arrow".to_owned(), "ANVL_Arrow".to_owned());
            let t = 20.0 * p;
            let (hit, missile, aft, hull) = skirmish(t);
            let lit = |on| if on { AnnunciatorState::MajorFlashing } else { AnnunciatorState::Nominal } as i32;
            if let Some(lights) = v.annunciators.as_mut() {
                (lights.hit, lights.misl, lights.prox) = (lit(hit), lit(missile), AnnunciatorState::Nominal as i32);
            }
            v.health = Some(hull);
            v.shields = Some(VehicleShields {
                level: (3.0 + aft) / 4.0,
                faces: vec![1.0, aft, 1.0, 1.0],
            });
        }
        Scene::Landing => {
            (v.name, v.class_name) = ("Drake Cutlass Black".to_owned(), "DRAK_Cutlass_Black".to_owned());
            let (radar, sink, landed) = landing(15.0 * p);
            (instruments.radar_altitude, instruments.vertical_speed_indicator) = (radar, -sink);
            instruments.altitude = Some(1400.0 + radar);
            instruments.speed = 4.0 + sink;
            instruments.atmospheric_density = 1.2;
            state.is_landed = landed;
            state.gear = Some(match 15.0 * p {
                t if t < 7.0 => VehicleComponentDeploymentState::Retracted,
                t if t < 10.5 => VehicleComponentDeploymentState::Deploying,
                _ => VehicleComponentDeploymentState::Deployed,
            } as i32);
        }
        // Nothing recorded yet shows what the game sends for these, so each leaves out what a
        // small vehicle may lack.
        Scene::Ground => {
            v.name = "Tumbril Cyclone".to_owned();
            v.r#type = VehicleType::Ground as i32;
            v.health = Some(0.75 - 0.45 * p);
            (instruments.speed, instruments.quantum_fuel) = (18.0 + 4.0 * p, None);
            (instruments.boost, instruments.g_meter) = (None, None);
            (instruments.altitude, instruments.radar_altitude) = (Some(82.0), 1.1);
            instruments.atmospheric_density = 1.2;
            state.is_landed = true;
            state.gear = None;
            flight.settings = None;
            (v.annunciators, v.shields, v.quantum_travel, v.master_mode) = (None, None, None, None);
        }
        Scene::Gravlev => {
            v.name = "Drake Dragonfly".to_owned();
            v.r#type = VehicleType::Gravlev as i32;
            v.health = Some(0.35 - 0.25 * p);
            (instruments.speed, instruments.quantum_fuel) = (55.0, None);
            (instruments.altitude, instruments.radar_altitude) = (Some(60.0), 2.0);
            instruments.atmospheric_density = 1.0;
            state.gear = None;
            state.vtol = Some(VehicleComponentDeploymentState::Deploying as i32);
            settings.ifcs_core = assist(true);
            settings.ifcs_wind_compensation = assist(true);
            settings.ifcs_command_behaviour = assist(false);
            settings.ifcs_proximity_assist_landing = assist(true);
            settings.flight_light_amplification = true;
            v.shields = Some(VehicleShields {
                level: 0.5 - 0.45 * p,
                faces: vec![0.5 - 0.45 * p], // One bubble.
            });
            (v.quantum_travel, v.master_mode) = (None, None);
        }
        Scene::Boat => {
            v.name = "Test boat".to_owned();
            v.r#type = VehicleType::Boat as i32;
            v.health = Some(0.998); // Shown as 99%, never rounded up to 100%.
            (instruments.speed, instruments.quantum_fuel) = (9.0, None);
            (instruments.altitude, instruments.radar_altitude) = (Some(0.5), 0.5);
            instruments.atmospheric_density = 1.2;
            state.gear = None;
            v.shields = Some(VehicleShields {
                level: 0.5,
                faces: vec![0.8, 0.2], // Front and back only.
            });
            (v.quantum_travel, v.master_mode) = (None, None);
        }
        _ => {}
    }
    v
}

/// A fight, `seconds` in, timed like the author's recorded one: the HIT light for about a second at
/// each hit, the shields showing it 2 s later, and a missile light for 3 s. HIT, MISL, aft
/// shield, hull.
fn skirmish(seconds: f32) -> (bool, bool, f32, f32) {
    let t = seconds;
    let hit = [1.0, 4.0, 7.5, 14.0].iter().any(|start| (*start..start + 1.1).contains(&t));
    let missile = (10.0..13.0).contains(&t);
    let aft = match t {
        t if t < 3.0 => 1.0,
        t if t < 6.0 => 0.87,
        t if t < 9.5 => 0.74,
        t if t < 16.0 => 0.66,
        _ => 0.58,
    };
    let hull = if t < 9.5 { 1.0 } else { 0.97 };
    (hit, missile, aft, hull)
}

/// A landing, `seconds` in: height above ground, sink rate, landed. It climbs for a second (the
/// scene before ends near the ground), comes down from 150 m with the gear up, too fast between
/// 50 and 20 m, lowers the gear at 26 m and lands at 13.5 s.
fn landing(seconds: f32) -> (f32, f32, bool) {
    match seconds {
        t if t < 1.0 => (145.0 + 5.0 * t, -5.0, false),
        t if t < 6.0 => (150.0 - 20.0 * (t - 1.0), 20.0, false),
        t if t < 7.25 => (50.0 - 24.0 * (t - 6.0), 24.0, false),
        t if t < 13.5 => (20.0 - 3.2 * (t - 7.25), 3.2, false),
        _ => (0.4, 0.0, true),
    }
}

fn ship(scene: Scene, progress: f32) -> VehicleState {
    let flying = scene == Scene::Flight;
    VehicleState {
        name: match scene {
            Scene::Mining => "MISC Prospector",
            Scene::Salvage => "Drake Vulture",
            _ => "RSI Aurora Mk I MR",
        }
        .to_owned(),
        class_name: match scene {
            Scene::Mining => "MISC_Prospector",
            Scene::Salvage => "DRAK_Vulture",
            _ => "RSI_Aurora_MR",
        }
        .to_owned(),
        r#type: VehicleType::Spaceship as i32,
        lights_enabled: true,
        doors: Some(VehicleDoorState {
            open_state: DoorOpenState::Closed as i32,
            lock_state: DoorLockState::Locked as i32,
        }),
        annunciators: Some(VehicleAnnunciator {
            pwr: AnnunciatorState::Nominal as i32,
            wpn: AnnunciatorState::Nominal as i32,
            thr: AnnunciatorState::MajorOn as i32,
            shld: AnnunciatorState::Nominal as i32,
            cool: AnnunciatorState::MinorFlashing as i32,
            qdrv: AnnunciatorState::Nominal as i32,
            radr: AnnunciatorState::Nominal as i32,
            prox: AnnunciatorState::Off as i32,
            hit: AnnunciatorState::Off as i32,
            misl: AnnunciatorState::Off as i32, // A missile would put up the red alert; the skirmish has one.
        }),
        health: Some(0.94),
        flight: Some(VehicleFlight {
            state: Some(VehicleFlightState {
                gear: Some(match scene {
                    Scene::Mining if progress < 0.5 => VehicleComponentDeploymentState::Deploying,
                    Scene::Mining => VehicleComponentDeploymentState::Deployed,
                    _ => VehicleComponentDeploymentState::Retracted,
                } as i32),
                ..Default::default()
            }),
            settings: Some(flight_settings()),
            instruments: Some(VehicleFlightInstruments {
                speed: if flying { 220.0 } else { 12.0 } * progress,
                hydrogen_fuel: 1.0 - 0.6 * progress,
                quantum_fuel: Some(0.8),
                g_meter: Some(Gauge {
                    current: 1.0 + 3.0 * progress,
                    max: 5.2,
                }),
                boost: Some(VehicleThrusterBoost {
                    engaged: flying,
                    output: 1.0,
                    reserves: 1.0 - 0.9 * progress,
                    critical: progress > 0.9,
                }),
                altitude: flying.then_some(12_400.0),
                radar_altitude: if flying { 11_950.0 } else { f32::INFINITY },
                vertical_speed_indicator: -14.0 * progress,
                atmospheric_density: if scene == Scene::Salvage { 0.15 } else { 0.0 },
                heading: 90.0 + 30.0 * progress,
            }),
        }),
        power: Some(VehiclePowerState {
            powerplants: true,
            engines: true,
            weapons: !flying,
            coolers: true,
            life_support: true,
            gravity_generators: false,
            sensors: true,
            shield_generators: true,
            shield_emitters: true,
        }),
        shields: Some(VehicleShields {
            level: 1.0 - progress / 4.0,
            faces: vec![1.0 - progress, 1.0, 0.8, 0.4],
        }),
        master_mode: Some(VehicleMasterModeState {
            mode: VehicleMasterMode::Navigation as i32,
            spooled: progress > 0.3,
        }),
        quantum_travel: Some(if flying {
            quantum_cycle(progress)
        } else {
            VehicleQuantumTravel {
                state: QuantumTravelState::Idle as i32,
                spool_ratio: 1.0, // Spooled, with no target to calibrate on.
                ..Default::default()
            }
        }),
        ..Default::default()
    }
}

/// A whole jump in one 5 s scene, with what the author's recordings showed: a moment of idle with spool and
/// calibration full straight after arrival, a cooldown in which spool drops to 0 and refills at the
/// game's rate, then calibration full before spool. It ends ready to jump, so the QT view, which
/// appears 0.75 s into the scene, shows that too. The arrival time runs fast, from 14 s to 0.
fn quantum_cycle(p: f32) -> VehicleQuantumTravel {
    use QuantumTravelState::{Aligning, Cooldown, Idle, Traveling};
    let part = |from: f32, to: f32| ((p - from) / (to - from)).clamp(0.0, 1.0);
    let seconds = |from: f32| (p - from) * (FRAMES_PER_SCENE as f32 / 20.0);
    let refilled = 0.097 * 0.54 * (FRAMES_PER_SCENE as f32 / 20.0); // Spool when the cooldown ends.
    let (state, spool, calibration) = match p {
        p if p < 0.02 => (Aligning, 1.0, 1.0),
        p if p < 0.20 => (Traveling, 1.0, 1.0),
        p if p < 0.28 => (Idle, 1.0, 1.0),
        p if p < 0.82 => (Cooldown, 0.097 * seconds(0.28), 0.0),
        p if p < 0.86 => (Idle, refilled + (1.0 - refilled) * part(0.82, 0.86), 1.0),
        _ => (Idle, 1.0, 1.0),
    };
    let traveling = state == Traveling;
    let left = 1.0 - part(0.02, 0.20);
    VehicleQuantumTravel {
        state: state as i32,
        spool_ratio: spool,
        calibration_ratio: calibration,
        destination: matches!(state, Aligning | Traveling).then(|| LocationName {
            id: "Hurston".to_owned(),
            display_name: "Hurston".to_owned(),
        }),
        eta_seconds: traveling.then_some(14.0 * left),
        remaining_distance_m: traveling.then_some(4.3e9 * f64::from(left * left)),
    }
}
