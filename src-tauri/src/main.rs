#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod crash;
mod dashboard;
mod fleetyards;
mod game_log;
mod game_profile;
mod game_window;
#[cfg(debug_assertions)]
mod mock;
mod migrate;
#[cfg(windows)]
mod one_deck;
#[cfg(all(windows, feature = "screen-position"))]
mod capture;
#[cfg(all(windows, feature = "screen-position"))]
mod position_text;
mod recording;
mod releases;
mod report;
#[cfg(all(windows, feature = "screen-position"))]
mod screen_lines;
#[cfg(all(windows, feature = "screen-position"))]
mod screen_position;
#[cfg(all(windows, feature = "screen-position"))]
mod screen_signature;
mod session;
mod showlocation;
#[cfg(all(windows, feature = "screen-position"))]
mod signature;
mod summary;
mod user_art;
mod web;
mod wiki;

use std::io::Write;
use std::sync::Arc;

use sc_telemetry_client::{stream::Dial, Passphrase};
use serde::Deserialize;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

use session::{Action, Session, Update};

/// The only live endpoint the deck may dial. Telemetry must not leave this computer.
const LIVE_ENDPOINT: &str = "127.0.0.1:2942";

#[derive(Default)]
struct Telemetry(Mutex<Option<Session>>);

/// Where notices go while a recording runs: its `<id>.notices.jsonl`.
type NoticeFile = Arc<std::sync::Mutex<Option<std::fs::File>>>;

/// Notices from the game's log for a live session, or made up for mock data. Each connection
/// replaces the watcher; dropping the old one stops it.
#[derive(Default)]
struct Notices {
    watch: std::sync::Mutex<Option<game_log::Watch>>,
    recording: NoticeFile,
}

/// The two readers of the player's coordinates, each only while the window asks for it. Dropping one stops it.
#[derive(Default)]
struct Coordinates {
    clipboard: std::sync::Mutex<Option<showlocation::Watch>>,
    #[cfg(all(windows, feature = "screen-position"))]
    screen: std::sync::Mutex<Option<screen_position::Reader>>,
}

/// The reader of the radar signature tag, only while the window asks for it. Dropping it stops it.
#[derive(Default)]
struct Signatures {
    #[cfg(all(windows, feature = "screen-position"))]
    reader: std::sync::Mutex<Option<screen_signature::Reader>>,
}

fn locked<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Notices {
    fn set(&self, watch: Option<game_log::Watch>) {
        *locked(&self.watch) = watch;
    }

    /// Notices stop going to the recording's file.
    fn stop_recording(&self) {
        *locked(&self.recording) = None;
    }
}

/// Sends each notice, with its time, to the window as a `game-notice` event, and adds it to the recording if one runs.
/// The window gets other players' names (the incident log says who did what); a recording does not.
fn notice_sender(app: AppHandle, recording: NoticeFile) -> impl Fn(game_log::Stamped) + Send + 'static {
    move |stamped| {
        if let Err(error) = app.emit("game-notice", &stamped) {
            eprintln!("could not send a game notice to the window: {error}");
        }
        if let Some(file) = locked(&recording).as_mut() {
            // Without other players' names: recordings are for sharing.
            let line = serde_json::to_string(&stamped.for_recording()).map(|json| json + "\n");
            if let Err(error) = line.map_err(std::io::Error::from).and_then(|line| file.write_all(line.as_bytes())) {
                eprintln!("could not add a notice to the recording: {error}");
            }
        }
    }
}

/// Deliberately not `Debug` or `Serialize`: it carries the passphrase.
#[derive(Deserialize)]
struct ConnectRequest {
    use_mock: bool,
    endpoint: Option<String>,
    passphrase: Option<String>,
    /// Read the passphrase from the game's files instead of `passphrase`.
    #[serde(default)]
    passphrase_from_game: bool,
    /// With `use_mock`: the recording to replay.
    recording: Option<u64>,
}

