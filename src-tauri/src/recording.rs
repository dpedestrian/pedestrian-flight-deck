//! Records a session to disk. Replaying one is for debug builds only.
//!
//! A recording holds the player's balance and location, so it stays in the app's local data folder;
//! sharing it is up to the player. It never holds the passphrase or the player's name.
//!
//! Files, each named by the recording's id (its start time in Unix seconds):
//! - `<id>.frames`: the frames, in the SDK's capture format, so SDK tools can read it, with the
//!   player's own name left out of each frame.
//! - `<id>.actions.tsv`: the actions the game offered: name, category, holdable.
//! - `<id>.notices.jsonl`: notices from the game's log, see [`crate::game_log::Stamped`].
//! - `<id>.presses.tsv`: the deck's buttons pressed while recording, see [`note_press`].
//! - `<id>.summary.json`: made from the others when first asked for, see [`crate::summary`].

use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::{SystemTime, UNIX_EPOCH},
};

use sc_telemetry_client::{stream::ContractReceiver, FrameReceiver, Receivers};
use sc_telemetry_mock::capture;
use prost::Message;
use sc_telemetry_proto::v1::{TelemetryStreamResponse, TriggerableAction};
use serde::Serialize;
use tokio::task::JoinHandle;

/// 30 minutes at 20 frames a second. A replay loads the whole file into memory.
const MAX_FRAMES: usize = 36_000;

/// `id` is the start time in Unix seconds, and names the files.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Recording {
    pub id: u64,
    pub bytes: u64,
}

pub struct Recorder {
    pub id: u64,
    task: JoinHandle<()>,
    frames: Arc<AtomicUsize>,
    path: PathBuf,
}

/// How many ids after the current second are tried before giving up, for recordings started in
/// quick succession.
const ID_TRIES: u64 = 60;

/// The files of a new recording, all made before it starts.
struct NewFiles {
    id: u64,
    frames: File,
    notices: File,
}

/// Makes a new recording's files. The id is taken by making its frames file, which must not exist
/// yet: if it does (two recordings started in the same second), the next second is tried. Only
/// then are the other files written, so an earlier recording's files are never replaced. If a file
/// cannot be made, what was made is removed.
fn new_files(folder: &Path, first_id: u64, actions: &[TriggerableAction]) -> io::Result<NewFiles> {
    fs::create_dir_all(folder)?;
    let mut id = first_id;
    let frames = loop {
        match File::create_new(frames_path(folder, id)) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && id < first_id + ID_TRIES => id += 1,
            made => break made?,
        }
    };
    let rest = fs::write(actions_path(folder, id), actions_to_text(actions))
        .and_then(|()| File::create(notices_path(folder, id)));
    match rest {
        Ok(notices) => Ok(NewFiles { id, frames, notices }),
        Err(error) => {
            drop(frames);
            let _ = delete(folder, id);
            Err(error)
        }
    }
}

impl Recorder {
    /// Must be called inside a tokio runtime. `on_end` runs only if the recording ends by itself.
    /// Returns the recorder and the recording's notices file, for the notices to be added to.
    pub fn start(
        folder: &Path,
        receivers: &Receivers,
        on_end: impl FnOnce(String) + Send + 'static,
    ) -> Result<(Self, File), String> {
        let actions = receivers.actions.borrow().clone().ok_or("Not connected")?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_secs();
        let NewFiles { id, frames: file, notices } =
            new_files(folder, now, &actions).map_err(|e| format!("Could not start the recording: {e}"))?;
        let path = frames_path(folder, id);

        let frames = Arc::new(AtomicUsize::new(0));
        let task = tokio::spawn({
            let (receiver, frames) = (receivers.frames.clone(), Arc::clone(&frames));
            let contract = receivers.contract.clone();
            async move {
                if let Some(reason) = record(file, receiver, contract, &frames).await {
                    on_end(reason);
                }
            }
        });
        Ok((Self { id, task, frames, path }, notices))
    }

    pub fn is_running(&self) -> bool {
        !self.task.is_finished()
    }

    /// Returns once the file is complete.
    pub async fn stop(mut self) -> String {
        self.task.abort();
        let _ = (&mut self.task).await;
        format!(
            "Saved {} frames to {}",
            self.frames.load(Ordering::Relaxed),
            self.path.display()
        )
    }
}

