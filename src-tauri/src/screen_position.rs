//! Reads the player's position off the screen, from the text of the game's own `r_DisplayInfo 1`.
//!
//! Only if the player turned it on, only while the page asks for it (Places or the Jump and scan panel), and only
//! while the game or the deck is in front (game_window.rs). On a thread of its own with low priority, which mostly ends
//! after one sure position. [`Need`] tells how often it reads.
//!
//! Two lines hold the position: `Zone: SolarSystem_... Pos: ...` and right under it `Zone: Root Pos: ...`. They end at
//! the right edge with the same text, and no other two lines there do. [`twins`] finds them by that, in the
//! picture, before any text is recognised. So only these two lines go to the text recognition, and the line that
//! names the player never does. Where they were is remembered, and next time only that part of the window is
//! copied. It is searched again when they aren't there any more.
//!
//! Then each line is made black on white: only what is nearly as bright as the text and has no colour
//! stays. How bright the text is gets measured each time, since HDR and the game's settings change it.
//! The pictures (`capture.rs`) are dropped once read, and never saved. The text stays in `position_text.rs`.

use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use windows::core::{Result, HSTRING};
use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;
use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};

use crate::capture::{keep_runtime, Camera, Picture, Region};
use crate::game_window::GameWindow;
use crate::position_text::{positions, system, Look, Position, Refused, Word};
use crate::screen_lines::{common_line, doubts, light, line, twins, Ink, Light, Twins, LONGEST};

/// How often the page needs a position. An open capture costs the game frames, so it is only kept where pictures follow
/// each other closely.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Need {
    /// One that is sure, then the reader ends. Until then about once a second, and after [`PATIENCE`] as for `Slow`.
    Once,
    /// Every few seconds, and nothing is captured in between: the player tracks a place.
    Slow,
    /// About once a second: a jump that nobody planned.
    Live,
}

/// What the page hears about each reading.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Reading {
    /// `sure`: it goes with one read shortly before.
    Read { x: f64, y: f64, z: f64, system: Option<&'static str>, at_unix_ms: i64, sure: bool },
    NotRead { why: Why },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// Neither the game nor the deck is in front, or the game is minimized, so nothing is looked at.
    NotInFront,
    /// The lines of `r_DisplayInfo 1` are not there.
    NoLines,
    /// They are there, but can't be read for certain.
    Unsure,
    /// It doesn't go with the positions before. The next reading tells whether it is true.
    Jump,
    /// Windows gave no picture of the game's window.
    NoPicture,
    /// Windows has no English text recognition installed.
    NoRecognition,
}

/// Faster than light: no quantum drive in the game's list gets near it.
const FASTEST_M_S: f64 = 4e8;
/// Always possible, far more than ships fly without a quantum jump.
const ORDINARY_M_S: f64 = 1e4;
/// How many times faster than just before the player can be without a second reading that says so.
const FASTER: f64 = 4.0;
/// After this long without a position, another star system is possible.
const GAP_MS: i64 = 10_000;

/// A position at a time, in Unix milliseconds.
type Seen = ([f64; 3], i64);

fn speed(from: Seen, to: Seen) -> f64 {
    let seconds = ((to.1 - from.1).max(0) as f64 / 1000.0).max(1.0);
    from.0.iter().zip(to.0).map(|(a, b)| (a - b).powi(2)).sum::<f64>().sqrt() / seconds
}

/// What the readings before say about a new one. One that doesn't go with them is dropped, unless the next one goes with it:
/// a quantum jump begins like that, and a respawn, an elevator or a new server moves the player at once.
#[derive(Default)]
struct Track {
    last: Option<Seen>,
    /// How fast the player was at the last one, in m/s.
    speed: f64,
    doubted: Option<Seen>,
    /// Whether the last one goes with one from shortly before. The very first is believed, but may have a wrong digit.
    sure: bool,
    /// The star system's name can't be read each time. It stays true while nothing says that the player left.
    system: Option<&'static str>,
}

impl Track {
    fn believes(&mut self, metres: [f64; 3], at: i64) -> bool {
        let new = (metres, at);
        let goes_with = |from: Seen, before: f64| speed(from, new) <= (FASTER * before).clamp(ORDINARY_M_S, FASTEST_M_S);
        let from = match (self.last, self.doubted) {
            (None, _) => new,
            (Some(last), _) if goes_with(last, self.speed) => last,
            (Some(last), Some(doubted)) if goes_with(doubted, speed(last, doubted)) => doubted,
            _ => {
                self.doubted = Some(new);
                return false;
            }
        };
        let sure = from != new && at - from.1 <= GAP_MS;
        if self.last.is_some_and(|last| at - last.1 > GAP_MS || speed(last, from) > FASTEST_M_S) {
            self.system = None;
        }
        *self = Self { last: Some(new), speed: speed(from, new), doubted: None, sure, system: self.system };
        true
    }