/// Replaces the current session. The outcome arrives as `telemetry-status` events.
#[tauri::command]
async fn connect_telemetry(
    app: AppHandle,
    telemetry: State<'_, Telemetry>,
    notices: State<'_, Notices>,
    req: ConnectRequest,
) -> Result<String, String> {
    if req.use_mock {
        let replay = req.recording.is_some();
        let result = connect_mock(app.clone(), &telemetry, &notices, req.recording).await;
        if result.is_ok() {
            // A replay shows no notices: they are not played back.
            notices.set((!replay).then(|| mock_notices(app, Arc::clone(&notices.recording))).flatten());
        }
        return result;
    }

    if req.endpoint.is_some_and(|e| e != LIVE_ENDPOINT) {
        return Err(format!("Only {LIVE_ENDPOINT} is allowed"));
    }
    let passphrase = if req.passphrase_from_game {
        let found = tauri::async_runtime::spawn_blocking(game_profile::find)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("No passphrase found in the game's files. Paste it instead.")?;
        Passphrase::parse(&found.passphrase)
            .map_err(|e| format!("The passphrase in the game's files can't be used ({e}). Paste it instead."))?
            .ok_or("No passphrase found in the game's files. Paste it instead.")?
    } else {
        Passphrase::parse(req.passphrase.as_deref().unwrap_or_default())
            .map_err(|e| e.to_string())?
            .ok_or("Enter the telemetry passphrase")?
    };

    let mut current = telemetry.0.lock().await;
    let after_rejection = current.as_ref().is_some_and(Session::was_rejected);
    if let Some(old) = current.take() {
        old.stop().await; // Also ends its recording.
        notices.stop_recording();
    }
    let dial = Dial {
        addr: LIVE_ENDPOINT.to_owned(),
        passphrase: Some(passphrase),
        after_rejection,
        fast_until: None,
    };
    *current = Some(Session::start(dial, "LIVE", emitter(app.clone())));
    notices.set(Some(game_log::watch(notice_sender(app, Arc::clone(&notices.recording)))));
    Ok(format!("Connecting to {LIVE_ENDPOINT}"))
}

#[cfg(debug_assertions)]
fn mock_notices(app: AppHandle, recording: NoticeFile) -> Option<game_log::Watch> {
    Some(mock::notices(notice_sender(app, recording)))
}

#[cfg(not(debug_assertions))]
fn mock_notices(_: AppHandle, _: NoticeFile) -> Option<game_log::Watch> {
    None
}

#[cfg(debug_assertions)]
async fn connect_mock(
    app: AppHandle,
    telemetry: &Telemetry,
    notices: &Notices,
    recording: Option<u64>,
) -> Result<String, String> {
    // Load first, so a bad file does not end the current session.
    let recorded = match recording {
        Some(id) => Some(recording::load(&recordings_folder(&app)?, id)?),
        None => None,
    };

    let mut current = telemetry.0.lock().await;
    if let Some(old) = current.take() {
        old.stop().await; // Also ends its recording.
        notices.stop_recording();
    }
    let (server, source) = match recorded {
        Some((frames, actions)) => (mock::serve(frames, actions).await, "REPLAY"),
        None => (mock::start().await, "MOCK"),
    };
    let dial = Dial {
        addr: server.addr().to_string(),
        passphrase: Passphrase::parse(mock::PASSPHRASE).map_err(|e| e.to_string())?,
        after_rejection: false,
        fast_until: None,
    };
    let mut session = Session::start(dial, source, emitter(app));
    session.mock = Some(server);
    *current = Some(session);
    Ok("Connecting to mock telemetry".into())
}

#[cfg(not(debug_assertions))]
async fn connect_mock(
    _: AppHandle,
    _: &Telemetry,
    _: &Notices,
    _: Option<u64>,
) -> Result<String, String> {
    Err("Mock telemetry is only available in debug builds".into())
}

fn recordings_folder(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("recordings"))
}