/// A recorder dropped without [`Recorder::stop`] (its session dropped, say) stops recording too,
/// rather than leaving its task writing with nothing left to stop it.
impl Drop for Recorder {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Returns why the recording ended, or `None` when the session ended.
async fn record(
    mut file: File,
    mut receiver: FrameReceiver,
    contract: ContractReceiver,
    frames: &AtomicUsize,
) -> Option<String> {
    let mut described = 0; // The contract revision whose details are in the file.
    let mut complete = 0; // The length of the file up to its last whole frame.
    while receiver.changed().await.is_ok() {
        let Some(mut frame) = receiver.borrow_and_update().clone() else {
            continue; // Disconnected. The recording goes on after a reconnect.
        };
        if let Some(state) = frame.actor.as_mut().and_then(|a| a.state.as_mut()) {
            state.player_name.clear();
            // The game sends the details once, possibly before the recording started.
            if let Some(tracked) = state.tracked_contract.as_mut() {
                if tracked.details.is_none() && tracked.revision != described {
                    tracked.details = contract
                        .borrow()
                        .current()
                        .filter(|kept| kept.details_revision == tracked.revision)
                        .and_then(|kept| kept.details.as_deref().cloned());
                }
                if tracked.details.is_some() {
                    described = tracked.revision;
                }
            }
        }

        let mut record = Vec::new();
        let written = capture::write_frame(&mut record, &frame).and_then(|()| file.write_all(&record));
        if let Err(error) = written {
            let _ = file.set_len(complete); // A partial frame would make the file unreadable.
            return Some(format!("Recording stopped: {error}"));
        }
        complete += record.len() as u64;
        if frames.fetch_add(1, Ordering::Relaxed) + 1 == MAX_FRAMES {
            return Some("Recording stopped at the 30 minute limit. It is saved.".into());
        }
    }
    None
}

/// The recordings in `folder`, newest first. A file that cannot be looked at (being deleted, say) is
/// left out rather than hiding all the others.
pub fn list(folder: &Path) -> io::Result<Vec<Recording>> {
    let entries = match fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let mut recordings = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name();
        let id = name.to_str().and_then(|n| n.strip_suffix(".frames"));
        let Some(id) = id.and_then(|id| id.parse().ok()) else { continue };
        if let Ok(meta) = entry.metadata() {
            recordings.push(Recording { id, bytes: meta.len() });
        }
    }
    recordings.sort_by_key(|r| std::cmp::Reverse(r.id));
    Ok(recordings)
}

/// A recording's frames, up to the first record that does not decode. A recording cut short (the
/// PC losing power mid-write) keeps every frame before the cut instead of becoming unreadable.
///
/// The SDK's `capture::read_file` gives up on the whole file at a bad record and offers no reader
/// one record at a time, so this reads the same framing itself: each record is its length as a
/// varint, then the encoded `TelemetryStreamResponse`.
pub fn read_frames(path: &Path) -> io::Result<Vec<TelemetryStreamResponse>> {
    Ok(decode_frames(&fs::read(path)?))
}

fn decode_frames(bytes: &[u8]) -> Vec<TelemetryStreamResponse> {
    let mut rest = bytes;
    let mut frames = Vec::new();
    while !rest.is_empty() {
        match TelemetryStreamResponse::decode_length_delimited(&mut rest) {
            Ok(frame) => frames.push(frame),
            Err(_) => break,
        }
    }
    frames
}

#[cfg(debug_assertions)]
pub fn load(folder: &Path, id: u64) -> Result<(Vec<TelemetryStreamResponse>, Vec<TriggerableAction>), String> {
    let frames = read_frames(&frames_path(folder, id)).map_err(|e| format!("Could not read the recording: {e}"))?;
    if frames.is_empty() {
        return Err("This recording has no frames".into());
    }
    let actions = fs::read_to_string(actions_path(folder, id))
        .map_err(|e| format!("Could not read the recorded actions: {e}"))?;
    Ok((frames, actions_from_text(&actions)))
}

pub fn frames_path(folder: &Path, id: u64) -> PathBuf {
    folder.join(format!("{id}.frames"))
}

fn actions_path(folder: &Path, id: u64) -> PathBuf {
    folder.join(format!("{id}.actions.tsv"))
}

pub fn notices_path(folder: &Path, id: u64) -> PathBuf {
    folder.join(format!("{id}.notices.jsonl"))
}