    /// The star system of the last position: as it was read with it, or else as before.
    fn system(&mut self, read: Option<&'static str>) -> Option<&'static str> {
        self.system = read.or(self.system);
        self.system
    }
}

/// The pause between two readings. It is this many times as long as the reading took, if that is more, up to the longest.
const EVERY: Duration = Duration::from_secs(1);
const REST: u32 = 8;
const LONGEST_PAUSE: Duration = Duration::from_secs(3);
/// From one reading to the next for [`Need::Slow`], with the capture closed in between.
const SLOW: Duration = Duration::from_secs(5);
/// After looking for so long without a sure position, [`Need::Once`] goes slow too: most likely `r_DisplayInfo` is off.
const PATIENCE: Duration = Duration::from_secs(10);

/// How long to wait after a reading that took this long.
fn pause(slow: bool, taken: Duration) -> Duration {
    if slow { SLOW.saturating_sub(taken).max(EVERY) } else { (taken * REST).clamp(EVERY, LONGEST_PAUSE) }
}

/// The part of the window where the lines are searched: this much of its width and height, from the upper right.
const CORNER: (f32, f32) = (0.55, 0.25);
/// The lines keep their height in a small window, so there it is a larger part. In pixels.
const CORNER_AT_LEAST: (f32, f32) = (1100.0, 270.0);
/// How many pairs of lines that end the same are looked at.
const PAIRS: usize = 3;

/// The ways each line is made ready. The text recognition makes different slips in each. Two mostly settle it, the
/// others are for doubt.
const INKS: [Ink; 5] = [
    Ink { dark: 0.47, bright: 0.94, height: 78 },
    Ink { dark: 0.6, bright: 0.94, height: 78 },
    Ink { dark: 0.47, bright: 0.94, height: 96 },
    Ink { dark: 0.6, bright: 0.94, height: 60 },
    Ink { dark: 0.55, bright: 0.9, height: 88 },
];

/// How much the picture may speak against what was read, see [`doubts`].
const AMONG: f32 = 0.03;
const DRAWN: f32 = -0.02;
/// Letters in lines lower than this are so small that a 0 with its dot looks much like an 8, or a 6 like a 5. There it must
/// be clearer. In the game's own pictures the lines are 20 high.
const SMALL: usize = 19;
const DRAWN_SMALL: f32 = -0.045;

fn fits(picture: &Picture, pair: Twins, light: Light, written: &str) -> bool {
    let most = if pair.pitch < SMALL { DRAWN_SMALL } else { DRAWN };
    doubts(picture, pair, light, written).is_some_and(|d| d.among < AMONG && d.drawn < most)
}

/// Long enough for a doubtful picture. A scene in which even that doesn't do is not worth more of the PC's time.
const LONG_ENOUGH: Duration = Duration::from_millis(500);

/// "Current player location : ...", which names the star system, stands this many lines below the upper one of the two. That was
/// so in both pictures of the game that were looked at. If something else is there, the system is just not known.
const LOCATION: f32 = 12.6;

type Found = std::result::Result<Position, Refused>;

/// The position in this picture, and where its two lines are. The picture starts `above` pixels below the window's upper edge.
fn read(picture: &Picture, above: usize, recognise: &Recognise) -> (Found, Option<Twins>) {
    let begun = Instant::now();
    for pair in twins(picture, PAIRS) {
        if (above + pair.top) * 4 < pair.pitch * 3 {
            continue; // The first line in the window names the player. It is never recognised.
        }
        let light = light(picture, pair);
        let mut looks = Vec::new();
        let mut why = Refused::NoLines;
        for ink in INKS {
            if begun.elapsed() > LONG_ENOUGH {
                return (Err(why), None);
            }
            looks.push(look(picture, pair, light, looks.len(), ink, recognise));
            match positions(&looks) {
                Ok(some) => {
                    why = Refused::Unsure;
                    let mut right = some.into_iter().filter(|p| fits(picture, pair, light, &p.written));
                    if let (Some(mut position), None) = (right.next(), right.next()) {
                        position.system = system_below(picture, pair, light, recognise);
                        return (Ok(position), Some(pair));
                    }
                }
                Err(Refused::NoLines) if looks.len() > 1 => break, // Two other lines that end alike.
                Err(Refused::NoLines) => {}
                Err(Refused::Unsure) => why = Refused::Unsure,
            }
        }
        if why == Refused::Unsure {
            return (Err(why), None); // These were the lines, so no others are.
        }
    }
    (Err(Refused::NoLines), None)
}

/// The star system, if its line is where it is expected.
fn system_below(picture: &Picture, pair: Twins, light: Light, recognise: &Recognise) -> Option<&'static str> {
    let top = pair.top + (LOCATION * pair.pitch as f32) as usize;
    if top + pair.pitch > picture.height {
        return None;
    }
    INKS[..2].iter().find_map(|ink| {
        let (pixels, width, height) = line(picture, top, pair.pitch, light, *ink, recognise.widest);
        system(&recognise.words(&pixels, width, height).ok()?)
    })
}

/// The text recognition's `nth` look at the pair. After two at both lines, what they have in common is more likely to help.
fn look(picture: &Picture, pair: Twins, light: Light, nth: usize, ink: Ink, recognise: &Recognise) -> Look {
    if nth < 2 {
        return Look::Lines(both(picture, pair, light, ink, recognise));
    }
    let (pixels, width, height) = common_line(picture, pair, light, ink, recognise.widest);
    Look::Common(recognise.words(&pixels, width, height).unwrap_or_default())
}

/// The words of both lines, made ready in one way, as if they stood in one picture.
fn both(picture: &Picture, pair: Twins, light: Light, ink: Ink, recognise: &Recognise) -> Vec<Word> {
    let mut words = Vec::new();
    for nth in 0..2 {
        let (pixels, width, height) = line(picture, pair.top + nth * pair.pitch, pair.pitch, light, ink, recognise.widest);
        let found = recognise.words(&pixels, width, height).unwrap_or_default();
        words.extend(found.into_iter().map(|w| Word { y: w.y + (nth * height) as f32, ..w }));
    }
    words
}

/// Windows' text recognition.
struct Recognise {
    engine: OcrEngine,
    /// The widest picture it takes.
    widest: usize,
}

impl Recognise {
    /// For English, the language of these lines whatever the game's own is.
    fn new() -> Option<Self> {
        let engine = ["en-US", "en-GB", "en"].iter().find_map(|tag| {
            let language = Language::CreateLanguage(&HSTRING::from(*tag)).ok()?;
            OcrEngine::TryCreateFromLanguage(&language).ok()
        })?;
        Some(Self { engine, widest: OcrEngine::MaxImageDimension().ok()? as usize })
    }

    fn words(&self, grey: &[u8], width: usize, height: usize) -> Result<Vec<Word>> {
        let writer = DataWriter::new()?;
        writer.WriteBytes(grey)?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(&writer.DetachBuffer()?, BitmapPixelFormat::Gray8, width as i32, height as i32)?;
        let result = self.engine.RecognizeAsync(&bitmap)?.join()?;
        bitmap.Close()?;
        let mut found = Vec::new();
        for line in result.Lines()? {
            for word in line.Words()? {
                let place = word.BoundingRect()?;
                #[cfg(test)]
                assert!(!["Client", "MadeUp"].iter().any(|c| word.Text().unwrap().to_string().contains(c)), "the player's line was recognised");
                found.push(Word { text: word.Text()?.to_string(), x: place.X, y: place.Y, width: place.Width, height: place.Height });
            }
        }
        Ok(found)
    }
}

/// What the page asked for, and whether the reader has yet to notice.
#[derive(Clone, Copy)]
struct Asked {
    need: Need,
    anew: bool,
}

/// What the reader is to do. None: stop, or it has ended by itself.
type Wanted = Arc<(Mutex<Option<Asked>>, Condvar)>;

fn locked(wanted: &Wanted) -> MutexGuard<'_, Option<Asked>> {
    wanted.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A running reader. Dropping it stops it, without waiting for a reading that is under way.
pub struct Reader(Wanted);

impl Reader {
    /// Goes on with another need, or begins anew with the same. False: the reader has ended, so a new one must be started.
    pub fn goes_on(&self, need: Need) -> bool {
        let mut wanted = locked(&self.0);
        if wanted.is_none() {
            return false;
        }
        *wanted = Some(Asked { need, anew: true });
        self.0 .1.notify_all();
        true
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        *locked(&self.0) = None;
        self.0 .1.notify_all();
    }
}

/// Calls `send` after each reading, until the reader is dropped or has done what was needed. `game` gives the game's
/// window while it may be read.
pub fn start(
    need: Need,
    game: impl Fn() -> Option<GameWindow> + Send + 'static,
    send: impl Fn(Reading) + Send + 'static,
) -> std::result::Result<Reader, String> {
    let wanted: Wanted = Arc::new((Mutex::new(Some(Asked { need, anew: false })), Condvar::new()));
    let asked = Arc::clone(&wanted);
    std::thread::Builder::new()
        .name("screen position".into())
        .spawn(move || {
            keep_runtime(); // The text recognition runs before there is a camera.
            // SAFETY: for this thread only, undone at its end, after everything made here is dropped.
            unsafe {
                let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
                SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                if RoInitialize(RO_INIT_MULTITHREADED).is_err() {
                    send(Reading::NotRead { why: Why::NoRecognition });
                    *locked(&asked) = None;
                    return;
                }
            }
            match Recognise::new() {
                Some(recognise) => run(&asked, Sight { recognise, eye: Eye::default() }, &game, &send),
                None => send(Reading::NotRead { why: Why::NoRecognition }),
            }
            *locked(&asked) = None;
            unsafe { RoUninitialize() };
        })
        .map_err(|e| e.to_string())?;
    Ok(Reader(wanted))
}

