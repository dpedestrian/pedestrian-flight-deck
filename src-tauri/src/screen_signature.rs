//! Reads the number on the radar signature tag off the screen: the tag in the middle of the HUD that a scan shows.
//!
//! Only while the page asks for it, and only while the game or the deck is in front (game_window.rs). It is separate from the reader of the
//! position (`screen_position.rs`). Four times a second while a tag is there and twice without one, on a
//! thread of its own with low priority.
//!
//! Only a small part of the window is copied, where the tag stands while the player looks ahead: 216 x 112 pixels in 4K.
//! The networks in `signature` read it. They know digits and nothing else, so no other text can come out of here.
//! The pictures (`capture.rs`) are dropped once read, and never saved.
//!
//! One picture alone can be read wrong, and many can't be read at all. What counts is decided in `signature/repeat.rs`. The
//! page only hears when a number comes or goes, and when there were no pictures for long.

use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use windows::core::Result;
use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};

use crate::capture::{keep_runtime, Camera, Picture, Region};
use crate::game_window::GameWindow;
use crate::signature::repeat::{Repeat, Standing};
use crate::signature::strip::Pixels;
use crate::signature::{self, part_ahead, NotRead};

/// What the page hears. Each says all there is to show, so the page only has to keep the last one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Reading {
    /// This number is on the tag, in the place of any before. `listed`: whether it is one of those the page named.
    /// `at_unix_ms`: when Windows took the picture that settled it.
    Number { number: u32, listed: bool, at_unix_ms: i64 },
    /// It wasn't read for some seconds, or is in doubt. No other has taken its place.
    Gone { number: u32, at_unix_ms: i64 },
    /// Windows has given no picture of the game's window for long, though it may be read.
    Blind { since_unix_ms: i64 },
    /// Now it does again.
    Seeing { at_unix_ms: i64 },
}

/// The pause between two pictures while a tag is there, which it is for a few seconds after a scan.
const EVERY: Duration = Duration::from_millis(250);
/// And without a tag, or while the game may not be read.
const WITHOUT_TAG: Duration = Duration::from_millis(500);
/// So many milliseconds without a picture are worth a word.
const LONG: u64 = 10_000;
/// After so many tries in a row without a picture, the capture is started anew.
const ANEW: u32 = 5;

/// Turns the readings of the pictures into the few things the page hears.
#[derive(Default)]
struct Follow {
    repeat: Repeat,
    told: Option<Standing>,
    /// The time of the picture that settled the number told.
    told_at: i64,
    /// Since when there are no pictures though the game may be read: on the clock that only goes forward, and as the time of day.
    without: Option<(u64, i64)>,
    blind: bool,
}

impl Follow {
    /// `clock`: milliseconds that only go forward, unlike the PC's time of day in `at`.
    fn picture(&mut self, read: std::result::Result<u32, NotRead>, clock: u64, at: i64) -> Vec<Reading> {
        self.without = None;
        let seeing = std::mem::take(&mut self.blind).then_some(Reading::Seeing { at_unix_ms: at });
        seeing.into_iter().chain(self.reading(read, clock, at)).collect()
    }

    fn no_picture(&mut self, clock: u64, at: i64) -> Vec<Reading> {
        let (since, since_unix_ms) = *self.without.get_or_insert((clock, at));
        let blind = (!self.blind && clock.saturating_sub(since) >= LONG).then_some(Reading::Blind { since_unix_ms });
        self.blind |= blind.is_some();
        self.reading(Err(NotRead::NoTag), clock, at).into_iter().chain(blind).collect()
    }

    /// Nothing is looked at, which is no fault. A number may stay for its few seconds, as after any other picture.
    fn not_in_front(&mut self, clock: u64, at: i64) -> Vec<Reading> {
        self.without = None;
        self.reading(Err(NotRead::NoTag), clock, at).into_iter().collect()
    }