pub fn presses_path(folder: &Path, id: u64) -> PathBuf {
    folder.join(format!("{id}.presses.tsv"))
}

/// Adds one press of a deck button to the recording, one line each: the time it was pressed (Unix
/// ms, this PC's clock), the action, the hold in ms (empty for a tap) and `ok` or why the game
/// refused it. Presses are rare, so the file is opened for each one.
pub fn note_press(
    folder: &Path,
    id: u64,
    at_unix_ms: i64,
    action: &str,
    hold_ms: Option<u32>,
    result: &Result<(), String>,
) -> io::Result<()> {
    let clean = |text: &str| text.replace(['\t', '\n', '\r'], " ");
    let outcome = result.as_ref().map_or_else(|e| clean(e), |()| "ok".to_owned());
    let hold = hold_ms.map(|ms| ms.to_string()).unwrap_or_default();
    let mut file = fs::OpenOptions::new().create(true).append(true).open(presses_path(folder, id))?;
    writeln!(file, "{at_unix_ms}\t{}\t{hold}\t{outcome}", clean(action))
}

pub fn summary_path(folder: &Path, id: u64) -> PathBuf {
    folder.join(format!("{id}.summary.json"))
}

/// Deletes every file of the recording. The id is a number, so the paths stay inside `folder`.
pub fn delete(folder: &Path, id: u64) -> io::Result<()> {
    for path in [
        frames_path(folder, id),
        actions_path(folder, id),
        notices_path(folder, id),
        presses_path(folder, id),
        summary_path(folder, id),
    ] {
        match fs::remove_file(&path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    Ok(())
}

/// The notices kept with a recording; a line that cannot be read is skipped.
pub fn notices(folder: &Path, id: u64) -> Vec<crate::game_log::Stamped> {
    fs::read_to_string(notices_path(folder, id))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

/// One action a line: name, category, holdable.
fn actions_to_text(actions: &[TriggerableAction]) -> String {
    actions
        .iter()
        .map(|a| format!("{}\t{}\t{}\n", a.action_name, a.category, a.holdable))
        .collect()
}

#[cfg(debug_assertions)]
fn actions_from_text(text: &str) -> Vec<TriggerableAction> {
    text.lines()
        .filter_map(|line| {
            let mut columns = line.split('\t');
            Some(TriggerableAction {
                action_name: columns.next()?.to_owned(),
                category: columns.next()?.to_owned(),
                holdable: columns.next()? == "true",
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use sc_telemetry_client::{stream, Passphrase};
    use sc_telemetry_proto::v1::TelemetryStreamResponse;

    use super::*;
    use crate::{
        mock::{self, Scene},
        session::{Session, Update},
    };

    /// A session with `frames`, once it is connected.
    async fn connected(
        frames: Vec<TelemetryStreamResponse>,
        actions: Vec<TriggerableAction>,
    ) -> Session {
        let server = mock::serve(frames, actions).await;
        let dial = stream::Dial {
            addr: server.addr().to_string(),
            passphrase: Passphrase::parse(mock::PASSPHRASE).unwrap(),
            after_rejection: false,
            fast_until: None,
        };
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut session = Session::start(dial, "MOCK", move |update| {
            let _ = tx.send(matches!(update, Update::Status(s) if s == "Connected"));
        });
        session.mock = Some(server);
        tokio::time::timeout(Duration::from_secs(10), async {
            while !rx.recv().await.unwrap() {}
        })
        .await
        .expect("the session never connected");
        session
    }

    #[tokio::test]
    async fn a_recording_can_be_listed_and_replayed_without_the_player_name() {
        let folder = std::env::temp_dir().join(format!("pfd-recording-{}", std::process::id()));
        let frames: Vec<_> = (0_u8..100)
            .map(|i| {
                let mut frame = mock::frame(Scene::Flight, f32::from(i) / 100.0);
                let state = frame.actor.as_mut().unwrap().state.as_mut().unwrap();
                state.player_name = "SecretName".into();
                if i > 0 {
                    state.tracked_contract.as_mut().unwrap().details = None;
                }
                frame
            })
            .collect();
        let actions = vec![TriggerableAction {
            action_name: "v_invoke_ping".into(),
            category: "spaceship_radar".into(),
            holdable: true,
        }];

        let session = connected(frames, actions.clone()).await;
        let (recorder, _notices) = Recorder::start(&folder, &session.receivers(), |reason| {
            panic!("ended by itself: {reason}")
        })
        .unwrap();
        assert!(notices_path(&folder, recorder.id).exists(), "the notices file is made before recording starts");
        tokio::time::timeout(Duration::from_secs(10), async {
            while recorder.frames.load(Ordering::Relaxed) < 5 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("no frames were recorded");
        assert!(recorder.is_running());
        recorder.stop().await;
        session.stop().await;

        let recordings = list(&folder).unwrap();
        assert_eq!(recordings.len(), 1);
        let bytes = fs::read(frames_path(&folder, recordings[0].id)).unwrap();
        assert!(!bytes.windows(10).any(|w| w == b"SecretName"));
        let (replayed, replayed_actions) = load(&folder, recordings[0].id).unwrap();
        assert!(replayed.len() >= 5);
        assert!(replayed.iter().all(|f| f.vehicle.is_some()));
        let first = replayed[0].actor.as_ref().unwrap().state.as_ref().unwrap();
        assert!(first.tracked_contract.as_ref().unwrap().details.is_some());
        assert_eq!(replayed_actions, actions);

        let replay = connected(replayed, replayed_actions).await;
        assert_eq!(replay.actions()[0].action_name, "v_invoke_ping");
        replay.stop().await;
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn button_presses_are_kept_one_a_line_and_deleted_with_the_recording() {
        let folder = std::env::temp_dir().join(format!("pfd-presses-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        note_press(&folder, 7, 1_000, "v_atc_request", None, &Ok(())).unwrap();
        note_press(&folder, 7, 2_000, "v_invoke_ping", Some(1000), &Err("Triggered\ttoo soon\n".into())).unwrap();
        let text = fs::read_to_string(presses_path(&folder, 7)).unwrap();
        assert_eq!(text, "1000\tv_atc_request\t\tok\n2000\tv_invoke_ping\t1000\tTriggered too soon \n");
        delete(&folder, 7).unwrap();
        assert!(!presses_path(&folder, 7).exists());
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn recordings_started_in_the_same_second_get_their_own_files() {
        let folder = std::env::temp_dir().join(format!("pfd-same-second-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let action = |name: &str| TriggerableAction { action_name: name.into(), category: "c".into(), holdable: false };
        let first = new_files(&folder, 1000, &[action("first")]).unwrap();
        drop((first.frames, first.notices));
        let second = new_files(&folder, 1000, &[action("second")]).unwrap();
        drop((second.frames, second.notices));
        assert_eq!((first.id, second.id), (1000, 1001));
        assert_eq!(fs::read_to_string(actions_path(&folder, 1000)).unwrap(), "first\tc\tfalse\n", "the first is kept");
        assert_eq!(fs::read_to_string(actions_path(&folder, 1001)).unwrap(), "second\tc\tfalse\n");
        assert!(notices_path(&folder, 1001).exists());
        let ids: Vec<_> = list(&folder).unwrap().iter().map(|r| r.id).collect();
        assert_eq!(ids, [1001, 1000]);
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_recording_cut_short_keeps_the_frames_before_the_cut() {
        let frames: Vec<_> = (0_u8..3).map(|i| mock::frame(Scene::Flight, f32::from(i) / 10.0)).collect();
        let mut bytes = Vec::new();
        capture::write(&mut bytes, &frames).unwrap();
        assert_eq!(decode_frames(&bytes), frames, "a whole recording reads back whole");

        let cut = &bytes[..bytes.len() - 5]; // power lost while the last frame was being written
        assert_eq!(decode_frames(cut), frames[..2]);
        let mut garbage = Vec::new();
        capture::write(&mut garbage, &frames[..2]).unwrap();
        garbage.extend_from_slice(&[0xFF; 12]); // a last record of nonsense
        assert_eq!(decode_frames(&garbage), frames[..2]);
        assert!(decode_frames(&[]).is_empty());

        let folder = std::env::temp_dir().join(format!("pfd-cut-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        fs::write(frames_path(&folder, 5), cut).unwrap();
        fs::write(actions_path(&folder, 5), "").unwrap();
        assert_eq!(load(&folder, 5).unwrap().0, frames[..2], "a replay plays what was kept");
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_missing_folder_has_no_recordings() {
        assert_eq!(list(Path::new("does-not-exist")).unwrap(), []);
    }
}