/// What reads the game's window, and the clock. In the tests they are not the real ones.
trait Looks {
    /// One reading. The capture stays open for the next one.
    fn look(&mut self, game: Option<GameWindow>, track: &mut Track) -> Reading;
    /// Ends the capture, until the next reading.
    fn close(&mut self);

    fn now(&self) -> Instant {
        Instant::now()
    }

    /// Waits this long, or until something else is asked for.
    fn wait<'a>(&self, asked: &'a Wanted, wanted: MutexGuard<'a, Option<Asked>>, long: Duration) -> MutexGuard<'a, Option<Asked>> {
        asked.1.wait_timeout(wanted, long).unwrap_or_else(|poisoned| poisoned.into_inner()).0
    }
}

struct Sight {
    recognise: Recognise,
    eye: Eye,
}

impl Looks for Sight {
    fn look(&mut self, game: Option<GameWindow>, track: &mut Track) -> Reading {
        self.eye.look(&self.recognise, game, track)
    }

    fn close(&mut self) {
        self.eye.camera = None;
    }
}

fn run(asked: &Wanted, mut sight: impl Looks, game: &dyn Fn() -> Option<GameWindow>, send: &dyn Fn(Reading)) {
    let mut track = Track::default();
    // For how long it has looked for a sure position. Only time in which the game could be read counts.
    let (mut looked, mut counted) = (Duration::ZERO, sight.now());
    let mut confirmed = false;
    loop {
        let begun = sight.now();
        let doubted = track.doubted;
        let reading = sight.look(game(), &mut track);
        let ended = sight.now();
        let (taken, away) = (ended - begun, reading == Reading::NotRead { why: Why::NotInFront });
        if !away {
            looked += ended - counted;
        }
        counted = ended;
        // A new position needs another one soon to be sure. Just one quick try, or a bad picture could keep the capture open.
        let found = matches!(reading, Reading::Read { .. }) || (track.doubted.is_some() && track.doubted != doubted);
        confirmed = found && !confirmed;
        let mut wanted = locked(asked);
        let Some(Asked { need, .. }) = *wanted else { return };
        match reading {
            Reading::Read { sure: true, .. } if need == Need::Once => {
                sight.close();
                *wanted = None;
                send(reading);
                return;
            }
            // No later one would put it right, if the game goes out of front now.
            Reading::Read { .. } if need == Need::Once => {}
            _ => send(reading),
        }
        // The need can change during the pause, and the pause with it.
        loop {
            let Some(now) = wanted.as_mut() else { return };
            if std::mem::take(&mut now.anew) {
                (looked, counted) = (Duration::ZERO, sight.now());
            }
            let slow = match now.need {
                Need::Once => looked >= PATIENCE && !confirmed,
                Need::Slow => true,
                Need::Live => false,
            };
            if slow {
                sight.close();
            }
            // Whether the game is in front again costs next to nothing to ask.
            let left = (ended + pause(slow && !away, taken)).saturating_duration_since(sight.now());
            if left.is_zero() {
                break;
            }
            wanted = sight.wait(asked, wanted, left);
        }
    }
}

/// Looks at the game's window, and remembers where the two lines were.
#[derive(Default)]
struct Eye {
    camera: Option<Camera>,
    /// The part of the window with the two lines, and the window's size when they were found.
    lines: Option<(Region, (u32, u32))>,
}

impl Eye {
    fn look(&mut self, recognise: &Recognise, game: Option<GameWindow>, track: &mut Track) -> Reading {
        let not = |why| Reading::NotRead { why };
        let Some(game) = game else {
            self.camera = None; // Windows takes no more pictures until the game may be read again.
            return not(Why::NotInFront);
        };
        if self.camera.as_ref().is_none_or(|c| c.window() != game.handle) {
            self.camera = Camera::on(game.handle).ok();
        }
        let Some((found, at_unix_ms)) = self.read(recognise).ok().flatten() else {
            self.camera = None; // Tried anew next time.
            return not(Why::NoPicture);
        };
        match found {
            Ok(p) if track.believes(p.metres, at_unix_ms) => {
                let [x, y, z] = p.metres;
                Reading::Read { x, y, z, system: track.system(p.system), at_unix_ms, sure: track.sure }
            }
            Ok(_) => not(Why::Jump),
            Err(Refused::NoLines) => not(Why::NoLines),
            Err(Refused::Unsure) => not(Why::Unsure),
        }
    }

    /// First where the lines were, then in the whole corner. None: no picture of the window.
    fn read(&mut self, recognise: &Recognise) -> Result<Option<(Found, i64)>> {
        let Some(camera) = &mut self.camera else { return Ok(None) };
        let size = camera.size()?;
        if let Some((region, _)) = self.lines.filter(|(_, then)| *then == size) {
            if let Some((picture, at)) = camera.take(region)? {
                let above = (region.top * size.1 as f32).round() as usize;
                let (found, _) = read(&picture, above, recognise);
                if found != Err(Refused::NoLines) {
                    // Where they are now is only searched the next time, not to take twice as long.
                    self.lines = self.lines.filter(|_| found.is_ok());
                    return Ok(Some((found, at)));
                }
            }
        }
        self.lines = None;
        let Some((picture, at)) = camera.take(corner(size))? else { return Ok(None) };
        let (found, pair) = read(&picture, 0, recognise);
        self.lines = pair.map(|pair| (around(pair, size), size));
        Ok(Some((found, at)))
    }
}

/// Where the lines are searched in a window of this size.
fn corner(size: (u32, u32)) -> Region {
    let share = |of: f32, least: f32, all: u32| of.max(least / all.max(1) as f32).min(1.0);
    let width = share(CORNER.0, CORNER_AT_LEAST.0, size.0);
    Region { left: 1.0 - width, top: 0.0, width, height: share(CORNER.1, CORNER_AT_LEAST.1, size.1) }
}

