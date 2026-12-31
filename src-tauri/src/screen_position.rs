//! Reads the player's position off the screen, from the text of the game's own `r_DisplayInfo 1`.
//!
//! Only if the player turned it on, only while the page asks for it (Places or the Jump and scan panel), and only
//! while the game or the deck is in front (game_window.rs). About once a second, on a thread of its own with low priority.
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

use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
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

/// What the page hears about each reading.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Reading {
    Read { x: f64, y: f64, z: f64, system: Option<&'static str>, at_unix_ms: i64 },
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
        if self.last.is_some_and(|last| at - last.1 > GAP_MS || speed(last, from) > FASTEST_M_S) {
            self.system = None;
        }
        *self = Self { last: Some(new), speed: speed(from, new), doubted: None, system: self.system };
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

type Stop = Arc<(Mutex<bool>, Condvar)>;

/// A running reader. Dropping it stops it, without waiting for a reading that is under way.
pub struct Reader(Stop);

impl Drop for Reader {
    fn drop(&mut self) {
        *self.0 .0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = true;
        self.0 .1.notify_all();
    }
}

/// Calls `send` after each reading, until the reader is dropped. `game` gives the game's window while it may be read.
pub fn start(
    game: impl Fn() -> Option<GameWindow> + Send + 'static,
    send: impl Fn(Reading) + Send + 'static,
) -> std::result::Result<Reader, String> {
    let stop = Stop::default();
    let stopped = Arc::clone(&stop);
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
                    return;
                }
            }
            run(&stopped, &game, &send);
            unsafe { RoUninitialize() };
        })
        .map_err(|e| e.to_string())?;
    Ok(Reader(stop))
}

fn run(stop: &Stop, game: &dyn Fn() -> Option<GameWindow>, send: &dyn Fn(Reading)) {
    let Some(recognise) = Recognise::new() else {
        send(Reading::NotRead { why: Why::NoRecognition });
        return;
    };
    let mut eye = Eye::default();
    let mut track = Track::default();
    loop {
        let begun = Instant::now();
        let reading = eye.look(&recognise, game(), &mut track);
        let taken = begun.elapsed();
        let done = stop.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if *done {
            return;
        }
        send(reading);
        let (done, _) = stop.1.wait_timeout(done, (taken * REST).clamp(EVERY, LONGEST_PAUSE)).unwrap_or_else(|poisoned| poisoned.into_inner());
        if *done {
            return;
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
                Reading::Read { x, y, z, system: track.system(p.system), at_unix_ms }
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
        let reader = start(move || FRONT.load(Ordering::SeqCst).then_some(game), move |r| { let _ = sent.send((r, Instant::now())); }).unwrap();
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
                let reader = start(move || front.then_some(game), move |r| { let _ = sent.send(r); }).unwrap();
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