    fn reading(&mut self, read: std::result::Result<u32, NotRead>, clock: u64, at: i64) -> Option<Reading> {
        let was = self.told;
        self.told = self.repeat.push(read, clock);
        if self.told == was {
            return None;
        }
        self.told_at = at;
        self.told.map(|s| self.number(s)).or(was.map(|s| Reading::Gone { number: s.number, at_unix_ms: at }))
    }

    fn number(&self, Standing { number, listed }: Standing) -> Reading {
        Reading::Number { number, listed, at_unix_ms: self.told_at }
    }

    /// For a page that has only just begun to listen.
    fn once_more(&self) -> Option<Reading> {
        self.told.map(|s| self.number(s)).or_else(|| self.without.filter(|_| self.blind).map(|w| Reading::Blind { since_unix_ms: w.1 }))
    }
}

/// The numbers a tag can show, sorted. None: there is no list, and every number counts as listed.
type Possible = Option<Arc<[u32]>>;

/// The most numbers that are taken from the page. Its own list has some hundreds.
const MOST: usize = 20_000;

/// The page's list, sorted, without what no tag can show.
fn sorted(numbers: Vec<u32>) -> Arc<[u32]> {
    let mut numbers: Vec<u32> = numbers.into_iter().filter(|n| (1_000..1_000_000).contains(n)).take(MOST).collect();
    numbers.sort_unstable();
    numbers.dedup();
    numbers.into()
}

struct Orders {
    stop: bool,
    /// Tell once more what stands.
    again: bool,
    possible: Possible,
}
type Shared = Arc<(Mutex<Orders>, Condvar)>;

fn orders(shared: &Shared) -> MutexGuard<'_, Orders> {
    shared.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// A running reader. Dropping it stops it, without waiting for a picture that is under way.
pub struct Reader(Shared);

impl Reader {
    /// Other numbers to go by from now on. Also tells once more what stands, for a page that was loaded again.
    pub fn look_for(&self, possible: Option<Vec<u32>>) {
        let mut orders = orders(&self.0);
        orders.possible = possible.map(sorted);
        orders.again = true;
        self.0 .1.notify_all();
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        orders(&self.0).stop = true;
        self.0 .1.notify_all();
    }
}

/// Calls `send` for each piece of news, until the reader is dropped. `game` gives the game's window while it may be read.
pub fn start(
    possible: Option<Vec<u32>>,
    game: impl Fn() -> Option<GameWindow> + Send + 'static,
    send: impl Fn(Reading) + Send + 'static,
) -> std::result::Result<Reader, String> {
    let shared: Shared = Arc::new((Mutex::new(Orders { stop: false, again: false, possible: possible.map(sorted) }), Condvar::new()));
    let own = Arc::clone(&shared);
    std::thread::Builder::new()
        .name("screen signature".into())
        .spawn(move || {
            keep_runtime();
            // SAFETY: for this thread only, undone at its end, after everything made here is dropped.
            unsafe {
                let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
                SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                if RoInitialize(RO_INIT_MULTITHREADED).is_err() {
                    send(Reading::Blind { since_unix_ms: crate::game_log::now_unix_ms() });
                    return;
                }
            }
            run(&own, &game, &send);
            unsafe { RoUninitialize() };
        })
        .map_err(|e| e.to_string())?;
    Ok(Reader(shared))
}

fn run(shared: &Shared, game: &dyn Fn() -> Option<GameWindow>, send: &dyn Fn(Reading)) {
    let mut eye = Eye::default();
    let mut possible = orders(shared).possible.clone();
    loop {
        let news = eye.look(game(), possible.as_deref());
        let now = orders(shared);
        if now.stop {
            return;
        }
        news.into_iter().for_each(send);
        let pause = if eye.tag || eye.follow.told.is_some() { EVERY } else { WITHOUT_TAG };
        let (mut now, _) = shared.1.wait_timeout_while(now, pause, |o| !o.stop && !o.again).unwrap_or_else(|poisoned| poisoned.into_inner());
        if now.stop {
            return;
        }
        possible.clone_from(&now.possible);
        if std::mem::take(&mut now.again) {
            eye.follow.once_more().into_iter().for_each(send);
        }
    }
}