/// The two lines with a little room above, and below them down to the one with the star system.
fn around(pair: Twins, (width, height): (u32, u32)) -> Region {
    let (wide, high) = (width.max(1) as f32, height.max(1) as f32);
    let room = pair.pitch as f32 / 2.0;
    let share = ((LONGEST * pair.pitch) as f32 / wide).min(1.0);
    let top = (pair.top as f32 - room).max(0.0);
    let bottom = (pair.top as f32 + (LOCATION + 1.0) * pair.pitch as f32 + room).min(high);
    Region { left: 1.0 - share, top: top / high, width: share, height: (bottom - top) / high }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_impossible_jump_needs_a_second_reading() {
        let mut track = Track::default();
        assert!(track.believes([1e10, 0.0, 0.0], 0));
        assert!(!track.believes([9e10, 0.0, 0.0], 1000)); // One wrong digit in front, say.
        assert!(track.believes([1e10 + 900.0, 0.0, 0.0], 2000)); // Back where it was: the doubt is forgotten.
        assert!(!track.believes([-5e10, 0.0, 0.0], 3000));
        assert!(!track.believes([5e10, 0.0, 0.0], 4000)); // Another place again.
        assert!(track.believes([5e10, 1.0, 0.0], 5000)); // Really there.
        assert!(track.believes([5e10, 2.0, 0.0], 4000)); // A clock that goes back does no harm.
    }

    #[test]
    fn a_single_reading_that_disagrees_is_dropped() {
        let mut track = Track::default();
        let mut seen = |x: f64, at: i64| track.believes([x, 7e9, 0.0], at);
        assert!(seen(1e10, 0));
        assert!(seen(1e10 + 1e3, 1000));
        assert!(!seen(1e10 + 8e5, 2000)); // Possible for a quantum drive, but not from one second to the next and back.
        assert!(seen(1e10 + 3e3, 3000));
        // A quantum jump: only its first reading waits for the next one.
        assert!(!seen(1e10 + 2e7, 4000));
        assert!(seen(1e10 + 7e7, 5000));
        assert!(seen(1e10 + 2e8, 6000));
        assert!(!seen(1e10 + 3e9, 7000)); // A wrong digit in it.
        assert!(seen(1e10 + 4e8, 8000));
        assert!(seen(1e10 + 4e8, 9000)); // And it stops at once.
    }

    #[test]
    fn the_star_system_stays_known_until_the_player_may_have_left() {
        let mut track = Track::default();
        let mut seen = |x: f64, at: i64, read| track.believes([x, 0.0, 0.0], at).then(|| track.system(read));
        assert_eq!(seen(1e10, 0, None), Some(None));
        assert_eq!(seen(1e10, 1000, Some("Stanton")), Some(Some("Stanton")));
        assert_eq!(seen(1e10, 2000, None), Some(Some("Stanton")));
        assert_eq!(seen(1e10 + 1e8, 3000, None), None); // A quantum jump begins.
        assert_eq!(seen(1e10 + 2e8, 4000, None), Some(Some("Stanton")));
        assert_eq!(seen(1e10 + 2e8, 14_001, None), Some(None)); // A gap.
        assert_eq!(seen(1e10 + 2e8, 15_000, Some("Stanton")), Some(Some("Stanton")));
        assert_eq!(seen(-9e10, 16_000, None), None);
        assert_eq!(seen(-9e10, 17_000, None), Some(None)); // An impossible step that is true.
        assert_eq!(seen(-9e10, 18_000, Some("Pyro")), Some(Some("Pyro")));
    }

    #[test]
    fn a_position_is_sure_once_another_goes_with_it() {
        let mut track = Track::default();
        let mut seen = |x: f64, at: i64| track.believes([x, 0.0, 0.0], at).then_some(track.sure);
        assert_eq!(seen(1e10, 0), Some(false));
        assert_eq!(seen(1e10 + 900.0, 1000), Some(true));
        assert_eq!(seen(5e10, 2000), None);
        assert_eq!(seen(5e10, 3000), Some(true)); // The first one was wrong, or the player is elsewhere now.
        assert_eq!(seen(5e10, 14_000), Some(false)); // Too long ago.
        // The very first one wrong.
        let mut track = Track::default();
        let mut seen = |x: f64, at: i64| track.believes([x, 0.0, 0.0], at).then_some(track.sure);
        assert_eq!((seen(9e10, 0), seen(1e10, 1000), seen(1e10, 2000)), (Some(false), None, Some(true)));
    }

    /// Counts in place of a capture, and says what it is told to.
    #[derive(Default)]
    struct Counted {
        looks: usize,
        opened: usize,
        open: bool,
    }
    struct StandIn {
        counted: Arc<Mutex<Counted>>,
        reads: fn(usize) -> Option<f64>,
    }
    impl Looks for StandIn {
        fn look(&mut self, game: Option<GameWindow>, track: &mut Track) -> Reading {
            let mut c = self.counted.lock().unwrap();
            if game.is_none() {
                c.open = false;
                return Reading::NotRead { why: Why::NotInFront };
            }
            c.looks += 1;
            c.opened += usize::from(!c.open);
            c.open = true;
            let at_unix_ms = 1000 * c.looks as i64;
            match (self.reads)(c.looks) {
                None => Reading::NotRead { why: Why::NoLines },
                Some(x) if track.believes([x, 0.0, 0.0], at_unix_ms) => Reading::Read { x, y: 0.0, z: 0.0, system: None, at_unix_ms, sure: track.sure },
                Some(_) => Reading::NotRead { why: Why::Jump },
            }
        }
        fn close(&mut self) {
            self.counted.lock().unwrap().open = false;
        }
    }
    impl Drop for StandIn {
        fn drop(&mut self) {
            self.close();
        }
    }
    struct Running {
        reader: Reader,
        counted: Arc<Mutex<Counted>>,
        sent: Arc<Mutex<Vec<Reading>>>,
        thread: std::thread::JoinHandle<()>,
    }
    impl Running {
        /// (looks, captures opened, whether one is open)
        fn counts(&self) -> (usize, usize, bool) {
            let c = self.counted.lock().unwrap();
            (c.looks, c.opened, c.open)
        }
    }
    fn runs(need: Need, reads: fn(usize) -> Option<f64>, front: fn() -> bool) -> Running {
        let wanted: Wanted = Arc::new((Mutex::new(Some(Asked { need, anew: false })), Condvar::new()));
        let (counted, sent) = (Arc::<Mutex<Counted>>::default(), Arc::<Mutex<Vec<Reading>>>::default());
        let (asked, eye, into) = (Arc::clone(&wanted), StandIn { counted: Arc::clone(&counted), reads }, Arc::clone(&sent));
        let thread = std::thread::spawn(move || {
            let game = || front().then_some(GameWindow { handle: 1, process: 0 });
            run(&asked, eye, &game, &|r| into.lock().unwrap().push(r));
        });
        Running { reader: Reader(wanted), counted, sent, thread }
    }
    const fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn once_ends_by_itself_after_two_that_go_together() {
        let r = runs(Need::Once, |_| Some(1e10), || true);
        std::thread::sleep(ms(500));
        assert_eq!((r.counts(), r.sent.lock().unwrap().len()), ((1, 1, true), 0)); // One alone is not told.
        r.thread.join().unwrap();
        assert!(matches!(r.sent.lock().unwrap()[..], [Reading::Read { sure: true, .. }]));
        let c = r.counted.lock().unwrap();
        assert_eq!((c.looks, c.opened, c.open), (2, 1, false));
        assert!(!r.reader.goes_on(Need::Live)); // So the next need starts a new one.
    }

    #[test]
    fn once_goes_on_until_it_is_sure() {
        let r = runs(Need::Once, |nth| [None, Some(9e10), Some(1e10), Some(1e10)][nth - 1], || true);
        r.thread.join().unwrap();
        assert_eq!(r.counted.lock().unwrap().looks, 4);
        let sent = r.sent.lock().unwrap();
        assert_eq!(sent[..2], [Reading::NotRead { why: Why::NoLines }, Reading::NotRead { why: Why::Jump }]);
        assert!(matches!(sent[2..], [Reading::Read { x: 1e10, sure: true, .. }]));
    }

    #[test]
    fn slow_closes_the_capture_and_live_keeps_it() {
        let r = runs(Need::Slow, |_| Some(1e10), || true);
        std::thread::sleep(ms(1500));
        assert_eq!(r.counts(), (1, 1, false));
        assert!(r.reader.goes_on(Need::Live)); // Due already, so at once.
        std::thread::sleep(ms(1500));
        assert_eq!(r.counts(), (3, 2, true));
        assert!(r.reader.goes_on(Need::Slow)); // Closed right away, not only at the next reading.
        std::thread::sleep(ms(200));
        assert_eq!(r.counts(), (3, 2, false));
        drop(r.reader);
        r.thread.join().unwrap();
        assert_eq!(r.counted.lock().unwrap().looks, 3);
    }

    #[test]
    fn nothing_is_captured_while_the_game_is_not_in_front() {
        for need in [Need::Once, Need::Slow, Need::Live] {
            let r = runs(need, |_| Some(1e10), || false);
            std::thread::sleep(ms(300));
            drop(r.reader);
            r.thread.join().unwrap();
            assert_eq!(r.counted.lock().unwrap().opened, 0);
            assert_eq!(r.sent.lock().unwrap()[..], [Reading::NotRead { why: Why::NotInFront }]);
        }
    }

    #[test]
    fn the_pause_goes_by_the_pace() {
        assert_eq!([0, 60, 200, 900].map(|t| pause(false, ms(t))), [1000, 1000, 1600, 3000].map(ms));
        assert_eq!([0, 60, 900].map(|t| pause(true, ms(t))), [5000, 4940, 4100].map(ms));
    }

    /// What is on the screen at a second of the flight.
    #[derive(Clone, Copy, PartialEq)]
    enum Screen {
        Elsewhere,
        Empty,
        At(f64),
    }
    /// The reader on a clock of its own, so that a minute takes no time. Each look takes 50 ms.
    struct Flight {
        begun: Instant,
        now: std::cell::Cell<Duration>,
        shows: fn(f64) -> Screen,
        /// What the page asks for, and when. None ends the flight.
        asks: std::cell::RefCell<Vec<(u64, Option<Need>)>>,
        /// (second, whether the capture had to be opened for it)
        looks: Arc<Mutex<Vec<(f64, bool)>>>,
        open: bool,
        open_for: Arc<Mutex<Duration>>,
    }
    impl Flight {
        fn goes_on(&self, long: Duration) {
            self.now.set(self.now.get() + long);
            if self.open {
                *self.open_for.lock().unwrap() += long;
            }
        }
    }
    impl Looks for Flight {
        fn look(&mut self, _: Option<GameWindow>, track: &mut Track) -> Reading {
            let second = self.now.get().as_secs_f64();
            let shows = (self.shows)(second);
            if shows == Screen::Elsewhere {
                self.open = false;
                return Reading::NotRead { why: Why::NotInFront };
            }
            self.looks.lock().unwrap().push((second, !self.open));
            self.open = true;
            self.goes_on(ms(50));
            let at_unix_ms = self.now.get().as_millis() as i64;
            match shows {
                Screen::At(x) if track.believes([x, 0.0, 0.0], at_unix_ms) => Reading::Read { x, y: 0.0, z: 0.0, system: None, at_unix_ms, sure: track.sure },
                Screen::At(_) => Reading::NotRead { why: Why::Jump },
                _ => Reading::NotRead { why: Why::NoLines },
            }
        }
        fn close(&mut self) {
            self.open = false;
        }
        fn now(&self) -> Instant {
            self.begun + self.now.get()
        }
        fn wait<'a>(&self, _: &'a Wanted, mut wanted: MutexGuard<'a, Option<Asked>>, long: Duration) -> MutexGuard<'a, Option<Asked>> {
            let mut asks = self.asks.borrow_mut();
            let next = Duration::from_secs(asks[0].0).saturating_sub(self.now.get());
            self.goes_on(long.min(next));
            if next <= long {
                *wanted = asks.remove(0).1.map(|need| Asked { need, anew: true });
            }
            wanted
        }
    }
    struct Flown {
        looks: Vec<f64>,
        opened: usize,
        open_for: f64,
        sent: Vec<Reading>,
    }
    fn flies(need: Need, shows: fn(f64) -> Screen, asks: &[(u64, Option<Need>)]) -> Flown {
        let (looks, open_for) = (Arc::<Mutex<Vec<(f64, bool)>>>::default(), Arc::<Mutex<Duration>>::default());
        let sent = Mutex::new(Vec::new());
        let sight = Flight {
            begun: Instant::now(),
            now: Default::default(),
            shows,
            asks: asks.to_vec().into(),
            looks: Arc::clone(&looks),
            open: false,
            open_for: Arc::clone(&open_for),
        };
        let wanted: Wanted = Arc::new((Mutex::new(Some(Asked { need, anew: false })), Condvar::new()));
        run(&wanted, sight, &|| None, &|r| sent.lock().unwrap().push(r));
        let looks = looks.lock().unwrap();
        let opened = looks.iter().filter(|(_, opened)| *opened).count();
        let open_for = open_for.lock().unwrap().as_secs_f64();
        Flown { looks: looks.iter().map(|(second, _)| *second).collect(), opened, open_for, sent: sent.into_inner().unwrap() }
    }
    const MINUTE: &[(u64, Option<Need>)] = &[(60, None)];
    fn is_sure(reading: &Reading) -> bool {
        matches!(reading, Reading::Read { sure: true, .. })
    }

    #[test]
    fn a_minute_of_each_need() {
        let counts = |need, shows| {
            let f = flies(need, shows, MINUTE);
            (f.looks.len(), f.opened)
        };
        let here = |_| Screen::At(1e10);
        assert_eq!(counts(Need::Once, here), (2, 1));
        assert_eq!(counts(Need::Slow, here), (12, 12));
        assert_eq!(counts(Need::Live, here), (58, 1));
        assert_eq!(counts(Need::Live, |_| Screen::Empty), (58, 1));
        for need in [Need::Once, Need::Slow, Need::Live] {
            let f = flies(need, |_| Screen::Elsewhere, MINUTE);
            assert_eq!((f.looks.len(), f.sent.len()), (0, 60)); // Asked each second, never captured.
        }
    }

    #[test]
    fn once_without_the_lines_goes_slow_after_ten_seconds() {
        let f = flies(Need::Once, |_| Screen::Empty, MINUTE);
        let quick = f.looks.iter().filter(|s| **s < 10.0).count();
        assert_eq!((f.looks.len(), quick, f.opened), (20, 10, 10)); // The eleventh comes before the ten seconds are over.
        assert!(f.open_for < 11.1, "{}", f.open_for);
        assert!(f.looks[10..].windows(2).all(|w| (w[1] - w[0] - 5.0).abs() < 0.01), "{:?}", f.looks);
        assert_eq!(f.sent.len(), 20); // Each says why, so the page never calls the reader silent.
    }

    #[test]
    fn lines_that_come_late_are_read_twice_in_a_row() {
        let f = flies(Need::Once, |s| if s < 30.0 { Screen::Empty } else { Screen::At(1e10) }, MINUTE);
        let [.., before, first, second] = f.looks[..] else { panic!() };
        assert!(before < 30.0 && first < 35.0 && (second - first - 1.05).abs() < 0.01, "{:?}", f.looks);
        assert!(f.sent.last().is_some_and(is_sure));
        assert_eq!(f.opened, f.looks.iter().filter(|s| **s > 11.0).count()); // One for the first seconds, none for the last reading.
    }

    #[test]
    fn one_position_after_ten_seconds_gets_one_quick_try_and_no_more() {
        // Only one picture shows it, or each shows another.
        for shows in [|s: f64| if (30.0..35.0).contains(&s) && s % 5.0 < 4.0 { Screen::At(1e10 * s) } else { Screen::Empty }, |s| Screen::At(1e10 * s)] {
            let f = flies(Need::Once, shows, MINUTE);
            assert!(!f.sent.iter().any(is_sure));
            let late: Vec<f64> = f.looks.windows(2).filter(|w| w[0] > 11.0).map(|w| w[1] - w[0]).collect();
            assert!(late.iter().any(|gap| *gap < 1.1), "{late:?}");
            assert!(late.windows(2).all(|w| w[0] > 4.9 || w[1] > 4.9), "{late:?}");
        }
    }

    #[test]
    fn a_wrong_first_position_after_ten_seconds_does_not_last() {
        // The first one is wrong, then it reads right: sure with the third, though that comes only 5 s later.
        let f = flies(Need::Once, |s| if s < 12.0 { Screen::Empty } else if s < 16.0 { Screen::At(9e10) } else { Screen::At(1e10) }, MINUTE);
        assert!(matches!(f.sent.last(), Some(Reading::Read { x: 1e10, sure: true, .. })), "{:?}", f.sent);
        assert!(f.looks.last().is_some_and(|s| *s < 23.0), "{:?}", f.looks);
    }

    #[test]
    fn the_ten_seconds_begin_anew_and_count_only_while_the_game_can_be_read() {
        // Asked again after 40 s, as when Places is opened again.
        let f = flies(Need::Once, |_| Screen::Empty, &[(40, Some(Need::Once)), (60, None)]);
        assert_eq!(f.looks.iter().filter(|s| (40.0..50.0).contains(*s)).count(), 10, "{:?}", f.looks);
        // From live to once.
        let f = flies(Need::Live, |_| Screen::Empty, &[(30, Some(Need::Once)), (60, None)]);
        assert_eq!(f.looks.iter().filter(|s| (30.0..40.0).contains(*s)).count(), 10, "{:?}", f.looks);
        // Half a minute in another window.
        let f = flies(Need::Once, |s| if (5.0..35.0).contains(&s) { Screen::Elsewhere } else { Screen::Empty }, MINUTE);
        assert_eq!(f.looks.iter().filter(|s| (35.0..40.0).contains(*s)).count(), 5, "{:?}", f.looks);
        assert!(f.looks.iter().filter(|s| **s > 42.0).count() <= 4, "{:?}", f.looks);
    }
}