/// The deck's version from Cargo.toml, for Settings > About and incident reports.
#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// The newest release on GitHub. The window asks only when the player presses "Check now" or turned
/// the daily check on.
#[tauri::command]
async fn check_for_release() -> Result<releases::Latest, String> {
    tauri::async_runtime::spawn_blocking(releases::check).await.map_err(|e| e.to_string())?
}

/// Whether mock data and replay are available: debug builds only.
#[tauri::command]
fn is_dev_build() -> bool {
    cfg!(debug_assertions)
}

#[tauri::command]
async fn list_recordings(app: AppHandle) -> Result<Vec<recording::Recording>, String> {
    recording::list(&recordings_folder(&app)?).map_err(|e| e.to_string())
}

/// The id of the recording that is running, if any.
async fn recording_now(telemetry: &Telemetry) -> Option<u64> {
    let current = telemetry.0.lock().await;
    current.as_ref()?.recorder.as_ref().filter(|r| r.is_running()).map(|r| r.id)
}

/// Sends `recording-ended` with the reason if the recording ends by itself.
#[tauri::command]
async fn start_recording(
    app: AppHandle,
    telemetry: State<'_, Telemetry>,
    notices: State<'_, Notices>,
) -> Result<(), String> {
    let mut current = telemetry.0.lock().await;
    let session = current.as_mut().ok_or("Not connected")?;
    if session.recorder.as_ref().is_some_and(|r| r.is_running()) {
        return Ok(());
    }
    let folder = recordings_folder(&app)?;
    let notice_file = Arc::clone(&notices.recording);
    let ended = Arc::clone(&notice_file);
    // The recorder makes all its files, the notices file too, before it starts recording.
    let (recorder, file) = recording::Recorder::start(&folder, &session.receivers(), move |reason| {
        *locked(&ended) = None;
        if let Err(error) = app.emit("recording-ended", reason) {
            eprintln!("could not report the end of the recording: {error}");
        }
    })?;
    *locked(&notice_file) = Some(file);
    session.recorder = Some(recorder);
    Ok(())
}

#[tauri::command]
async fn stop_recording(telemetry: State<'_, Telemetry>, notices: State<'_, Notices>) -> Result<String, String> {
    let mut current = telemetry.0.lock().await;
    let recorder = current.as_mut().and_then(|session| session.recorder.take());
    notices.stop_recording();
    Ok(recorder.ok_or("Nothing is being recorded")?.stop().await)
}

#[tauri::command]
async fn delete_recording(app: AppHandle, telemetry: State<'_, Telemetry>, id: u64) -> Result<(), String> {
    if recording_now(&telemetry).await == Some(id) {
        return Err("Stop the recording before deleting it".into());
    }
    recording::delete(&recordings_folder(&app)?, id).map_err(|e| format!("Could not delete the recording: {e}"))
}

#[tauri::command]
async fn recording_summary(app: AppHandle, telemetry: State<'_, Telemetry>, id: u64) -> Result<summary::Summary, String> {
    if recording_now(&telemetry).await == Some(id) {
        return Err("The summary is made when the recording stops.".into());
    }
    let folder = recordings_folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || summary::for_recording(&folder, id))
        .await
        .map_err(|e| e.to_string())?
}

/// Opens the recordings folder in File Explorer, so the player can copy or share recordings.
#[tauri::command]
async fn open_recordings_folder(app: AppHandle) -> Result<(), String> {
    let folder = recordings_folder(&app)?;
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    std::process::Command::new("explorer")
        .arg(&folder)
        .spawn()
        .map(drop)
        .map_err(|e| format!("Could not open the folder: {e}"))
}

fn art_folder(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("art"))
}

/// The player's own art files, each with its contents or why it is not used.
#[tauri::command]
async fn read_user_art(app: AppHandle) -> Result<Vec<user_art::ArtFile>, String> {
    let folder = art_folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || user_art::read(&folder)).await.map_err(|e| e.to_string())
}

