//! Maps the game's telemetry frames to the frame that the UI draws.

use sc_telemetry_client::{LifeEvent, LifeEvents, TrackedContract};
use sc_telemetry_proto::v1::{
    countermeasures::CountermeasureType, game_event::GameEventType, vehicle_annunciator::AnnunciatorState, ActorCrewRole,
    vehicle_door_state::{DoorLockState, DoorOpenState}, ActorLocomotionState, Availability, ActorOperatorMode, GameDebugInfo, GameState, Gauge, QuantumTravelState,
    TelemetryStreamResponse, VehicleAnnunciator, VehicleComponentDeploymentState,
    VehicleFlightInstruments, VehicleFlightSettings, VehicleMasterMode, VehiclePowerState, VehicleQuantumTravel,
    VehicleState, VehicleType, WeaponsFrame,
};
use serde::Serialize;

/// The game reports a radar altitude this large when there is no ground below.
const NO_RADAR_ALTITUDE_M: f32 = 1_000_000.0;
/// The game measures from its map of the ground. Where a ship stands far below that, it reports heights such as
/// -385 m, which say nothing about the ground below the ship.
const BELOW_THE_MAP_M: f32 = -5.0;
/// Below this air density, in kg/m³, the ship counts as in space. The SDK gives no limit; ours.
const SPACE_DENSITY: f32 = 0.0001;
/// Below this height over the ground, in metres, the ship counts as low. The SDK gives no limit; ours.
const LOW_ALTITUDE_M: f32 = 100.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum PlayerContext {
    Menu,
    OnFoot,
    Eva,
    Flight,
    Mining,
    Salvage,
    /// In a manned turret, or a gunner seat that sends weapons but no vehicle.
    Gunner,
}

/// `None` means that the game sent no data for the field, which is not the same as zero.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DashboardFrame {
    pub source: &'static str,
    pub context: PlayerContext,
    /// "menu", "loading" or "in_game". `None` before the game says.
    pub game_state: Option<&'static str>,
    /// The seat's operator mode, which is separate from the ship's master mode.
    pub operator_mode: Option<&'static str>,
    pub balance: Option<i64>,
    pub location: Option<String>,
    /// The star system, the body and so on down to `location`, for the route planner's start.
    pub location_within: Vec<String>,
    pub armistice_zone: bool,
    /// The player's health. The vehicle's is in `ship`.
    pub health: Option<u8>,
    pub oxygen: Option<u8>,
    pub hunger: Option<u8>,
    pub thirst: Option<u8>,
    pub heart_rate: Option<f32>,
    pub body_temperature: Option<f32>,
    pub environment: Option<Environment>,
    pub speed_ms: Option<f32>,
    pub hydro_fuel: Option<u8>,
    pub qt_fuel: Option<u8>,
    /// Forward, aft, port, starboard.
    pub shields: [Option<u8>; 4],
    pub ship: Option<Ship>,
    pub weapons: Option<Weapons>,
    /// Only while the player has "Game Telemetry Debug Info" turned on in the game.
    pub performance: Option<Performance>,
    /// True while the game's pause menu is open.
    pub paused: bool,
    /// Who the player is and where they sit, while the game sends the player's state.
    pub pilot: Option<Pilot>,
    /// 0 sober, 1 mildly intoxicated, 2 intoxicated, 3 overdosed.
    pub intoxication: Option<i32>,
    /// Night vision of a manned turret, only while the player operates one.
    pub turret_night_vision: Option<bool>,
    /// True in a frame whose events say that the player was downed.
    pub downed: bool,
    /// Counts deaths and revivals, so that the UI sees each one. See [`DashboardFrame::with_life`].
    pub life_seq: u64,
    /// "died" or "revived": the newest of those events.
    pub life: Option<&'static str>,
    /// The contract that the player tracks. See [`DashboardFrame::with_contract`].
    pub contract: Option<Contract>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Pilot {
    /// `None` until the server sends it.
    pub name: Option<String>,
    /// As the HUD shows it, in the jurisdiction the player is in. 0 when none.
    pub crime_stat: u32,
    pub jurisdiction: Option<String>,
    /// "pilot", "gunner" or "crew", only while seated. The seat's name is not passed on: the game
    /// sends its internal entity name (such as "RSI_Galaxy_Pilot_SeatDashboard_100000000006").
    pub crew_role: Option<&'static str>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Contract {
    /// The contract definition's id, the same as in the game's log. Empty when it has none.
    pub definition: String,
    pub title: String,
    pub giver: String,
    pub objective: Option<String>,
    pub completed: u32,
    pub total: u32,
    pub seconds_left: Option<i64>,
}