/// Counts over drawn pictures, and tries on real ones that stay private.
#[cfg(test)]
mod picture_tests {
    use std::collections::BTreeMap;
    use std::path::Path;

    use serde::Deserialize;
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapTransform, ColorManagementMode, ExifOrientationMode};
    use windows::Storage::Streams::InMemoryRandomAccessStream;

    use super::*;

    #[derive(Deserialize)]
    pub(super) struct Drawn {
        pub(super) file: String,
        pub(super) y: usize,
        pub(super) w: usize,
        pub(super) h: usize,
        pub(super) metres: [f64; 3],
        /// The numbers as drawn, and which line is the SolarSystem one.
        written: String,
        line: usize,
        /// From one line to the next, for a size of 1.
        pitch: Option<f32>,
        ground: String,
        pub(super) kind: String,
        pub(super) size: f32,
    }

    pub(super) fn picture(path: &Path) -> Picture {
        let stream = InMemoryRandomAccessStream::new().unwrap();
        let writer = DataWriter::CreateDataWriter(&stream).unwrap();
        writer.WriteBytes(&std::fs::read(path).unwrap()).unwrap();
        writer.StoreAsync().unwrap().join().unwrap();
        writer.DetachStream().unwrap();
        stream.Seek(0).unwrap();
        let image = BitmapDecoder::CreateAsync(&stream).unwrap().join().unwrap();
        let bytes = image
            .GetPixelDataTransformedAsync(
                BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore, &BitmapTransform::new().unwrap(),
                ExifOrientationMode::IgnoreExifOrientation, ColorManagementMode::DoNotColorManage,
            )
            .unwrap().join().unwrap().DetachPixelData().unwrap();
        let pixels = bytes.as_chunks::<4>().0.iter().map(|p| [p[2], p[1], p[0]].map(|c| f32::from(c) / 255.0)).collect();
        Picture { pixels, width: image.PixelWidth().unwrap() as usize, height: image.PixelHeight().unwrap() as usize }
    }

    pub(super) fn cut(whole: &Picture, x: usize, y: usize, width: usize, height: usize) -> Picture {
        let pixels = (y..y + height).flat_map(|row| whole.pixels[row * whole.width + x..][..width].iter().copied()).collect();
        Picture { pixels, width, height }
    }

    fn drawn(mut each: impl FnMut(&Drawn, Picture)) {
        let folder = std::env::var("PLACES_PICTURES").expect("PLACES_PICTURES");
        let folder = Path::new(&folder);
        let all: Vec<Drawn> = serde_json::from_slice(&std::fs::read(folder.join("truth.json")).unwrap()).unwrap();
        let mut open: Option<(String, Picture)> = None;
        for d in &all {
            if open.as_ref().is_none_or(|(name, _)| *name != d.file) {
                open = Some((d.file.clone(), picture(&folder.join(&d.file))));
            }
            each(d, cut(&open.as_ref().unwrap().1, 0, d.y, d.w, d.h));
        }
    }

    #[test]
    #[ignore = "needs drawn pictures"]
    fn counts_right_refused_and_wrong() {
        let recognise = Recognise::new().expect("no English text recognition");
        let mut counts: BTreeMap<String, [u32; 4]> = BTreeMap::new();
        let (mut find, mut whole) = (Vec::new(), Vec::new());
        drawn(|d, picture| {
            let begun = Instant::now();
            twins(&picture, PAIRS);
            find.push(begun.elapsed().as_secs_f32() * 1000.0);
            let begun = Instant::now();
            let (found, pair) = read(&picture, 0, &recognise);
            whole.push(begun.elapsed().as_secs_f32() * 1000.0);
            let which = match found {
                Err(Refused::Unsure) => 1,
                Err(Refused::NoLines) => 2,
                Ok(p) if p.metres.iter().zip(d.metres).all(|(a, b)| (a - b).abs() < 0.002) => 0,
                Ok(p) => {
                    println!("WRONG {} at {} px on {}: {} for {}", d.kind, d.size, d.ground, p.written, d.written);
                    let pair = pair.unwrap();
                    let light = light(&picture, pair);
                    println!("  WRONG {light:?} {:?}, the true one {:?}", doubts(&picture, pair, light, &p.written), doubts(&picture, pair, light, &d.written));
                    3
                }
            };
            for key in [" all".to_owned(), d.kind.clone(), d.ground.clone(), format!("{} {} px", d.kind, d.size)] {
                counts.entry(key).or_default()[which] += 1;
            }
        });
        for (key, [right, unsure, none, wrong]) in &counts {
            println!("  {key:<16} right {right:>4}  unsure {unsure:>4}  no lines {none:>4}  WRONG {wrong}");
        }
        for (name, times) in [("search", &mut find), ("all of it", &mut whole)] {
            times.sort_by(f32::total_cmp);
            println!("{name}: median {:.0} ms, longest {:.0} ms", times[times.len() / 2], times[times.len() - 1]);
        }
    }

    /// The check of the shapes alone, a trap for it: how often it takes the true numbers, and how often wrong ones: with one digit
    /// changed, all of one kind changed, one letter lost, or one digit too many. On every third picture.
    #[test]
    #[ignore = "needs drawn pictures"]
    fn counts_changed_digits() {
        let mut all: BTreeMap<&str, [u32; 2]> = BTreeMap::new();
        let mut nth = 0;
        drawn(|d, picture| {
            nth += 1;
            if nth % 3 != 0 { return }
            let text = &d.written;
            let step = d.size * d.pitch.unwrap_or(1.05);
            let near = |t: &Twins| (t.pitch as f32 - step).abs() < 1.5 && ((t.top as f32 - 4.0) / step - d.line as f32).abs() < 0.35;
            let Some(pair) = twins(&picture, PAIRS).into_iter().find(near) else { return };
            let light = light(&picture, pair);
            let mut add = |name, text: &str| {
                let count = all.entry(name).or_default();
                count[0] += u32::from(fits(&picture, pair, light, text));
                count[1] += 1;
            };
            add("true", text);
            for (at, is) in text.char_indices() {
                // Another number of decimals is not the game's, and `position_text` refuses it.
                let decimal = text[..at].rfind('.') > text[..at].rfind(' ');
                let with = |new: &str| { let mut t = text.clone(); t.replace_range(at..at + 1, new); t };
                if is.is_ascii_digit() {
                    ('0'..='9').filter(|c| *c != is).for_each(|c| add("changed", &with(&c.to_string())));
                    if !decimal { add("added", &with(&format!("{is}{is}"))); }
                }
                if is == '-' || is.is_ascii_digit() && !decimal { add("lost", &with("")); }
            }
            for is in ('0'..='9').filter(|c| text.contains(*c)) {
                ('0'..='9').filter(|c| *c != is).for_each(|c| add("kind", &text.replace(is, &c.to_string())));
            }
        });
        for (name, [taken, of]) in all {
            println!("{name}: {taken} of {of} taken");
        }
    }

    /// Pictures that must stay private: says whether they were read, not what. PLACES_PICTURE: paths divided by ";".
    #[test]
    #[ignore = "needs a picture"]
    fn reads_a_private_picture() {
        let recognise = Recognise::new().expect("no English text recognition");
        // PLACES_EXPECT: the numbers of each, divided by ";". Only told whether they are the same.
        let expect = std::env::var("PLACES_EXPECT").unwrap_or_default();
        let mut expect = expect.split(';');
        for path in std::env::var("PLACES_PICTURE").expect("PLACES_PICTURE").split(';') {
            let expect = expect.next();
            let whole = picture(Path::new(path));
            // A picture of the whole screen, or of the corner alone.
            let (width, height) = if whole.width > 1500 { (whole.width * 55 / 100, whole.height / 4) } else { (whole.width, whole.height) };
            let picture = cut(&whole, whole.width - width, 0, width, height);
            let begun = Instant::now();
            let (result, _) = read(&picture, 0, &recognise);
            println!("{} ms, {}", begun.elapsed().as_millis(), match result {
                Ok(p) => format!("read, as expected: {}, system known: {}", expect == Some(&p.written), p.system.is_some()),
                Err(e) => format!("not read: {e:?}"),
            });
            for pair in twins(&picture, PAIRS) {
                println!("  pair at {} of {} px, {:.2?}", pair.top, pair.pitch, light(&picture, pair));
            }
        }
    }
}