/// A picture's bytes from the art folder, when the window needs that picture.
#[tauri::command]
async fn read_art_file(app: AppHandle, file: String) -> Result<tauri::ipc::Response, String> {
    let folder = art_folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || user_art::read_file(&folder, &file))
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
}

/// Opens the art folder in File Explorer, with its guide and examples.
#[tauri::command]
async fn open_art_folder(app: AppHandle) -> Result<(), String> {
    let folder = art_folder(&app)?;
    user_art::prepare(&folder).map_err(|e| format!("Could not make the art folder: {e}"))?;
    std::process::Command::new("explorer")
        .arg(&folder)
        .spawn()
        .map(drop)
        .map_err(|e| format!("Could not open the folder: {e}"))
}

/// Runs a wiki lookup off the async runtime. The window asks only when the player turned them on.
async fn wiki_lookup<T: Send + 'static>(ask: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(ask).await.map_err(|e| e.to_string())?
}

/// The game version the Star Citizen Wiki's data is for.
#[tauri::command]
async fn wiki_version() -> Result<String, String> {
    wiki_lookup(wiki::version).await
}

/// Every station, city and outpost, the markers in space, and the stars, planets and moons, from the Star Citizen Wiki.
#[tauri::command]
async fn wiki_places() -> Result<wiki::Lists, String> {
    wiki_lookup(wiki::lists).await
}

/// What the Star Citizen Wiki says of a kind of contract; null if it does not have it.
#[tauri::command]
async fn wiki_contract(definition: String, title: String) -> Result<Option<wiki::Contract>, String> {
    wiki_lookup(move || wiki::contract(&definition, &title)).await
}

/// A ship's cargo grids from FleetYards.net. The window asks only when the player turned the lookup on.
#[tauri::command(rename_all = "snake_case")]
async fn ship_cargo(class_name: String, name: String, manufacturer: String) -> Result<fleetyards::ShipCargo, String> {
    tauri::async_runtime::spawn_blocking(move || fleetyards::lookup(&class_name, &name, &manufacturer))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("FleetYards lookup failed: {e}"))
}

/// Saves an incident report the player asked for in Documents\Pedestrian Flight Deck, as text and JSON, and
/// shows it in File Explorer. Returns where it went.
#[tauri::command]
async fn save_incident_report(app: AppHandle, stem: String, text: String, json: String) -> Result<String, String> {
    use tauri::Manager;
    let folder = app.path().document_dir().map_err(|e| e.to_string())?.join("Pedestrian Flight Deck");
    let path = tauri::async_runtime::spawn_blocking(move || report::save(&folder, &stem, &text, &json))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Could not save the report: {e}"))?;
    show_in_explorer(&path);
    Ok(path.display().to_string())
}

#[cfg(windows)]
fn show_in_explorer(path: &std::path::Path) {
    use std::os::windows::process::CommandExt;
    // Explorer reads its own command line: the path must be quoted after the comma.
    let shown = std::process::Command::new("explorer").raw_arg(format!("/select,\"{}\"", path.display())).spawn();
    if let Err(error) = shown {
        eprintln!("could not show the report in File Explorer: {error}");
    }
}

#[cfg(not(windows))]
fn show_in_explorer(_: &std::path::Path) {}

fn emitter(app: AppHandle) -> impl Fn(Update) + Send + 'static {
    move |update| {
        let result = match update {
            Update::Status(status) => {
                crash::note_connected(status == "Connected");
                app.emit("telemetry-status", status)
            }
            Update::Frame(frame) => app.emit("telemetry-frame", frame),
        };
        if let Err(error) = result {
            eprintln!("could not send telemetry to the window: {error}");
        }
    }
}