/// The game refreshes these about once a second.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Performance {
    pub fps: f32,
    pub main_thread_ms: f32,
    pub render_thread_ms: f32,
    pub gpu_ms: Option<f32>,
    pub vram_used_mb: Option<u32>,
    pub vram_budget_mb: Option<u32>,
    pub ping_ms: Option<f32>,
    pub packet_loss_percent: Option<f32>,
    pub server_fps: Option<f32>,
    pub server_slowest_frame_ms: Option<f32>,
    pub shard: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Environment {
    pub temperature: f32,
    pub radiation: f32,
    pub breathable: bool,
    pub pressure_atm: Option<f32>,
    pub gravity: Option<f32>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Ship {
    pub name: String,
    /// The game's internal class, such as "DRAK_Cutlass_Black": the key for the cargo grid lookup.
    pub class_name: Option<String>,
    pub manufacturer: Option<String>,
    pub kind: Option<&'static str>,
    /// "Landed", "Space", "Low altitude" or "Atmosphere", from our own limits above.
    pub phase: Option<&'static str>,
    /// Only near a planet or moon: elsewhere the game goes on sending the last one.
    pub heading: Option<f32>,
    /// In kg/m³.
    pub air_density: Option<f32>,
    pub vtol: Option<&'static str>,
    pub transformation: Option<&'static str>,
    /// Light amplification on the canopy and cockpit windows.
    pub night_vision: Option<bool>,
    /// One figure for the whole vehicle. The game sends no armour or per-component health.
    pub health: Option<u8>,
    pub conditions: Option<Conditions>,
    pub lights: bool,
    pub doors: Option<&'static str>,
    pub doors_locked: Option<bool>,
    pub master_mode: Option<&'static str>,
    pub mode_spooling: bool,
    pub landed: Option<bool>,
    pub gear: Option<&'static str>,
    pub altitude_m: Option<f32>,
    pub radar_altitude_m: Option<f32>,
    pub vertical_speed_ms: Option<f32>,
    pub g_force: Option<f32>,
    pub g_peak: Option<f32>,
    pub boost: Option<Boost>,
    pub power: Option<Power>,
    pub quantum: Option<Quantum>,
    pub assists: Option<Assists>,
}

/// Whether each flight assist is active. `None` means that the pilot cannot switch it on this ship.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Assists {
    pub coupled: Option<bool>,
    pub cruise: Option<bool>,
    pub g_safe: Option<bool>,
    pub speed_limiter: Option<bool>,
    pub gravity_compensation: Option<bool>,
    pub proximity_assist: Option<bool>,
    pub stability: Option<bool>,
    pub esp: Option<bool>,
    pub ifcs_core: Option<bool>,
    pub wind_compensation: Option<bool>,
    pub command_behaviour: Option<bool>,
    pub proximity_assist_landing: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Boost {
    pub reserves: u8,
    pub engaged: bool,
    pub critical: bool,
}

/// The ship's warning lights: "ok", "off", "minor" or "major".
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Conditions {
    pub power: Option<&'static str>,
    pub weapons: Option<&'static str>,
    pub thrusters: Option<&'static str>,
    pub shields: Option<&'static str>,
    pub cooling: Option<&'static str>,
    pub quantum: Option<&'static str>,
    pub radar: Option<&'static str>,
    pub proximity: Option<&'static str>,
    pub hit: Option<&'static str>,
    pub missile: Option<&'static str>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Weapons {
    pub group: String,
    pub list: Vec<Weapon>,
    /// `None` when the ship has no pod of that type.
    pub decoys: Option<u32>,
    pub noise: Option<u32>,
    pub aiming: Option<Aiming>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Aiming {
    pub gimbals_locked: bool,
    pub staggered_fire: bool,
    pub lag_pips: bool,
    pub single_pip: bool,
    pub precision_lines: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Weapon {
    pub name: String,
    pub powered: bool,
    pub ready: bool,
}

/// The game reports only on or off for each system, not how much power it gets.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Power {
    pub powerplants: bool,
    pub engines: bool,
    pub weapons: bool,
    pub shield_generators: bool,
    pub shield_emitters: bool,
    pub coolers: bool,
    pub life_support: bool,
    pub gravity_generators: bool,
    pub sensors: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Quantum {
    pub state: Option<&'static str>,
    pub spool: u8,
    pub calibration: u8,
    pub destination: Option<String>,
    pub eta_seconds: Option<f32>,
    pub remaining_m: Option<f64>,
}

impl DashboardFrame {
    pub fn new(frame: &TelemetryStreamResponse, source: &'static str) -> Self {
        let actor = frame.actor.as_ref();
        let vitals = actor.and_then(|a| a.vitals.as_ref());
        let location = actor
            .and_then(|a| a.state.as_ref())
            .and_then(|s| s.location.as_ref());
        let vehicle = frame.vehicle.as_ref().and_then(|v| v.state.as_ref());
        let instruments = vehicle.and_then(instruments);

        Self {
            source,
            context: context(frame),
            game_state: frame.game.as_ref().and_then(|g| match g.state() {
                GameState::Unspecified => None,
                GameState::FrontEnd => Some("menu"),
                GameState::Loading => Some("loading"),
                GameState::InGame => Some("in_game"),
            }),
            operator_mode: actor
                .and_then(|a| a.state.as_ref())
                .and_then(|s| operator_mode(s.operator_mode())),
            balance: actor
                .and_then(|a| a.state.as_ref())
                .map(|s| s.uec_balance)
                .filter(|balance| *balance != 0), // The SDK says that 0 means unknown.
            location: location
                .and_then(|l| l.hierarchy.last()) // Outermost first, so the last is the most local.
                .map(|name| name.display_name.clone()),
            location_within: location
                .map(|l| l.hierarchy.iter().map(|name| name.display_name.clone()).collect())
                .unwrap_or_default(),
            armistice_zone: location.is_some_and(|l| l.armistice_zone),
            health: vitals.and_then(|v| v.health.as_ref()).and_then(gauge),
            oxygen: vitals.and_then(|v| v.oxygen.as_ref()).and_then(gauge),
            hunger: vitals.and_then(|v| v.hunger.as_ref()).and_then(gauge),
            thirst: vitals.and_then(|v| v.thirst.as_ref()).and_then(gauge),
            heart_rate: vitals.map(|v| v.heart_rate),
            body_temperature: vitals
                .and_then(|v| v.body_temperature.as_ref())
                .map(|t| t.current),
            environment: actor
                .and_then(|a| a.environment.as_ref())
                .map(|e| Environment {
                    temperature: e.external_temperature,
                    radiation: e.ambient_radiation_rate,
                    breathable: e.breathable_atmosphere,
                    pressure_atm: vitals.map(|v| v.pressure),
                    gravity: vitals.map(|v| v.gravity),
                }),
            speed_ms: instruments.map(|i| i.speed.abs()),
            hydro_fuel: instruments
                .map(|i| i.hydrogen_fuel)
                // With the engines off the game sends 0 until the ship's systems are up (seen in
                // every ship recorded), so an exact 0 then is no reading, not an empty tank.
                .filter(|fuel| *fuel != 0.0 || vehicle.and_then(|v| v.power.as_ref()).is_none_or(|p| p.engines))
                .map(percent),
            qt_fuel: instruments.and_then(|i| i.quantum_fuel).map(percent),
            shields: vehicle
                .and_then(|v| v.shields.as_ref())
                .map_or([None; 4], |s| shield_faces(&s.faces)),
            ship: vehicle.map(ship),
            weapons: frame.weapons.as_ref().map(weapons),
            performance: frame
                .game
                .as_ref()
                .and_then(|g| g.debug.as_ref())
                .map(performance),
            contract: None,
            paused: frame.game.as_ref().is_some_and(|g| g.menu_open),
            pilot: actor.and_then(|a| a.state.as_ref()).map(|s| Pilot {
                name: Some(s.player_name.clone()).filter(|name| !name.is_empty()),
                crime_stat: s.crime_stat,
                jurisdiction: s
                    .location
                    .as_ref()
                    .and_then(|l| l.jurisdiction.as_ref())
                    .map(|j| j.display_name.clone()),
                crew_role: match s.crew_role() {
                    ActorCrewRole::Unspecified => None,
                    ActorCrewRole::Pilot => Some("pilot"),
                    ActorCrewRole::Gunner => Some("gunner"),
                    ActorCrewRole::Crew => Some("crew"),
                },
            }),
            intoxication: vitals.map(|v| v.intoxication_level),
            turret_night_vision: frame.turret.as_ref().map(|t| t.light_amplification),
            downed: frame.events.as_ref().is_some_and(|e| {
                e.events.iter().any(|event| event.r#type() == GameEventType::ActorDowned)
            }),
            life_seq: 0,
            life: None,
        }
    }

    /// Adds the death and revival counter, which the client keeps, because a frame can be skipped.
    pub fn with_life(mut self, life: &LifeEvents) -> Self {
        self.life_seq = life.seq;
        self.life = life.last.map(|event| match event {
            LifeEvent::Died => "died",
            LifeEvent::Revived => "revived",
        });
        self
    }

    /// Adds the tracked contract. The game sends its details only when they change, so they come
    /// from the client, which keeps them.
    pub fn with_contract(
        mut self,
        frame: &TelemetryStreamResponse,
        tracked: Option<&TrackedContract>,
    ) -> Self {
        let now = frame.header.as_ref().map(|h| h.game_time_unix_ms);
        self.contract = tracked.and_then(|t| t.details.as_ref()).map(|d| Contract {
            definition: d.contract_id.clone(),
            title: d.title.clone(),
            giver: d.giver_name.clone(),
            objective: d.current_objective.as_ref().map(|o| o.text.clone()),
            completed: d.objectives_completed,
            total: d.objectives_total,
            seconds_left: d
                .ends_at_unix_ms
                .zip(now)
                .map(|(end, now)| (end - now).max(0) / 1000),
        });
        self
    }
}

fn operator_mode(mode: ActorOperatorMode) -> Option<&'static str> {
    match mode {
        ActorOperatorMode::Unspecified | ActorOperatorMode::Inactive => None,
        ActorOperatorMode::Flight => Some("flight"),
        ActorOperatorMode::Combat => Some("guns"),
        ActorOperatorMode::Turret => Some("turret"),
        ActorOperatorMode::Missile => Some("missiles"),
        ActorOperatorMode::Scanning => Some("scan"),
        ActorOperatorMode::Mining => Some("mining"),
        ActorOperatorMode::QuantumNavigation => Some("quantum"),
        ActorOperatorMode::Refuel => Some("refuel"),
        ActorOperatorMode::Salvage => Some("salvage"),
    }
}

fn assists(settings: &VehicleFlightSettings) -> Assists {
    let active = |assist: &Option<Availability>| {
        assist
            .as_ref()
            .filter(|a| a.enabled || a.active)
            .map(|a| a.active)
    };
    Assists {
        coupled: active(&settings.ifcs_coupled),
        cruise: active(&settings.ifcs_cruise_mode),
        g_safe: active(&settings.ifcs_g_safe),
        speed_limiter: active(&settings.ifcs_speed_limiter),
        gravity_compensation: active(&settings.ifcs_gravity_compensation),
        proximity_assist: active(&settings.ifcs_proximity_assist),
        stability: active(&settings.ifcs_stability),
        esp: active(&settings.ifcs_esp),
        ifcs_core: active(&settings.ifcs_core),
        wind_compensation: active(&settings.ifcs_wind_compensation),
        command_behaviour: active(&settings.ifcs_command_behaviour),
        proximity_assist_landing: active(&settings.ifcs_proximity_assist_landing),
    }
}

fn performance(debug: &GameDebugInfo) -> Performance {
    Performance {
        fps: debug.fps,
        main_thread_ms: debug.main_thread_ms,
        render_thread_ms: debug.render_thread_ms,
        gpu_ms: debug.gpu_ms,
        vram_used_mb: debug.vram.as_ref().map(|v| v.used_mb),
        vram_budget_mb: debug.vram.as_ref().map(|v| v.budget_mb),
        ping_ms: debug.network.as_ref().map(|n| n.ping_ms),
        packet_loss_percent: debug.network.as_ref().map(|n| n.packet_loss_percent),
        server_fps: debug.server.as_ref().map(|s| s.fps),
        server_slowest_frame_ms: debug.server.as_ref().map(|s| s.max_frame_time_ms),
        // The live game has sent only the ID so far.
        shard: debug.shard_name.clone().or_else(|| debug.shard_id.clone()),
    }
}

fn context(frame: &TelemetryStreamResponse) -> PlayerContext {
    let in_game = frame
        .game
        .as_ref()
        .is_some_and(|g| g.state() == GameState::InGame);
    if !in_game {
        return PlayerContext::Menu;
    }

    let state = frame.actor.as_ref().and_then(|a| a.state.as_ref());
    let mode = state.map(|s| s.operator_mode());
    if mode == Some(ActorOperatorMode::Mining) {
        PlayerContext::Mining
    } else if mode == Some(ActorOperatorMode::Salvage) {
        PlayerContext::Salvage
    } else if frame.vehicle.is_some() {
        PlayerContext::Flight
    } else if frame.turret.is_some()
        || (state.map(|s| s.crew_role()) == Some(ActorCrewRole::Gunner) && frame.weapons.is_some())
    {
        PlayerContext::Gunner
    } else {
        match state.map(|s| s.locomotion()) {
            None => PlayerContext::Menu,
            Some(ActorLocomotionState::Eva) => PlayerContext::Eva,
            // Includes passengers and gunners: without vehicle data, only their vitals can be shown.
            Some(_) => PlayerContext::OnFoot,
        }
    }
}

fn instruments(vehicle: &VehicleState) -> Option<&VehicleFlightInstruments> {
    vehicle.flight.as_ref()?.instruments.as_ref()
}

fn ship(vehicle: &VehicleState) -> Ship {
    let instruments = instruments(vehicle);
    let state = vehicle.flight.as_ref().and_then(|f| f.state.as_ref());
    let g_meter = instruments.and_then(|i| i.g_meter.as_ref());

    let settings = vehicle.flight.as_ref().and_then(|f| f.settings.as_ref());
    let landed = state.map(|s| s.is_landed);
    Ship {
        name: vehicle.name.clone(),
        class_name: Some(vehicle.class_name.clone()).filter(|c| !c.is_empty()),
        manufacturer: Some(vehicle.manufacturer.clone()).filter(|m| !m.is_empty()),
        phase: instruments.map(|i| phase(landed, i)),
        // Seen on a moon: a vertical speed without an altitude. In open space there is neither.
        heading: instruments.filter(|i| i.altitude.is_some() || i.vertical_speed_indicator != 0.0).map(|i| i.heading),
        air_density: instruments.map(|i| i.atmospheric_density),
        vtol: state.and_then(|s| s.vtol.map(|_| s.vtol())).and_then(|v| deployment(v, SWITCHED)),
        transformation: state
            .and_then(|s| s.transformation.map(|_| s.transformation()))
            .and_then(|t| deployment(t, SWITCHED)),
        night_vision: settings.map(|s| s.flight_light_amplification),
        kind: match vehicle.r#type() {
            VehicleType::Unspecified => None,
            VehicleType::Spaceship => Some("spaceship"),
            VehicleType::Ground => Some("ground"),
            VehicleType::Gravlev => Some("gravlev"),
            VehicleType::Boat => Some("boat"),
        },
        health: vehicle.health.map(hull_percent),
        conditions: vehicle.annunciators.as_ref().map(conditions),
        lights: vehicle.lights_enabled,
        doors: vehicle.doors.as_ref().and_then(|d| match d.open_state() {
            DoorOpenState::Unspecified => None,
            DoorOpenState::Opened => Some("Open"),
            DoorOpenState::Closed => Some("Closed"),
        }),
        doors_locked: vehicle.doors.as_ref().and_then(|d| match d.lock_state() {
            DoorLockState::Unspecified => None,
            DoorLockState::Unlocked => Some(false),
            DoorLockState::Locked => Some(true),
        }),
        master_mode: vehicle.master_mode.as_ref().and_then(|m| match m.mode() {
            VehicleMasterMode::Unspecified => None,
            VehicleMasterMode::Navigation => Some("NAV"),
            VehicleMasterMode::Scm => Some("SCM"),
            VehicleMasterMode::Stealth => Some("Stealth"),
        }),
        mode_spooling: vehicle.master_mode.as_ref().is_some_and(|m| !m.spooled),
        landed,
        gear: state.and_then(|s| deployment(s.gear(), ["Up", "Lowering", "Down", "Raising"])),
        altitude_m: instruments.and_then(|i| i.altitude),
        radar_altitude_m: instruments
            .map(|i| i.radar_altitude)
            .filter(|altitude| (BELOW_THE_MAP_M..NO_RADAR_ALTITUDE_M).contains(altitude)), // Also drops NaN.
        vertical_speed_ms: instruments.map(|i| i.vertical_speed_indicator),
        g_force: g_meter.map(|g| g.current),
        g_peak: g_meter.map(|g| g.max),
        boost: instruments.and_then(|i| i.boost.as_ref()).map(|b| Boost {
            reserves: percent(b.reserves),
            engaged: b.engaged,
            critical: b.critical,
        }),
        power: vehicle.power.as_ref().map(power),
        quantum: vehicle.quantum_travel.as_ref().map(quantum),
        assists: settings.map(assists),
    }
}

/// Words for retracted, deploying, deployed and retracting.
const SWITCHED: [&str; 4] = ["Off", "Turning on", "On", "Turning off"];

fn deployment(state: VehicleComponentDeploymentState, words: [&'static str; 4]) -> Option<&'static str> {
    match state {
        VehicleComponentDeploymentState::Unspecified => None,
        VehicleComponentDeploymentState::Retracted => Some(words[0]),
        VehicleComponentDeploymentState::Deploying => Some(words[1]),
        VehicleComponentDeploymentState::Deployed => Some(words[2]),
        VehicleComponentDeploymentState::Retracting => Some(words[3]),
    }
}

fn phase(landed: Option<bool>, instruments: &VehicleFlightInstruments) -> &'static str {
    if landed == Some(true) {
        "Landed"
    } else if instruments.atmospheric_density < SPACE_DENSITY {
        "Space"
    } else if (BELOW_THE_MAP_M..LOW_ALTITUDE_M).contains(&instruments.radar_altitude) {
        "Low altitude"
    } else {
        "Atmosphere"
    }
}

fn conditions(lights: &VehicleAnnunciator) -> Conditions {
    let condition = |state| match state {
        AnnunciatorState::Unspecified => None,
        AnnunciatorState::Nominal => Some("ok"),
        AnnunciatorState::Off => Some("off"),
        AnnunciatorState::MinorFlashing | AnnunciatorState::MinorOn => Some("minor"),
        AnnunciatorState::MajorFlashing | AnnunciatorState::MajorOn => Some("major"),
    };
    Conditions {
        power: condition(lights.pwr()),
        weapons: condition(lights.wpn()),
        thrusters: condition(lights.thr()),
        shields: condition(lights.shld()),
        cooling: condition(lights.cool()),
        quantum: condition(lights.qdrv()),
        radar: condition(lights.radr()),
        proximity: condition(lights.prox()),
        hit: condition(lights.hit()),
        missile: condition(lights.misl()),
    }
}

fn weapons(frame: &WeaponsFrame) -> Weapons {
    let charges = |kind| {
        let mut pods = frame
            .countermeasures
            .iter()
            .filter(|pod| pod.r#type() == kind)
            .map(|pod| pod.amount)
            .peekable();
        pods.peek().is_some().then(|| pods.sum())
    };
    Weapons {
        group: frame.preset_name.clone(),
        list: frame
            .weapons
            .iter()
            .map(|w| Weapon {
                name: w.name.clone(),
                powered: w.is_powered,
                ready: w.ready_to_fire,
            })
            .collect(),
        decoys: charges(CountermeasureType::Decoy),
        noise: charges(CountermeasureType::Noise),
        aiming: frame.settings.as_ref().map(|s| Aiming {
            gimbals_locked: s.gimbals_locked,
            staggered_fire: s.staggered_fire,
            lag_pips: s.use_lag_pips,
            single_pip: s.use_single_pips,
            precision_lines: s.precision_lines,
        }),
    }
}

fn power(power: &VehiclePowerState) -> Power {
    Power {
        powerplants: power.powerplants,
        engines: power.engines,
        weapons: power.weapons,
        shield_generators: power.shield_generators,
        shield_emitters: power.shield_emitters,
        coolers: power.coolers,
        life_support: power.life_support,
        gravity_generators: power.gravity_generators,
        sensors: power.sensors,
    }
}

fn quantum(travel: &VehicleQuantumTravel) -> Quantum {
    Quantum {
        state: match travel.state() {
            QuantumTravelState::Unspecified => None,
            QuantumTravelState::Off => Some("Off"),
            QuantumTravelState::Idle => Some("Ready"),
            QuantumTravelState::Aligning => Some("Aligning"),
            QuantumTravelState::Traveling => Some("Traveling"),
            QuantumTravelState::Cooldown => Some("Cooling down"),
        },
        spool: percent(travel.spool_ratio),
        calibration: percent(travel.calibration_ratio),
        destination: travel.destination.as_ref().map(|d| d.display_name.clone()),
        eta_seconds: travel.eta_seconds,
        remaining_m: travel.remaining_distance_m,
    }
}

fn percent(ratio: f32) -> u8 {
    (ratio.clamp(0.0, 1.0) * 100.0).round() as u8
}

/// Never rounds a damaged hull up to 100%.
fn hull_percent(ratio: f32) -> u8 {
    let shown = percent(ratio);
    if ratio < 0.9995 {
        shown.min(99)
    } else {
        shown
    }
}

fn gauge(gauge: &Gauge) -> Option<u8> {
    (gauge.max > 0.0).then(|| percent(gauge.current / gauge.max))
}

/// The game sends 1 face (bubble), 2 (front, back) or 4 (front, back, left, right).
fn shield_faces(faces: &[f32]) -> [Option<u8>; 4] {
    match *faces {
        [all] => [Some(percent(all)); 4],
        [front, back] => [Some(percent(front)), Some(percent(back)), None, None],
        [front, back, left, right] => [front, back, left, right].map(|f| Some(percent(f))),
        _ => [None; 4],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mock::{self, frame, Scene};
    use sc_telemetry_client::ContractLatch;
    use sc_telemetry_proto::v1::FrameHeader;

    #[test]
    fn each_scene_maps_to_its_context() {
        for (scene, expected) in [
            (Scene::OnFoot, PlayerContext::OnFoot),
            (Scene::Eva, PlayerContext::Eva),
            (Scene::Flight, PlayerContext::Flight),
            (Scene::Mining, PlayerContext::Mining),
            (Scene::Salvage, PlayerContext::Salvage),
            (Scene::Injured, PlayerContext::OnFoot),
            (Scene::EvaCritical, PlayerContext::Eva),
            (Scene::Skirmish, PlayerContext::Flight),
            (Scene::Combat, PlayerContext::Flight),
            (Scene::Landing, PlayerContext::Flight),
            (Scene::Gunner, PlayerContext::Gunner),
            (Scene::Ground, PlayerContext::Flight),
            (Scene::Gravlev, PlayerContext::Flight),
            (Scene::Boat, PlayerContext::Flight),
            (Scene::Sparse, PlayerContext::Flight),
            (Scene::Loading, PlayerContext::Menu),
        ] {
            assert_eq!(DashboardFrame::new(&frame(scene, 0.0), "MOCK").context, expected);
        }
        assert_eq!(mock::SCENES.len(), 16);
    }

    #[test]
    fn zero_hydrogen_with_the_engines_off_is_no_reading() {
        let with = |fuel: f32, engines: bool| {
            let mut raw = frame(Scene::Flight, 0.5);
            let ship = raw.vehicle.as_mut().unwrap().state.as_mut().unwrap();
            ship.flight.as_mut().unwrap().instruments.as_mut().unwrap().hydrogen_fuel = fuel;
            ship.power.as_mut().unwrap().engines = engines;
            DashboardFrame::new(&raw, "MOCK").hydro_fuel
        };
        assert_eq!(with(0.0, false), None, "the game sends 0 until the ship's systems are up");
        assert_eq!(with(0.94, false), Some(94), "a real reading still shows with the engines off");
        assert_eq!(with(0.0, true), Some(0), "an empty tank with the engines on is real");
    }

    #[test]
    fn test_scenes_reach_danger() {
        let end = |scene| DashboardFrame::new(&frame(scene, 0.99), "MOCK");
        let (injured, eva) = (end(Scene::Injured), end(Scene::EvaCritical));
        assert!(injured.health.unwrap() <= 25 && injured.body_temperature.unwrap() >= 39.0);
        assert!(eva.oxygen.unwrap() <= 25 && eva.body_temperature.unwrap() <= 35.0);

        let combat = end(Scene::Combat);
        let ship = combat.ship.as_ref().unwrap();
        assert!(ship.health.unwrap() <= 25);
        assert_eq!(ship.conditions.as_ref().unwrap().hit, Some("major"));
        assert_eq!(combat.shields[0], Some(0));
        let weapons = combat.weapons.unwrap();
        assert_eq!((weapons.decoys, weapons.noise), (Some(0), Some(0)));

        for (scene, kind) in [(Scene::Ground, "ground"), (Scene::Gravlev, "gravlev"), (Scene::Boat, "boat")] {
            assert_eq!(end(scene).ship.unwrap().kind, Some(kind));
        }
        assert_eq!(end(Scene::Gravlev).shields, [Some(5); 4], "one bubble fills all four faces");
        assert_eq!(end(Scene::Boat).shields[2], None);
        assert_eq!(end(Scene::Boat).ship.unwrap().health, Some(99));

        let phase = |scene| end(scene).ship.unwrap().phase;
        assert_eq!(phase(Scene::Flight), Some("Space"));
        assert_eq!(phase(Scene::Combat), Some("Low altitude"));
        assert_eq!(phase(Scene::Ground), Some("Landed"));
        assert_eq!(phase(Scene::Landing), Some("Landed"));
        // The skirmish: no hit at the start, a hit at 1 s, the missile at 11 s, quiet at the end.
        let lights = |p| DashboardFrame::new(&frame(Scene::Skirmish, p), "MOCK").ship.unwrap().conditions.unwrap();
        assert_eq!((lights(0.0).hit, lights(0.0).missile), (Some("ok"), Some("ok")));
        assert_eq!(lights(0.06).hit, Some("major"));
        assert_eq!((lights(0.55).hit, lights(0.55).missile), (Some("ok"), Some("major")));
        assert_eq!(lights(0.99).hit, Some("ok"));
        let landing = |p| DashboardFrame::new(&frame(Scene::Landing, p), "MOCK").ship.unwrap();
        let start = landing(0.0);
        assert_eq!((start.gear, start.radar_altitude_m, start.vertical_speed_ms), (Some("Up"), Some(145.0), Some(5.0)));
        assert_eq!(landing(0.5).gear, Some("Lowering"));
        assert_eq!((end(Scene::Landing).ship.unwrap().gear, end(Scene::Landing).ship.unwrap().landed), (Some("Down"), Some(true)));
        assert_eq!(phase(Scene::Salvage), Some("Atmosphere"));
        assert_eq!(end(Scene::Gravlev).ship.unwrap().vtol, Some("Turning on"));
        assert!(end(Scene::Boat).paused);
        let gunner = end(Scene::Gunner);
        assert_eq!(gunner.turret_night_vision, Some(true));
        assert_eq!(gunner.pilot.unwrap().crew_role, Some("gunner"));
        assert!(DashboardFrame::new(&frame(Scene::Injured, 0.5), "MOCK").downed);
        assert!(!DashboardFrame::new(&frame(Scene::Injured, 0.49), "MOCK").downed);

        let sparse = end(Scene::Sparse);
        assert_eq!((sparse.health, sparse.balance, sparse.performance), (None, None, None));
        assert_eq!(sparse.ship.unwrap().kind, None);
    }

    #[test]
    fn loading_is_menu_even_with_a_vehicle() {
        let mut loading = frame(Scene::Flight, 0.0);
        loading.game.as_mut().unwrap().set_state(GameState::Loading);
        assert_eq!(context(&loading), PlayerContext::Menu);
        assert_eq!(DashboardFrame::new(&loading, "MOCK").game_state, Some("loading"));
    }

    #[test]
    fn missing_data_is_none_not_zero() {
        let on_foot = DashboardFrame::new(&frame(Scene::OnFoot, 0.0), "MOCK");
        assert_eq!(on_foot.health, Some(100));
        assert_eq!(on_foot.speed_ms, None);
        assert_eq!(on_foot.hydro_fuel, None);
        assert_eq!(on_foot.shields, [None; 4]);

        let empty = DashboardFrame::new(&TelemetryStreamResponse::default(), "LIVE");
        assert_eq!(empty.context, PlayerContext::Menu);
        assert_eq!(empty.health, None);
    }

    #[test]
    fn shield_layouts_map_to_four_faces() {
        assert_eq!(shield_faces(&[0.5]), [Some(50); 4]);
        assert_eq!(shield_faces(&[1.0, 0.25]), [Some(100), Some(25), None, None]);
        assert_eq!(
            shield_faces(&[1.0, 0.75, 0.5, 0.25]),
            [Some(100), Some(75), Some(50), Some(25)]
        );
        assert_eq!(shield_faces(&[]), [None; 4]);
    }

    #[test]
    fn system_conditions_and_weapons_are_mapped() {
        let flight = DashboardFrame::new(&frame(Scene::Flight, 0.0), "MOCK");
        let conditions = flight.ship.unwrap().conditions.unwrap();
        assert_eq!(conditions.power, Some("ok"));
        assert_eq!(conditions.cooling, Some("minor"));
        assert_eq!(conditions.thrusters, Some("major"));
        assert_eq!(conditions.missile, Some("off"));

        let weapons = flight.weapons.unwrap();
        assert_eq!(weapons.list.len(), 3);
        assert_eq!(weapons.decoys, Some(36), "pods of one type are added up");
        assert_eq!(weapons.noise, None, "no pod is not the same as an empty pod");
    }

    #[test]
    fn performance_is_none_without_debug_info_or_a_server() {
        let mut flight = frame(Scene::Flight, 0.0);
        let shown = DashboardFrame::new(&flight, "MOCK").performance.unwrap();
        assert_eq!(shown.fps, 72.0);
        assert_eq!(shown.server_fps, Some(28.0));
        assert_eq!(shown.vram_budget_mb, Some(12_288));

        let game = flight.game.as_mut().unwrap();
        let debug = game.debug.as_mut().unwrap();
        (debug.network, debug.server) = (None, None);
        (debug.shard_name, debug.shard_id) = (None, Some("pub_test_010".into()));
        let offline = DashboardFrame::new(&flight, "MOCK").performance.unwrap();
        assert_eq!((offline.ping_ms, offline.server_fps), (None, None));
        assert_eq!(offline.shard.as_deref(), Some("pub_test_010"));

        flight.game.as_mut().unwrap().debug = None;
        assert_eq!(DashboardFrame::new(&flight, "MOCK").performance, None);
    }

    #[test]
    fn modes_balance_and_assists_are_mapped() {
        let mut flight = frame(Scene::Flight, 0.0);
        let shown = DashboardFrame::new(&flight, "MOCK");
        assert_eq!(shown.operator_mode, Some("quantum"), "the seat stays in QT through a jump, as in the game");
        let ground = DashboardFrame::new(&frame(Scene::Ground, 0.0), "MOCK");
        assert_eq!(ground.operator_mode, Some("flight"));
        assert_eq!(shown.balance, Some(1_234_567));
        let assists = shown.ship.unwrap().assists.unwrap();
        assert_eq!(assists.coupled, Some(true));
        assert_eq!(assists.proximity_assist, Some(false));
        assert_eq!(assists.cruise, None, "not switchable is not the same as off");
        assert!(shown.weapons.unwrap().aiming.unwrap().gimbals_locked);

        flight.actor.as_mut().unwrap().state.as_mut().unwrap().uec_balance = 0;
        assert_eq!(DashboardFrame::new(&flight, "MOCK").balance, None);
    }

    #[test]
    fn contract_details_are_kept_between_frames() {
        let mut first = frame(Scene::Flight, 0.0);
        first.header = Some(FrameHeader {
            game_time_unix_ms: mock::CONTRACT_END_MS - 90_000,
            ..Default::default()
        });
        let mut later = first.clone();
        let state = later.actor.as_mut().unwrap().state.as_mut().unwrap();
        state.tracked_contract.as_mut().unwrap().details = None;

        let mut latch = ContractLatch::default();
        latch.absorb(&first);
        latch.absorb(&later);
        let shown = DashboardFrame::new(&later, "MOCK").with_contract(&later, latch.current());
        let contract = shown.contract.unwrap();
        assert_eq!(contract.definition, "mock");
        assert_eq!(contract.title, "Mock bounty");
        assert_eq!(contract.seconds_left, Some(90));

        later.actor.as_mut().unwrap().state.as_mut().unwrap().tracked_contract = None;
        latch.absorb(&later);
        let shown = DashboardFrame::new(&later, "MOCK").with_contract(&later, latch.current());
        assert_eq!(shown.contract, None);
    }

    #[test]
    fn out_of_range_values_are_safe() {
        assert_eq!(percent(1.7), 100);
        assert_eq!(percent(-1.0), 0);
        assert_eq!(hull_percent(1.0), 100);
        assert_eq!(hull_percent(0.998), 99);
        assert_eq!(hull_percent(0.94), 94);
        assert_eq!(gauge(&Gauge { current: 5.0, max: 0.0 }), None);
    }

    #[test]
    fn radar_altitude_without_ground_is_none() {
        let mut flight = frame(Scene::Flight, 0.0);
        let instruments = flight
            .vehicle.as_mut().unwrap()
            .state.as_mut().unwrap()
            .flight.as_mut().unwrap()
            .instruments.as_mut().unwrap();
        instruments.radar_altitude = f32::INFINITY;
        let ship = DashboardFrame::new(&flight, "MOCK").ship.unwrap();
        assert_eq!(ship.radar_altitude_m, None);
        assert_eq!(ship.gear, Some("Up"));
        assert_eq!(ship.master_mode, Some("NAV"));
    }

    #[test]
    fn heading_in_open_space_is_none() {
        let heading = |altitude, climb| {
            let mut flight = frame(Scene::Flight, 0.0);
            let state = flight.vehicle.as_mut().unwrap().state.as_mut().unwrap();
            let instruments = state.flight.as_mut().unwrap().instruments.as_mut().unwrap();
            (instruments.altitude, instruments.vertical_speed_indicator, instruments.heading) = (altitude, climb, 90.0);
            DashboardFrame::new(&flight, "MOCK").ship.unwrap().heading
        };
        assert_eq!(heading(None, 0.0), None);
        assert_eq!(heading(Some(350.0), 0.0), Some(90.0));
        assert_eq!(heading(None, -0.2), Some(90.0));
    }

    #[test]
    fn radar_altitude_below_the_map_is_none() {
        for (radar, shown) in [(-385.0, None), (-5.1, None), (-0.3, Some(-0.3)), (12.0, Some(12.0))] {
            let mut flight = frame(Scene::Flight, 0.0);
            let state = flight.vehicle.as_mut().unwrap().state.as_mut().unwrap();
            state.flight.as_mut().unwrap().instruments.as_mut().unwrap().radar_altitude = radar;
            assert_eq!(DashboardFrame::new(&flight, "MOCK").ship.unwrap().radar_altitude_m, shown);
        }
    }
}