/// The whole reader against a window of the test's own, outside every screen, which never gets the focus.
#[cfg(test)]
mod window_tests {
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;

    use super::picture_tests::{cut, picture, Drawn};
    use super::*;
    use crate::capture::stand_in::{Scene, StandIn};

    /// A game's picture with a drawn corner at the upper right. `white`: how much light white is, 1 on an ordinary screen.
    fn scene(corner: &Picture, white: f32) -> Scene {
        const SIZE: (usize, usize) = (3840, 2160);
        let light = |seen: f32| if seen <= 0.04045 { seen / 12.92 } else { ((seen + 0.055) / 1.055).powf(2.4) };
        let mut pixels = vec![[0.02 * white; 3]; SIZE.0 * SIZE.1];
        for (row, from) in corner.pixels.chunks_exact(corner.width).enumerate() {
            let at = (row + 1) * SIZE.0 - corner.width;
            pixels[at..][..corner.width].iter_mut().zip(from).for_each(|(to, p)| *to = p.map(|c| light(c) * white));
        }
        Scene { pixels, width: SIZE.0, height: SIZE.1 }
    }
    fn plain(light: f32) -> Scene {
        Scene { pixels: vec![[light; 3]; 3840 * 2160], width: 3840, height: 2160 }
    }

    /// Drawn 4K corners that are read right from the file, in the kinds of ground that a window should not make harder.
    fn corners(recognise: &Recognise, many: usize) -> Vec<(Picture, [f64; 3])> {
        let folder = std::env::var("PLACES_PICTURES").expect("PLACES_PICTURES");
        let folder = Path::new(&folder);
        let all: Vec<Drawn> = serde_json::from_slice(&std::fs::read(folder.join("truth.json")).unwrap()).unwrap();
        all.iter()
            .filter(|d| d.kind == "4k" && d.size < 25.0)
            .map(|d| (cut(&picture(&folder.join(&d.file)), 0, d.y, d.w, d.h), d.metres))
            .filter(|(p, _)| read(p, 0, recognise).0.is_ok())
            .take(many)
            .collect()
    }
    fn is(reading: &Reading, metres: [f64; 3]) -> bool {
        matches!(reading, Reading::Read { x, y, z, .. } if [x, y, z].iter().zip(metres).all(|(a, b)| (**a - b).abs() < 0.002))
    }