/// The game channel whose saved passphrase `passphrase_from_game` would use, such as `LIVE`.
/// Only the name: the passphrase itself never leaves the backend.
#[tauri::command]
async fn find_game_passphrase() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| game_profile::find().map(|found| found.channel))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn list_actions(telemetry: State<'_, Telemetry>) -> Result<Vec<Action>, String> {
    let current = telemetry.0.lock().await;
    Ok(current.as_ref().map(Session::actions).unwrap_or_default())
}

// The IPC contract uses snake_case argument names; Tauri expects camelCase by default.
#[tauri::command(rename_all = "snake_case")]
async fn trigger_action(
    app: AppHandle,
    telemetry: State<'_, Telemetry>,
    action_name: String,
    hold_ms: Option<u32>,
) -> Result<(), String> {
    // Release the lock before the call, so a slow game cannot block a reconnect.
    let (receivers, recording) = {
        let current = telemetry.0.lock().await;
        let session = current.as_ref().ok_or("Not connected")?;
        let recording = session.recorder.as_ref().filter(|r| r.is_running()).map(|r| r.id);
        (session.receivers(), recording)
    };
    let pressed_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
    let result = session::trigger(receivers, &action_name, hold_ms).await;
    // While recording, the press goes into the recording too, to tell later what each button did.
    if let Some(id) = recording {
        let noted = recordings_folder(&app)
            .and_then(|folder| recording::note_press(&folder, id, pressed_at, &action_name, hold_ms, &result).map_err(|e| e.to_string()));
        if let Err(error) = noted {
            eprintln!("could not add a button press to the recording: {error}");
        }
    }
    result
}

/// Starts or stops watching for the coordinates that the game copies for `/showlocation`, which arrive as
/// `showlocation` events. The window asks for it only when the player turned it on.
#[tauri::command]
async fn watch_showlocation(app: AppHandle, coordinates: State<'_, Coordinates>, on: bool) -> Result<(), String> {
    let mut watch = locked(&coordinates.clipboard);
    if !on {
        *watch = None;
    } else if watch.is_none() {
        *watch = Some(showlocation::watch(game_window::in_front, move |seen| {
            if let Err(error) = app.emit("showlocation", seen) {
                eprintln!("could not send coordinates to the window: {error}");
            }
        })?);
    }
    Ok(())
}

/// Whether this build can read the position off the screen.
#[tauri::command]
fn can_read_screen_position() -> bool {
    cfg!(all(windows, feature = "screen-position"))
}

/// Reads the position off the screen as often as `need` says, or not at all; each reading is a `screen-position` event.
/// The window asks for it only when the player turned it on, and only while its Places window or its Jump and scan panel
/// needs it. A reader that has done what was needed has ended by itself.
#[cfg(all(windows, feature = "screen-position"))]
#[tauri::command]
async fn read_screen_position(app: AppHandle, coordinates: State<'_, Coordinates>, need: Option<screen_position::Need>) -> Result<(), String> {
    let mut reader = locked(&coordinates.screen);
    let Some(need) = need else {
        *reader = None;
        return Ok(());
    };
    if !reader.as_ref().is_some_and(|reader| reader.goes_on(need)) {
        *reader = Some(screen_position::start(need, game_window::in_front_or_beside_the_deck, move |reading| {
            if let Err(error) = app.emit("screen-position", reading) {
                eprintln!("could not send a position to the window: {error}");
            }
        })?);
    }
    Ok(())
}

#[cfg(not(all(windows, feature = "screen-position")))]
#[tauri::command]
async fn read_screen_position(need: Option<String>) -> Result<(), String> {
    if need.is_some() { Err("This build can't read the screen".into()) } else { Ok(()) }
}