struct Eye {
    camera: Option<Camera>,
    follow: Follow,
    begun: Instant,
    /// Whether the last picture showed a tag, read or not.
    tag: bool,
    /// Tries in a row without a picture.
    without: u32,
}

impl Default for Eye {
    fn default() -> Self {
        Self { camera: None, follow: Follow::default(), begun: Instant::now(), tag: false, without: 0 }
    }
}

impl Eye {
    fn look(&mut self, game: Option<GameWindow>, possible: Option<&[u32]>) -> Vec<Reading> {
        let clock = |begun: Instant| begun.elapsed().as_millis() as u64;
        let Some(game) = game else {
            self.camera = None; // Windows takes no more pictures until the game may be read again.
            self.tag = false;
            return self.follow.not_in_front(clock(self.begun), crate::game_log::now_unix_ms());
        };
        if self.camera.as_ref().is_none_or(|c| c.window() != game.handle) {
            self.camera = Camera::on(game.handle).ok();
        }
        match self.take() {
            Ok(Some((picture, screen_height, at))) => {
                self.without = 0;
                let rgba = in_8_bits(&picture);
                let pixels = Pixels { rgba: &rgba, width: picture.width, height: picture.height };
                let read = signature::read(&pixels, screen_height, possible);
                self.tag = read != Err(NotRead::NoTag);
                self.follow.picture(read, clock(self.begun), at)
            }
            // The window drew nothing new, or just got another size.
            other => {
                self.without += 1;
                if other.is_err() || self.without.is_multiple_of(ANEW) {
                    self.camera = None;
                }
                self.tag = false;
                self.follow.no_picture(clock(self.begun), crate::game_log::now_unix_ms())
            }
        }
    }

    /// The part of the window with the tag, the window's height, and when it was taken.
    fn take(&mut self) -> Result<Option<(Picture, usize, i64)>> {
        let Some(camera) = &mut self.camera else { return Ok(None) };
        let (width, height) = camera.size()?;
        if width == 0 || height == 0 {
            return Ok(None);
        }
        let part = part_ahead(width as usize, height as usize);
        let share = |pixels: usize, all: u32| pixels as f32 / all as f32;
        let region = Region { left: share(part.left, width), top: share(part.top, height), width: share(part.width, width), height: share(part.height, height) };
        Ok(camera.take(region)?.map(|(picture, at)| (picture, height as usize, at)))
    }
}

/// So much of the picture is no brighter than the white it is measured by. Of 98 % to all of it, tried on drawn tags with
/// HDR, all did about as well; cutting at an ordinary white lost readings.
const WHITE_AT: f32 = 0.99;