    #[test]
    #[ignore = "makes a window outside the screens, and needs drawn pictures"]
    fn reads_a_stand_in_window() {
        // SAFETY: for this test's own thread.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED).unwrap() };
        let recognise = Recognise::new().expect("no English text recognition");
        let corners = corners(&recognise, 6);
        let window = StandIn::shows(plain(0.02), true);
        static FRONT: AtomicBool = AtomicBool::new(true);
        let game = GameWindow { handle: window.window, process: 0 };
        let (sent, got) = mpsc::channel();
        let reader = start(Need::Live, move || FRONT.load(Ordering::SeqCst).then_some(game), move |r| { let _ = sent.send((r, Instant::now())); }).unwrap();
        // The first answer that `wanted` takes, of those that come after now. The answer under way can still be of the old scene.
        let until = |name: &str, wanted: &dyn Fn(&Reading) -> bool| {
            let begun = Instant::now();
            while got.try_recv().is_ok() {}
            loop {
                let (reading, at) = got.recv_timeout(Duration::from_secs(5)).expect("no answer");
                if wanted(&reading) {
                    println!("{name}: {:.1} s", (at - begun).as_secs_f32());
                    return;
                }
                println!("  {name}: {}", match &reading { Reading::Read { .. } => "a position".to_owned(), other => format!("{other:?}") });
                assert!(begun.elapsed() < Duration::from_secs(12), "{name}: it never said it");
            }
        };
        let not = |why| move |r: &Reading| *r == Reading::NotRead { why };
        until("empty", &not(Why::NoLines));
        for white in [1.0, 4.0] {
            for (corner, metres) in &corners {
                window.show(scene(corner, white));
                until(&format!("lines, white {white}"), &|r| is(r, *metres));
            }
        }
        window.show(plain(10.0));
        until("a white area", &not(Why::NoLines));
        FRONT.store(false, Ordering::SeqCst);
        until("not in front", &not(Why::NotInFront));
        FRONT.store(true, Ordering::SeqCst);
        window.show(scene(&corners[0].0, 4.0));
        until("in front again", &|r| is(r, corners[0].1));
        drop(reader);
        std::thread::sleep(Duration::from_millis(1500));
        while got.try_recv().is_ok() {}
        std::thread::sleep(Duration::from_millis(1500));
        assert!(got.try_recv().is_err(), "still reads after it was stopped");
    }