/// Starts or stops reading the number on the radar signature tag off the screen; each picture gives `screen-signature`
/// events. `possible`: the numbers a tag can show, the rest is refused; without it any number counts. Called again
/// while it runs, it only takes the new list. The window asks for it only when the player turned it on.
#[cfg(all(windows, feature = "screen-position"))]
#[tauri::command]
async fn read_screen_signature(app: AppHandle, signatures: State<'_, Signatures>, on: bool, possible: Option<Vec<u32>>) -> Result<(), String> {
    let mut reader = locked(&signatures.reader);
    if !on {
        *reader = None;
    } else if let Some(reader) = reader.as_ref() {
        reader.look_for(possible);
    } else {
        *reader = Some(screen_signature::start(possible, game_window::in_front_or_beside_the_deck, move |reading| {
            if let Err(error) = app.emit("screen-signature", reading) {
                eprintln!("could not send a signature to the window: {error}");
            }
        })?);
    }
    Ok(())
}

#[cfg(not(all(windows, feature = "screen-position")))]
#[tauri::command]
async fn read_screen_signature(on: bool) -> Result<(), String> {
    if on { Err("This build can't read the screen".into()) } else { Ok(()) }
}

/// How the deck's last run ended, if not normally: told once, for a notice.
#[tauri::command]
fn last_run() -> Option<crash::LastRun> {
    crash::last_run()
}

/// Notes an error in the window's own code in the crash log.
#[tauri::command]
fn log_window_error(message: String) {
    crash::note_window_error(&message);
}

/// The websites credited in Settings > About. The window can only name one of them.
fn source_site(site: &str) -> Option<&'static str> {
    match site {
        "wiki" => Some("https://api.star-citizen.wiki/"),
        "fleetyards" => Some("https://fleetyards.net/"),
        _ => None,
    }
}

/// Opens a credited website in the player's own browser, when they click its link.
#[tauri::command]
async fn open_source_site(site: String) -> Result<(), String> {
    let address = source_site(&site).ok_or("Unknown site")?;
    std::process::Command::new("explorer")
        .arg(address)
        .spawn()
        .map(drop)
        .map_err(|e| format!("Could not open the site: {e}"))
}

/// Opens the folder with the crash log in File Explorer.
#[tauri::command]
async fn open_log_folder() -> Result<(), String> {
    let folder = crash::folder().ok_or("Could not find the folder")?;
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    std::process::Command::new("explorer")
        .arg(&folder)
        .spawn()
        .map(drop)
        .map_err(|e| format!("Could not open the folder: {e}"))
}

fn main() {
    #[cfg(windows)]
    let Some(first) = one_deck::claim() else { return };
    migrate::run(); // before the window opens, while the old WebView data is not in use
    crash::start();
    #[cfg(debug_assertions)]
    crash::test_crash();
    let app = tauri::Builder::default()
        .manage(Telemetry::default())
        .manage(Notices::default())
        .manage(Coordinates::default())
        .manage(Signatures::default())
        .invoke_handler(tauri::generate_handler![
            connect_telemetry,
            find_game_passphrase,
            list_actions,
            trigger_action,
            app_version,
            check_for_release,
            is_dev_build,
            list_recordings,
            start_recording,
            stop_recording,
            delete_recording,
            recording_summary,
            open_recordings_folder,
            save_incident_report,
            ship_cargo,
            wiki_version,
            wiki_places,
            wiki_contract,
            read_user_art,
            read_art_file,
            open_art_folder,
            watch_showlocation,
            can_read_screen_position,
            read_screen_position,
            read_screen_signature,
            last_run,
            log_window_error,
            open_log_folder,
            open_source_site
        ])
        .build(tauri::generate_context!())
        .expect("error while starting Pedestrian Flight Deck");
    #[cfg(windows)]
    {
        use tauri::Manager;
        let handle = app.handle().clone();
        first.watch(move || {
            if let Some(window) = handle.get_webview_window("main").and_then(|w| w.hwnd().ok()) {
                one_deck::to_front(window.0 as isize);
            }
        });
    }
    #[cfg(windows)]
    let mut first = Some(first);
    app.run(move |_, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            crash::closed();
            #[cfg(windows)]
            drop(first.take()); // From here on a new start opens a deck of its own.
        }
    });
}