/// The picture in the 8 bits the networks were trained with. On an ordinary screen nothing changes. With HDR white is
/// brighter than 1, and how bright is measured in this picture. All colours are divided by it alike, so a coloured pin keeps its colour.
fn in_8_bits(picture: &Picture) -> Vec<u8> {
    let mut tops: Vec<f32> = picture.pixels.iter().map(|p| p[0].max(p[1]).max(p[2])).collect();
    let at = (tops.len() as f32 * WHITE_AT) as usize;
    let white = if at < tops.len() { tops.select_nth_unstable_by(at, f32::total_cmp).1.max(1.0) } else { 1.0 };
    picture.pixels.iter().flat_map(|p| {
        let [r, g, b] = p.map(|v| (v / white * 255.0).round().clamp(0.0, 255.0) as u8);
        [r, g, b, 255]
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The news of some readings, four a second.
    fn all(follow: &mut Follow, readings: &[std::result::Result<u32, NotRead>], from: u64) -> Vec<Reading> {
        readings.iter().enumerate().flat_map(|(i, r)| { let at = from + i as u64 * 250; follow.picture(*r, at, at as i64) }).collect()
    }
    fn number(number: u32, at_unix_ms: i64) -> Reading {
        Reading::Number { number, listed: true, at_unix_ms }
    }

    #[test]
    fn the_page_hears_only_news() {
        let mut follow = Follow::default();
        let mut readings = vec![Ok(4000), Ok(4000), Ok(4000), Err(NotRead::Disturbed), Err(NotRead::Unsure), Ok(4000), Ok(5110), Ok(4000)];
        readings.extend([Err(NotRead::NoTag); 20]);
        // The number once, and three seconds after its last reading that it is gone.
        assert_eq!(all(&mut follow, &readings, 0), [number(4000, 250), Reading::Gone { number: 4000, at_unix_ms: 4750 }]);
        // Another number simply takes the place.
        assert_eq!(all(&mut follow, &[Ok(4000), Ok(4000), Ok(12_740), Ok(12_740)], 10_000), [number(4000, 10_250), number(12_740, 10_750)]);
        assert_eq!(follow.once_more(), Some(number(12_740, 10_750)));
    }

    #[test]
    fn a_number_that_is_not_listed_is_told_as_such() {
        let mut follow = Follow::default();
        let not = Err(NotRead::NotPossible(32_610));
        assert_eq!(all(&mut follow, &[not, not, not, not], 0), [Reading::Number { number: 32_610, listed: false, at_unix_ms: 500 }]);
        assert_eq!(all(&mut follow, &[Ok(32_610)], 1000), [number(32_610, 1000)]);
    }

    #[test]
    fn no_pictures_are_told_after_long() {
        let mut follow = Follow::default();
        all(&mut follow, &[Ok(4000), Ok(4000)], 0);
        let news: Vec<Reading> = (1..=40).flat_map(|i| follow.no_picture(i * 500, i as i64 * 500)).collect();
        assert_eq!(news, [Reading::Gone { number: 4000, at_unix_ms: 3500 }, Reading::Blind { since_unix_ms: 500 }]);
        assert_eq!(follow.once_more(), Some(Reading::Blind { since_unix_ms: 500 }));
        assert_eq!(all(&mut follow, &[Err(NotRead::NoTag)], 21_000), [Reading::Seeing { at_unix_ms: 21_000 }]);
        // Another window in front is no fault, however long.
        assert!((0..40).all(|i| follow.not_in_front(30_000 + i * 500, 0).is_empty()) && follow.once_more().is_none());
    }

    #[test]
    fn the_list_is_sorted_and_cleaned() {
        assert_eq!(*sorted(vec![8000, 4000, 0, 12, 8000, 2_000_000]), [4000, 8000]);
        assert!(sorted(Vec::new()).is_empty());
    }

    #[test]
    fn white_is_measured() {
        let picture = |bright: [f32; 3]| Picture { pixels: (0..1000).map(|i| if i < 20 { bright } else { [0.1; 3] }).collect(), width: 100, height: 10 };
        // On an ordinary screen nothing changes, not even a dim picture.
        assert_eq!(in_8_bits(&picture([0.5, 0.4, 0.2]))[..8], [128, 102, 51, 255, 128, 102, 51, 255]);
        // With HDR an orange stays orange.
        assert_eq!(in_8_bits(&picture([2.0, 1.0, 0.25]))[..4], [255, 128, 32, 255]);
        assert!(in_8_bits(&Picture { pixels: Vec::new(), width: 0, height: 0 }).is_empty());
    }

    #[test]
    fn the_page_gets_plain_names() {
        let text = |r: Reading| serde_json::to_string(&r).unwrap();
        assert_eq!(text(number(4000, 5)), r#"{"state":"number","number":4000,"listed":true,"at_unix_ms":5}"#);
        assert_eq!(text(Reading::Gone { number: 4000, at_unix_ms: 5 }), r#"{"state":"gone","number":4000,"at_unix_ms":5}"#);
        assert_eq!(text(Reading::Blind { since_unix_ms: 5 }), r#"{"state":"blind","since_unix_ms":5}"#);
        assert_eq!(text(Reading::Seeing { at_unix_ms: 5 }), r#"{"state":"seeing","at_unix_ms":5}"#);
    }
}

/// The whole reader against a window of the test's own, outside every screen, which never gets the focus. The tags are
/// drawn beforehand, with free fonts: SIGNATURE_TAGS names their folder.
#[cfg(test)]
mod window_tests {
    use std::collections::BTreeMap;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::mpsc;

    use super::*;
    use crate::capture::stand_in::{Scene, StandIn};

    struct Tag {
        kind: String,
        pixels: Vec<[f32; 3]>,
        width: usize,
        high: usize,
        /// None: there is no tag in it.
        number: Option<u32>,
    }

    /// The tags of each height and kind of screen, in the order of the list: file, height, kind, size, number.
    fn tags() -> BTreeMap<(usize, String), Vec<Tag>> {
        let folder = PathBuf::from(std::env::var("SIGNATURE_TAGS").expect("SIGNATURE_TAGS"));
        let mut all: BTreeMap<_, Vec<Tag>> = BTreeMap::new();
        for line in std::fs::read_to_string(folder.join("tags.txt")).unwrap().lines() {
            let [file, high, kind, width, _, number] = line.split(' ').collect::<Vec<_>>()[..] else { panic!("{line}") };
            let bytes = std::fs::read(folder.join(file)).unwrap();
            let values: Vec<f32> = bytes.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
            let (high, number): (usize, u32) = (high.parse().unwrap(), number.parse().unwrap());
            let tag = Tag { kind: kind.into(), pixels: values.as_chunks::<3>().0.to_vec(), width: width.parse().unwrap(), high, number: (number > 0).then_some(number) };
            all.entry((high, kind.into())).or_default().push(tag);
        }
        all
    }

    /// A game's picture with a tag where it stands while the player looks ahead.
    fn scene(tag: &Tag, wide: usize) -> Scene {
        let light = |seen: f32| if seen <= 0.04045 { seen / 12.92 } else { ((seen + 0.055) / 1.055).powf(2.4) };
        let part = part_ahead(wide, tag.high);
        assert_eq!((part.width, part.height), (tag.width, tag.pixels.len() / tag.width));
        let mut pixels = vec![[0.02; 3]; wide * tag.high];
        for (row, from) in tag.pixels.chunks_exact(tag.width).enumerate() {
            let at = (part.top + row) * wide + part.left;
            pixels[at..][..tag.width].iter_mut().zip(from).for_each(|(to, p)| *to = p.map(light));
        }
        Scene { pixels, width: wide, height: tag.high }
    }
    fn plain(width: usize, height: usize) -> Scene {
        Scene { pixels: vec![[0.02; 3]; width * height], width, height }
    }
    fn wide(high: usize) -> usize {
        high * 16 / 9
    }

    type Got = mpsc::Receiver<(Reading, Instant)>;
    /// `front`: the window in front, 0 for none.
    fn reads(possible: Option<Vec<u32>>, front: &Arc<AtomicIsize>) -> (Reader, Got) {
        let front = Arc::clone(front);
        let game = move || Some(front.load(Ordering::SeqCst)).filter(|w| *w != 0).map(|handle| GameWindow { handle, process: 0 });
        let (sent, got) = mpsc::channel();
        let reader = start(possible, game, move |r| { let _ = sent.send((r, Instant::now())); }).unwrap();
        (reader, got)
    }
    /// The first news within so many seconds, and after how many it came.
    fn next(got: &Got, longest: f32) -> Option<(Reading, f32)> {
        let begun = Instant::now();
        got.recv_timeout(Duration::from_secs_f32(longest)).ok().map(|(r, at)| (r, at.saturating_duration_since(begun).as_secs_f32()))
    }

    /// One tag right after the other, as scans give them. Any number that isn't on the tag shown is wrong.
    #[test]
    #[ignore = "makes a window outside the screens, and needs drawn tags"]
    fn reads_tags_in_a_live_window() {
        let mut wrong = 0;
        for ((high, kind), tags) in tags() {
            let window = StandIn::shows(plain(wide(high), high), kind != "plain");
            let (_reader, got) = reads(None, &Arc::new(AtomicIsize::new(window.window)));
            let (mut right, mut times, mut events, mut before) = (0, Vec::new(), 0, None);
            for tag in &tags {
                assert_eq!(tag.kind, kind);
                window.show(scene(tag, wide(high)));
                let begun = Instant::now();
                let mut now = false;
                while let Some((news, _)) = next(&got, 2.0 - begun.elapsed().as_secs_f32().min(1.99)) {
                    events += 1;
                    match news {
                        Reading::Number { number, .. } if Some(number) == tag.number => {
                            times.push(begun.elapsed().as_secs_f32());
                            now = true;
                        }
                        // The picture under way when the tag changed.
                        Reading::Number { number, .. } if Some(number) == before && begun.elapsed() < Duration::from_millis(100) => {}
                        Reading::Number { number, .. } => {
                            println!("  WRONG {high} {kind}: {number} for {:?}", tag.number);
                            wrong += 1;
                        }
                        _ => {}
                    }
                }
                right += usize::from(now || tag.number.is_none());
                before = tag.number;
            }
            times.sort_by(f32::total_cmp);
            println!(
                "{high} {kind}: of {} right {right}, not read {}; to the number half under {:.2} s, longest {:.2} s; {events} events",
                tags.len(), tags.len() - right, times.get(times.len() / 2).unwrap_or(&0.0), times.last().unwrap_or(&0.0)
            );
        }
        assert_eq!(wrong, 0);
    }

    /// The tags of one kind that one picture is enough for, so that a test of the rest doesn't hang on them.
    fn easy(high: usize, kind: &str) -> Vec<Tag> {
        let tags = tags().remove(&(high, kind.into())).unwrap();
        tags.into_iter()
            .filter(|t| {
                let rgba = in_8_bits(&Picture { pixels: t.pixels.clone(), width: t.width, height: t.pixels.len() / t.width });
                let pixels = Pixels { rgba: &rgba, width: t.width, height: t.pixels.len() / t.width };
                signature::read(&pixels, high, None).is_ok()
            })
            .collect()
    }

    #[test]
    #[ignore = "makes a window outside the screens, and needs drawn tags"]
    fn follows_the_window() {
        let (large, small) = (easy(2160, "plain"), easy(1080, "plain"));
        let window = StandIn::shows(scene(&large[0], 3840), false);
        let front = Arc::new(AtomicIsize::new(window.window));
        let (first, second, third) = (large[0].number.unwrap(), large[1].number.unwrap(), small[0].number.unwrap());
        let (reader, got) = reads(Some(vec![first, third]), &front);
        let expect = |name: &str, wanted: &dyn Fn(&Reading) -> bool, longest: f32| {
            let (news, after) = next(&got, longest).unwrap_or_else(|| panic!("{name}: nothing"));
            assert!(wanted(&news), "{name}: {news:?}");
            println!("{name}: {after:.2} s");
        };
        let is = |n: u32, l: bool| move |r: &Reading| matches!(r, Reading::Number { number, listed, .. } if (*number, *listed) == (n, l));
        let gone = |n: u32| move |r: &Reading| matches!(r, Reading::Gone { number, .. } if *number == n);
        expect("the first number", &is(first, true), 5.0);
        window.show(scene(&large[1], 3840));
        expect("one that is not listed", &is(second, false), 5.0);
        reader.look_for(None);
        expect("the page asks again", &is(second, false), 0.2);
        expect("now it is listed", &is(second, true), 1.0);
        window.show(scene(&small[0], 1920));
        expect("in a smaller window", &is(third, true), 5.0);
        front.store(0, Ordering::SeqCst);
        expect("gone when not in front", &gone(third), 4.0);
        window.show(scene(&large[0], 3440));
        front.store(window.window, Ordering::SeqCst);
        expect("in a wide window", &is(first, true), 5.0);
        window.show(plain(3440, 2160));
        expect("gone with the tag", &gone(first), 4.0);
        window.show(Scene { pixels: vec![[10.0; 3]; 3840 * 2160], width: 3840, height: 2160 });
        assert!(next(&got, 2.0).is_none(), "news of a white window");
        front.store(1, Ordering::SeqCst); // No window, so there is no picture of it.
        expect("blind", &|r| matches!(r, Reading::Blind { .. }), 13.0);
        front.store(window.window, Ordering::SeqCst);
        expect("seeing", &|r| matches!(r, Reading::Seeing { .. }), 3.0);
        window.show(scene(&large[0], 3840));
        drop(reader);
        assert!(next(&got, 2.0).is_none(), "still reads after it was stopped");
    }

    /// No thread of this test uses the Windows Runtime, as it may be in the deck. A crash here ends the test program.
    #[test]
    #[ignore = "makes a window outside the screens"]
    fn stopping_does_no_harm() {
        let window = StandIn::shows(plain(1920, 1080), false);
        for _ in 0..3 {
            let (reader, _got) = reads(None, &Arc::new(AtomicIsize::new(window.window)));
            std::thread::sleep(Duration::from_millis(1500));
            drop(reader);
            std::thread::sleep(Duration::from_millis(1500));
        }
    }

    /// What it costs, at 4K, alone and beside the reader of the position, each with a camera of its own.
    #[test]
    #[ignore = "makes a window outside the screens, and needs drawn tags"]
    fn costs() {
        use windows::Win32::Foundation::FILETIME;
        use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
        let used = || {
            let mut times = [FILETIME::default(); 4];
            let [made, ended, kernel, user] = &mut times;
            // SAFETY: the four places outlive the call.
            unsafe { GetProcessTimes(GetCurrentProcess(), made, ended, kernel, user).unwrap() };
            [times[2], times[3]].iter().map(|t| (u64::from(t.dwHighDateTime) << 32 | u64::from(t.dwLowDateTime)) as f64 / 10_000.0).sum::<f64>()
        };
        let tags = easy(2160, "plain");
        let window = StandIn::shows(scene(&tags[0], 3840), true);
        let game = GameWindow { handle: window.window, process: 0 };
        let measure = |name: &str, seconds: u64| {
            std::thread::sleep(Duration::from_secs(1));
            let (begun, before) = (Instant::now(), used());
            std::thread::sleep(Duration::from_secs(seconds));
            let share = (used() - before) / begun.elapsed().as_secs_f64() / 10.0;
            println!("{name}: {share:.2} % of one core");
            share
        };
        let alone = measure("the window itself", 8);
        let signature = start(None, move || Some(game), |_| {}).unwrap();
        let one = measure("with the signature reader", 8);
        let position = crate::screen_position::start(crate::screen_position::Need::Live, move || Some(game), |_| {}).unwrap();
        let both = measure("with both readers", 8);
        drop(signature);
        let other = measure("with the position reader alone", 8);
        drop(position);
        println!("so the signature reader takes {:.2} %, the position reader {:.2} %, both {:.2} %", one - alone, other - alone, both - alone);

        // And how long one picture takes.
        // SAFETY: for this test's own thread.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED).unwrap() };
        let mut eye = Eye { camera: Some(Camera::on(window.window).unwrap()), ..Eye::default() };
        let (mut take, mut rest) = (Vec::new(), Vec::new());
        for _ in 0..40 {
            std::thread::sleep(Duration::from_millis(60));
            let begun = Instant::now();
            let Some((picture, high, _)) = eye.take().unwrap() else { continue };
            take.push(begun.elapsed().as_secs_f32() * 1000.0);
            let begun = Instant::now();
            let rgba = in_8_bits(&picture);
            let _ = signature::read(&Pixels { rgba: &rgba, width: picture.width, height: picture.height }, high, None);
            rest.push(begun.elapsed().as_secs_f32() * 1000.0);
        }
        for (name, each) in [("to get a picture, mostly waiting for the window to draw", &mut take), ("to read it", &mut rest)] {
            each.sort_by(f32::total_cmp);
            println!("{name}: half under {:.1} ms, longest {:.1} ms", each[each.len() / 2], each[each.len() - 1]);
        }
    }
}