    /// In a process where nothing else uses the Windows Runtime, as in the deck. There Windows unloads it with the last thread
    /// that uses it, and what the capture or the text recognition still does in it ended the process.
    #[test]
    #[ignore = "makes a window outside the screens"]
    fn stopping_does_not_end_the_process() {
        for how in ["reader", "without a game", "camera"] {
            let done = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "screen_position::window_tests::stops_and_starts_again", "--include-ignored", "--nocapture"])
                .env("PLACES_ALONE", how)
                .output()
                .unwrap();
            let times = String::from_utf8_lossy(&done.stdout).matches("stopped").count();
            println!("{how}: {} after {times} times", done.status);
            assert!(done.status.success() && times > 1, "{how}: {}", String::from_utf8_lossy(&done.stderr));
        }
    }

    /// Only for the test above. This thread must not use the Windows Runtime.
    #[test]
    #[ignore = "started by another test"]
    fn stops_and_starts_again() {
        let Ok(how) = std::env::var("PLACES_ALONE") else { return };
        let window = StandIn::shows(plain(0.02), true);
        let game = GameWindow { handle: window.window, process: 0 };
        if how != "camera" {
            let front = how == "reader";
            for _ in 0..6 {
                let (sent, got) = mpsc::channel();
                let reader = start(Need::Live, move || front.then_some(game), move |r| { let _ = sent.send(r); }).unwrap();
                assert_eq!(got.recv_timeout(Duration::from_secs(10)), Ok(Reading::NotRead { why: if front { Why::NoLines } else { Why::NotInFront } }));
                drop(reader);
                std::thread::sleep(Duration::from_millis(1500));
                println!("stopped");
            }
            return;
        }
        // Dropped while pictures are on their way, sooner or later after the start.
        for nth in 0..40 {
            std::thread::spawn(move || {
                // SAFETY: for this thread only, undone after the camera is dropped.
                unsafe { RoInitialize(RO_INIT_MULTITHREADED).unwrap() };
                let camera = Camera::on(game.handle).unwrap();
                std::thread::sleep(Duration::from_millis(nth % 10 * 4));
                drop(camera);
                unsafe { RoUninitialize() };
            })
            .join()
            .unwrap();
            std::thread::sleep(Duration::from_millis(100));
            println!("stopped");
        }
    }

    /// How long each part takes, at 4K: searching the corner, and only where the lines were.
    #[test]
    #[ignore = "makes a window outside the screens, and needs drawn pictures"]
    fn times_a_reading() {
        // SAFETY: for this test's own thread.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED).unwrap() };
        let recognise = Recognise::new().expect("no English text recognition");
        let corners = corners(&recognise, 4);
        let window = StandIn::shows(plain(0.02), true);
        let mut eye = Eye { camera: Some(Camera::on(window.window).unwrap()), lines: None };
        let mut times: [Vec<f32>; 5] = Default::default();
        let mut region = None;
        let ms = |begun: Instant| begun.elapsed().as_secs_f32() * 1000.0;
        for (corner, metres) in &corners {
            window.show(scene(corner, 3.0));
            for _ in 0..6 {
                eye.lines = None;
                let begun = Instant::now();
                let Some((Ok(found), _)) = eye.read(&recognise).unwrap() else { println!("search: not read"); continue };
                assert!(found.metres.iter().zip(metres).all(|(a, b)| (a - b).abs() < 0.002));
                times[0].push(ms(begun));
                let lines = eye.lines.unwrap();
                region = Some((lines.0, lines.1));
                std::thread::sleep(Duration::from_millis(50));
                let begun = Instant::now();
                let taken = eye.camera.as_mut().unwrap().take(lines.0).unwrap();
                let Some((small, _)) = taken else { continue };
                times[1].push(ms(begun));
                let begun = Instant::now();
                let there = read(&small, (lines.0.top * 2160.0).round() as usize, &recognise).0.is_ok();
                times[if there { 2 } else { 4 }].push(ms(begun));
                std::thread::sleep(Duration::from_millis(50));
                let begun = Instant::now();
                let whole = matches!(eye.read(&recognise).unwrap(), Some((Ok(_), _)));
                if whole && eye.lines == region { times[3].push(ms(begun)) }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        for (name, each) in ["all of it with a search", "capture of the lines' region", "reading in it", "all of it, remembered", "not read in the region"].iter().zip(&mut times) {
            each.sort_by(f32::total_cmp);
            if each.is_empty() { println!("{name}: never"); continue }
            println!("{name}: {} times, median {:.0} ms, longest {:.0} ms", each.len(), each[each.len() / 2], each[each.len() - 1]);
        }
        println!("region: {region:?}");
    }
}
